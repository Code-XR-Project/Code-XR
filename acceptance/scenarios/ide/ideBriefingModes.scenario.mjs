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
            // The scene's entry pose, to come back to it later (#1159 removed the voice "reset view" that did it).
            await page.evaluate(() => {
                const rig = document.getElementById('rig');
                const position = rig?.getAttribute('position');
                const rotation = rig?.getAttribute('rotation');
                window.__entryPose = position && rotation ? { position: { ...position }, rotation: { ...rotation } } : null;
            });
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

            // #651: the overlap of the pinned card and the truck-factor banner as the
            // viewer sees it: each plane's corners clipped at the camera's near plane,
            // projected, cut to the viewport, and the two polygons intersected (after
            // a fly-to the card can be a metre from the eye, where the plain corner
            // projection mirrors what is behind the camera). `raw` is the plain
            // bounding rectangles, stricter, used from the entry pose. A banner
            // whose text stepped back for the card is not covered (counted).
            const checkFromHere = (flown) => page.evaluate((flownPath) => {
                const T = window.AFRAME.THREE;
                const runtime = window.CodeXRForecastRuntime;
                const v = runtime.__testing.getView();
                const camera = document.querySelector('a-scene').camera;
                // Convex polygons in NDC: what the viewer sees of a plane is its four
                // corners, clipped at the camera's near plane, projected, and cut to the
                // viewport; two planes overlap when those polygons intersect.
                function clipPolygon(subject, clip) {
                    const sign = Math.sign(clip.reduce((sum, p, i) => { const q = clip[(i + 1) % clip.length]; return sum + p.x * q.y - q.x * p.y; }, 0)) || 1;
                    let out = subject;
                    clip.forEach((a, i) => {
                        const b = clip[(i + 1) % clip.length];
                        const inside = (p) => sign * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) >= 0;
                        const cross = (p, q) => {
                            const d = (b.x - a.x) * (q.y - p.y) - (b.y - a.y) * (q.x - p.x);
                            const t = ((b.x - a.x) * (a.y - p.y) - (b.y - a.y) * (a.x - p.x)) / d;
                            return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
                        };
                        const input = out;
                        out = [];
                        input.forEach((p, j) => {
                            const q = input[(j + 1) % input.length];
                            if (inside(q)) { if (!inside(p)) { out.push(cross(p, q)); } out.push(q); } else if (inside(p)) { out.push(cross(p, q)); }
                        });
                    });
                    return out;
                }
                function polygonArea(poly) {
                    return Math.abs(poly.reduce((sum, p, i) => { const q = poly[(i + 1) % poly.length]; return sum + p.x * q.y - q.x * p.y; }, 0)) / 2;
                }
                function seenPolygon(object3D, halfWidth, halfHeight) {
                    object3D.updateWorldMatrix(true, false);
                    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
                    const local = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, w]) => object3D.localToWorld(new T.Vector3(u * halfWidth, w * halfHeight, 0)).applyMatrix4(camera.matrixWorldInverse));
                    const near = -camera.near;
                    const front = [];
                    local.forEach((a, i) => {
                        const b = local[(i + 1) % local.length];
                        if (a.z <= near) { front.push(a); }
                        if ((a.z <= near) !== (b.z <= near)) { const t = (near - a.z) / (b.z - a.z); front.push(new T.Vector3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, near)); }
                    });
                    if (front.length < 3) { return []; }
                    const ndc = front.map((p) => { const q = p.clone().applyMatrix4(camera.projectionMatrix); return { x: q.x, y: q.y }; });
                    return clipPolygon(ndc, [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }]);
                }
                function seenOverlap(a, b) {
                    if (a.length < 3 || b.length < 3) { return 0; }
                    const both = clipPolygon(a, b);
                    return both.length >= 3 ? polygonArea(both) : 0;
                }
                function rawRect(object3D, halfWidth, halfHeight) {
                    object3D.updateWorldMatrix(true, false);
                    const raw = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
                    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([u, w]) => {
                        const p = object3D.localToWorld(new T.Vector3(u * halfWidth, w * halfHeight, 0)).project(camera);
                        raw.x0 = Math.min(raw.x0, p.x); raw.x1 = Math.max(raw.x1, p.x); raw.y0 = Math.min(raw.y0, p.y); raw.y1 = Math.max(raw.y1, p.y);
                    });
                    return raw;
                }
                function area(a, b) {
                    const across = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
                    const up = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
                    return across > 0 && up > 0 ? across * up : 0;
                }
                const cardHalf = () => [(runtime.__testing.CARD.width + 0.02) / 2, (v.card.height + 0.02) / 2];
                camera.parent.updateMatrixWorld(true);
                camera.updateMatrixWorld(true);
                let flownInSight = null;
                let flownAtHome = null;
                if (flownPath) {
                    runtime.reveal(flownPath);
                    const placedFlown = runtime.__testing.settleOverlays().find((entry) => entry.id === 'card');
                    flownAtHome = !placedFlown || (!placedFlown.dx && !placedFlown.dy);
                    flownInSight = Number((polygonArea(seenPolygon(v.card.el.object3D, ...cardHalf())) / 4).toFixed(3));
                }
                const seenOverlaps = [];
                const rawOverlaps = [];
                let shifted = 0;
                let yielded = 0;
                v.files.forEach((file) => {
                    runtime.reveal(file.path);
                    const placed = runtime.__testing.settleOverlays();
                    if (placed.some((entry) => entry.id === 'card' && (entry.dx || entry.dy))) { shifted += 1; }
                    const banner = v.banner.children[0];
                    if (!banner.object3D.visible) { yielded += 1; return; }
                    const bannerHalf = [banner.getAttribute('width') / 2, banner.getAttribute('height') / 2];
                    if (seenOverlap(seenPolygon(v.card.el.object3D, ...cardHalf()), seenPolygon(banner.object3D, ...bannerHalf)) > 1e-6) { seenOverlaps.push(file.path); }
                    if (area(rawRect(v.card.el.object3D, ...cardHalf()), rawRect(banner.object3D, ...bannerHalf)) > 0) { rawOverlaps.push(file.path); }
                });
                runtime.reveal(flownPath || v.files[0]?.path || null);
                runtime.__testing.settleOverlays();
                const pose = camera.getWorldPosition(new T.Vector3());
                return { files: v.files.length, seenOverlaps, rawOverlaps, shifted, yielded, flownInSight, flownAtHome, camera: [pose.x, pose.y, pose.z].map((n) => Number(n.toFixed(2))), banner: runtime.getState().knowledge?.banner || '' };
            }, flown || null);

            await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().buildings > 0, undefined, { timeout: 60000 });
            await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('knowledge'));
            await page.waitForTimeout(1500);
            const flownPath = forecastCard?.path || null;
            await evidence.check(`#651 close range: right after Show in XR flew the camera to ${flownPath || 'a building'}, no pinned card covers the truck-factor banner as the viewer sees it, for every file, and the placer never pushes the flown file's card out of sight`, async () => {
                const result = await checkFromHere(flownPath);
                assert.ok(result.files > 0);
                assert.deepEqual(result.seenOverlaps, [], 'close up, the pinned card covers the truck-factor banner');
                // The placer never pushes the flown file's card out of sight: it is
                // either in sight or where its own layout put it (above the building,
                // which the fly-to's framing may leave above the view).
                if (flownPath) { assert.ok(result.flownInSight > 0.05 || result.flownAtHome, `the flown file's card was moved out of sight (${result.flownInSight})`); }
                return { camera: result.camera, files: result.files, shifted: result.shifted, bannerStepsBack: result.yielded, flownInSight: result.flownInSight, flownAtHome: result.flownAtHome, metOnlyAsBounds: result.rawOverlaps.length };
            });
            await page.waitForTimeout(1200);
            await evidence.shot(page, 'knowledge-close-range-after-fly', `The Knowledge layer right after the fly-to: ${flownPath || 'the file'}'s card in sight, the truck-factor banner not covered`);

            await evidence.check('#651: from the scene\'s entry pose the pinned file card never covers the truck-factor banner, for every file of the city, and the banner never has to step back', async () => {
                await page.evaluate(() => {
                    window.CodeXRCommonRuntime?.cancelCameraFlight?.();
                    window.CodeXRSceneReveal?.clear?.();
                    const rig = document.getElementById('rig');
                    const pose = window.__entryPose;
                    if (rig && pose) {
                        rig.setAttribute('position', `${pose.position.x} ${pose.position.y} ${pose.position.z}`);
                        rig.setAttribute('rotation', `${pose.rotation.x} ${pose.rotation.y} ${pose.rotation.z}`);
                    }
                });
                await page.waitForTimeout(800);
                const result = await checkFromHere(null);
                assert.ok(result.files > 0);
                assert.deepEqual(result.rawOverlaps, [], 'the pinned card covers the truck-factor banner');
                assert.equal(result.yielded, 0, 'from a normal distance the card always finds a clear spot');
                assert.match(result.banner, /^Truck factor/);
                return { camera: result.camera, files: result.files, shifted: result.shifted };
            });
            await page.waitForTimeout(1200);
            await evidence.shot(page, 'knowledge-card-beside-banner', 'The Knowledge layer in the IDE\'s scene: a pinned file card beside the truck-factor banner, not over it');
        } finally {
            await browser.close();
        }
    },
};
