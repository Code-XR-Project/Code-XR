// #646 / #651 in the Code-XR IDE (N19 port). The Project Briefing's "Show in
// XR" opens the item's own analysis first: a dependency-cycle card switches
// the IDE's scene to the dependency graph (and flies to the file's node once
// it is drawn), a forecast card switches back to the Code forecast. Then the
// forecast's Knowledge layer: the file card pinned from outside steps aside
// from the truck-factor banner (#651, the shared label placer), checked for
// every file of the city in the IDE's own scene.
// The scene is read in Chromium on the IDE's local server (a page on this
// machine, so it reacts to the IDE like the IDE's own pane); the scene's
// analysis as the IDE sees it comes from window.codexr.codexr.sceneModes().
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { closeToasts, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';

/** Runs `fn` inside the briefing's frame (WebDriver switches into it, then back to the workbench). */
async function inBriefing(ide, fn, ...args) {
    const frame = await ide.find('[data-testid="briefing-frame"]');
    await ide.request('POST', ide.session('/frame'), { id: { [ELEMENT]: frame } });
    try {
        return await ide.exec(fn, ...args);
    } finally {
        await ide.request('POST', ide.session('/frame/parent'), {}).catch(() => {});
    }
}

/** A real click on a card's action button inside the frame. */
async function pressInBriefing(ide, action, rank) {
    const frame = await ide.find('[data-testid="briefing-frame"]');
    await ide.request('POST', ide.session('/frame'), { id: { [ELEMENT]: frame } });
    try {
        const selector = `.card[data-rank="${rank}"] [data-action="${action}"]`;
        const there = await ide.exec((sel) => { const node = document.querySelector(sel); node?.scrollIntoView({ block: 'center' }); return !!node; }, selector);
        assert.ok(there, `no ${action} button on card ${rank}`);
        const found = await ide.request('POST', ide.session('/element'), { using: 'css selector', value: selector });
        await ide.request('POST', ide.session(`/element/${found[ELEMENT]}/click`), {});
    } finally {
        await ide.request('POST', ide.session('/frame/parent'), {}).catch(() => {});
    }
}

const cardsOf = () => [...document.querySelectorAll('.card')].map((card) => ({
    rank: Number(card.dataset.rank),
    kind: [...card.classList].find((name) => name.startsWith('kind-'))?.slice(5) || '',
    path: (card.querySelector('.path') || card.querySelector('h2 .name'))?.textContent?.trim() || '',
    xr: card.querySelector('[data-action="xr"]')?.getAttribute('title') || (card.querySelector('[data-action="xr"]') ? 'xr' : ''),
    text: card.innerText.replace(/\s+/g, ' ').slice(0, 160),
}));

const sceneMode = (ide) => ide.exec(async () => (await window.codexr.codexr.sceneModes())?.active ?? null);

export default {
    id: 'ide-briefing-modes',
    title: 'IDE: the briefing\'s Show in XR opens the item\'s analysis (cycle -> dependency graph, forecast -> Code forecast), and the pinned card steps aside from the truck-factor banner',
    layer: 'ide',
    issues: [646, 651],
    manual: [
        { name: 'The switch reads well in the IDE\'s own scene pane (the graph appears, then the camera reaches the node)', why: 'a judgement of motion; the run checks the switch through the IDE and the scene runtime' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide } = await context.shared('ide:briefing-modes', async () => {
            const lab = new DemoProject(scratchDir('ide-briefing-modes'));
            extendDemoHistory(lab.root, { commits: 300 });
            const driver = await IdeDriver.launch({ folder: lab.root, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' } });
            try {
                await driver.trustFolder();
                return { project: lab, ide: driver, close: () => driver.close() };
            } catch (error) {
                await driver.close();
                throw error;
            }
        });
        await setWindowSize(ide, 1280, 1000).catch(() => undefined);

        const address = await evidence.check('The IDE analyses the folder and serves its scene on a local address', async () => {
            await ide.waitFor(() => /\d+ files/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 180000, what: 'the scene header' });
            return ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
        });
        if (!address) { return; }

        const browser = await launchChromium();
        try {
            const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && typeof window.CodeXRSceneReveal?.lastReveal === 'function', undefined, { timeout: 90000 });
            await closeToasts(ide).catch(() => undefined);

            await evidence.check('The scene computes the dependency graph (its cycles) and the Code forecast, and stays on the forecast', async () => {
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('dependency-graph')))?.ok, true);
                await page.waitForFunction(() => !!window.CodeXRDependencyGraphRuntime?.getSmellsState?.().report, undefined, { timeout: 240000 });
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('forecast')))?.ok, true);
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().entity?.status === 'ready', undefined, { timeout: 240000 });
                await ide.waitFor(async () => (await window.codexr.codexr.sceneModes())?.active === 'forecast' || null, { timeout: 30000, what: 'the IDE on the forecast' });
                return sceneMode(ide);
            });

            const cards = await evidence.check('"Code-XR: Project Briefing" lists a dependency-cycle card with Show in XR', async () => {
                await runCommand(ide, 'Project Briefing');
                await ide.waitFor(() => !!document.querySelector('[data-testid="briefing-frame"]')?.srcdoc, { timeout: 30000, what: 'the briefing page' });
                let found = [];
                for (let i = 0; i < 20 && !found.length; i += 1) {
                    found = (await inBriefing(ide, cardsOf).catch(() => [])) || [];
                    if (!found.length) { await sleep(500); }
                }
                assert.ok(found.some((card) => card.kind === 'cycle' && card.xr), JSON.stringify(found));
                return found;
            });
            if (!cards) { return; }
            await evidence.shot(ide.screenTarget(), 'briefing-on-forecast', 'The Project Briefing tab, with the scene pane on the Code forecast');

            const cycle = cards.find((card) => card.kind === 'cycle' && card.xr);
            await evidence.check(`Show in XR on the cycle card (#${cycle.rank}, ${cycle.path}) switches the IDE's scene to the dependency graph and flies to the node`, async () => {
                const before = await page.evaluate(() => window.CodeXRCommonRuntime.getCameraFlightState().flights);
                await pressInBriefing(ide, 'xr', cycle.rank);
                const active = await ide.waitFor(async () => { const now = (await window.codexr.codexr.sceneModes())?.active; return now === 'dependency-graph' ? now : null; }, { timeout: 30000, what: 'the IDE scene on the dependency graph' });
                await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime?.getState?.().mode === 'dependency-graph', undefined, { timeout: 30000 });
                await page.waitForFunction((n) => window.CodeXRCommonRuntime.getCameraFlightState().flights > n && window.CodeXRSceneReveal.lastReveal()?.mode === 'dependency-graph', before, { timeout: 30000 });
                const reveal = await page.evaluate(() => window.CodeXRSceneReveal.lastReveal());
                assert.equal(reveal.fly, true);
                assert.equal(reveal.shown, true, JSON.stringify(reveal));
                const status = await ide.waitFor(() => document.body.innerText.match(/Showing [^\n]+ in the XR scene\./)?.[0] || null, { timeout: 15000, what: 'the status line' });
                return { active, reveal, status };
            });
            await page.waitForTimeout(2500);
            await evidence.shot(ide.screenTarget(), 'ide-cycle-dependency-graph', 'After Show in XR on the cycle card: the IDE\'s scene pane on the dependency graph, at the file\'s node');
            await evidence.shot(page, 'cycle-dependency-graph', `The scene after Show in XR on the cycle card (${cycle.path}): the dependency graph, the cycle's first file marked (the IDE's scene opened in a browser)`);

            const forecastCard = cards.find((card) => card.kind === 'file' && /forecast/i.test(card.xr)) || cards.find((card) => card.kind === 'file' && card.xr);
            if (forecastCard) {
                await evidence.check(`Show in XR on a forecast card (#${forecastCard.rank}, ${forecastCard.path}) switches the scene back to the Code forecast`, async () => {
                    await pressInBriefing(ide, 'xr', forecastCard.rank);
                    const active = await ide.waitFor(async () => { const now = (await window.codexr.codexr.sceneModes())?.active; return now === 'forecast' ? now : null; }, { timeout: 30000, what: 'the IDE scene on the forecast' });
                    await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().active === true, undefined, { timeout: 30000 });
                    return { active, card: forecastCard.xr };
                });
            }

            await evidence.check('#651: in the forecast\'s Knowledge layer the pinned file card never covers the truck-factor banner, for every file of the city (from the scene\'s entry pose)', async () => {
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().buildings > 0, undefined, { timeout: 60000 });
                await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('knowledge'));
                await page.waitForTimeout(1500);
                // The forecast card's Show in XR flew the camera to a close-up of one
                // building. The check runs from the scene's entry pose (voice "reset
                // view"), as the plugin harness checks from its preset cameras; the
                // close-up is measured too and reported, not asserted (see the doc).
                const checkFromHere = () => page.evaluate(() => {
                    const T = window.AFRAME.THREE;
                    const runtime = window.CodeXRForecastRuntime;
                    const v = runtime.__testing.getView();
                    const camera = document.querySelector('a-scene').camera;
                    function project(object3D, halfWidth, halfHeight) {
                        object3D.updateWorldMatrix(true, false);
                        const rect = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
                        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([u, w]) => {
                            const p = object3D.localToWorld(new T.Vector3(u * halfWidth, w * halfHeight, 0)).project(camera);
                            rect.x0 = Math.min(rect.x0, p.x); rect.x1 = Math.max(rect.x1, p.x);
                            rect.y0 = Math.min(rect.y0, p.y); rect.y1 = Math.max(rect.y1, p.y);
                        });
                        return rect;
                    }
                    const overlaps = [];
                    let shifted = 0;
                    v.files.forEach((file) => {
                        runtime.reveal(file.path);
                        const placed = runtime.__testing.settleOverlays();
                        if (placed.some((entry) => entry.id === 'card' && (entry.dx || entry.dy))) { shifted += 1; }
                        camera.parent.updateMatrixWorld(true);
                        camera.updateMatrixWorld(true);
                        const banner = v.banner.children[0];
                        const card = project(v.card.el.object3D, (runtime.__testing.CARD.width + 0.02) / 2, (v.card.height + 0.02) / 2);
                        const back = project(banner.object3D, banner.getAttribute('width') / 2, banner.getAttribute('height') / 2);
                        const across = Math.min(card.x1, back.x1) - Math.max(card.x0, back.x0);
                        const up = Math.min(card.y1, back.y1) - Math.max(card.y0, back.y0);
                        if (across > 0 && up > 0) { overlaps.push(file.path); }
                    });
                    const last = v.files[0]?.path || null;
                    runtime.reveal(last);
                    runtime.__testing.settleOverlays();
                    const pose = camera.getWorldPosition(new T.Vector3());
                    return { files: v.files.length, overlaps, shifted, camera: [pose.x, pose.y, pose.z].map((n) => Number(n.toFixed(2))), banner: runtime.getState().knowledge?.banner || '' };
                });
                const closeUp = await checkFromHere();
                await page.evaluate(() => window.CodeXRVoiceRuntime.run('reset view'));
                await page.waitForTimeout(800);
                const result = await checkFromHere();
                assert.ok(result.files > 0);
                assert.deepEqual(result.overlaps, [], 'the pinned card covers the truck-factor banner');
                assert.match(result.banner, /^Truck factor/);
                return { entryPose: result, afterFlyCloseUp: { camera: closeUp.camera, overlaps: closeUp.overlaps.length, of: closeUp.files } };
            });
            await page.waitForTimeout(1200);
            await evidence.shot(page, 'knowledge-card-beside-banner', 'The Knowledge layer in the IDE\'s scene: a pinned file card beside the truck-factor banner, not over it');
        } finally {
            await browser.close();
        }
    },
};
