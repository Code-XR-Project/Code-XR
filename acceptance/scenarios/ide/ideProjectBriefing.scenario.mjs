// #646 in the Code-XR IDE: "Code-XR: Project Briefing" from the command
// palette. The IDE opens a project with a few hundred commits (the demo lab
// plus extendDemoHistory), its scene computes the dependency graph and the
// Code Forecast, and the briefing tab shows the shared page (the same core as
// VS Code's panel and get_project_briefing) in a frame sandboxed to scripts.
// Its buttons are pressed inside that frame (WebDriver switches into it, as a
// click would land): Show in XR moves the scene to the file, Ask agent drafts
// the item in a chat, Refresh redraws the page. A second window started in the light theme
// shows the page in the light colours (a live switch does not reach the
// webview under Xvfb).
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { addLocalModel, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { startMockModel } from '../../fixtures/mockModel.mjs';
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

/** A real mouse click on the page's first action button of `action` (for an item when `rank` is given). */
async function pressInBriefing(ide, action, rank) {
    const frame = await ide.find('[data-testid="briefing-frame"]');
    await ide.request('POST', ide.session('/frame'), { id: { [ELEMENT]: frame } });
    try {
        const button = await ide.exec((wanted, wantedRank) => {
            const scope = wantedRank ? document.querySelector(`.card[data-rank="${wantedRank}"]`) : document;
            const node = scope?.querySelector(`[data-action="${wanted}"]`);
            if (!node) { return null; }
            node.scrollIntoView({ block: 'center' });
            return true;
        }, action, rank ?? 0);
        assert.ok(button, `no ${action} button${rank ? ` on card ${rank}` : ''}`);
        const selector = rank ? `.card[data-rank="${rank}"] [data-action="${action}"]` : `[data-action="${action}"]`;
        const found = await ide.request('POST', ide.session('/element'), { using: 'css selector', value: selector });
        await ide.request('POST', ide.session(`/element/${found[ELEMENT]}/click`), {});
    } finally {
        await ide.request('POST', ide.session('/frame/parent'), {}).catch(() => {});
    }
}

const pageState = () => ({
    title: document.querySelector('h1')?.textContent?.trim() || '',
    health: document.querySelector('.health')?.textContent?.trim() || '',
    cards: [...document.querySelectorAll('.card')].map((card) => ({
        rank: Number(card.dataset.rank),
        path: card.querySelector('.path')?.textContent?.trim() || '',
        actions: [...card.querySelectorAll('[data-action]')].map((button) => button.dataset.action),
        text: card.innerText.replace(/\s+/g, ' ').slice(0, 200),
    })),
    background: getComputedStyle(document.body).backgroundColor,
    scheme: getComputedStyle(document.documentElement).colorScheme,
});

export default {
    id: 'ide-project-briefing',
    title: 'IDE: the Project Briefing tab (shared core page, sandboxed) with Show in XR and Ask agent, in the dark and the light theme',
    layer: 'ide',
    issues: [646],
    manual: [
        { name: 'The briefing reads well and its colours fit the IDE in both themes', why: 'a judgement, not a check' },
        { name: 'Show in XR visibly flies the IDE\'s scene pane to the file', why: 'the run checks the switch through the scene runtime in a browser on the same server' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, agentRef, project } = await context.shared('ide:project-briefing', async () => {
            const lab = new DemoProject(scratchDir('ide-project-briefing'));
            extendDemoHistory(lab.root, { commits: 300 });
            const model = await startMockModel({ script: [] });
            const driver = await IdeDriver.launch({ folder: lab.root, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' } });
            try {
                await driver.trustFolder();
                const ref = await addLocalModel(driver, model, { name: 'Mock coder' });
                return { project: lab, ide: driver, mock: model, agentRef: ref, close: async () => { await driver.close(); await model.close(); } };
            } catch (error) {
                await driver.close();
                await model.close();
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
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded, undefined, { timeout: 90000 });
            await evidence.check('The scene computes the dependency graph and the Code forecast the briefing merges', async () => {
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('dependency-graph')))?.ok, true);
                await page.waitForFunction(() => !!window.CodeXRDependencyGraphRuntime?.getSmellsState?.().report, undefined, { timeout: 240000 });
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('forecast')))?.ok, true);
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().entity?.status === 'ready', undefined, { timeout: 240000 });
                return true;
            });
            // Ask agent drafts into a new chat with the agent picked next to New chat.
            await ide.exec((ref) => { const select = document.querySelector('[data-testid="af-new-agent"]'); if (select) { select.value = ref; select.dispatchEvent(new Event('change', { bubbles: true })); } return true; }, agentRef);

            const shown = await evidence.check('"Code-XR: Project Briefing" from the command palette opens a tab with the ranked briefing: forecast, cycle and knowledge items with their actions', async () => {
                await runCommand(ide, 'Project Briefing');
                await ide.waitFor(() => !!document.querySelector('[data-testid="briefing-frame"]')?.srcdoc, { timeout: 30000, what: 'the briefing page' });
                const sandbox = await ide.exec(() => document.querySelector('[data-testid="briefing-frame"]').getAttribute('sandbox'));
                assert.equal(sandbox, 'allow-scripts', 'scripts only: no same origin, no window.codexr');
                let state = null;
                for (let i = 0; i < 20 && !(state?.cards?.length); i += 1) {
                    state = await inBriefing(ide, pageState).catch(() => null);
                    if (!state?.cards?.length) { await sleep(500); }
                }
                assert.ok(state?.cards?.length > 0, JSON.stringify(state));
                assert.ok(state.cards.some((card) => /billing\.py|loans\.py/.test(card.path)), JSON.stringify(state.cards.map((card) => card.path)));
                assert.ok(state.cards.some((card) => card.actions.includes('xr')) && state.cards.some((card) => card.actions.includes('agent')));
                return state;
            });
            await sleep(800);
            await evidence.shot(ide.screenTarget(), 'briefing-dark', 'The Project Briefing tab in the IDE, dark theme: the headline, then the ranked items with Open, Show in XR and Ask agent');
            if (!shown) { return; }

            const target = shown.cards.find((card) => card.actions.includes('xr') && /\.py$/.test(card.path)) || shown.cards.find((card) => card.actions.includes('xr'));
            await evidence.check(`Show in XR on #${target.rank} (${target.path}) moves the scene to the file`, async () => {
                await pressInBriefing(ide, 'xr', target.rank);
                const status = await ide.waitFor(() => document.body.innerText.match(/Showing [^\n]+ in the XR scene\.|No running Code-XR scene shows [^\n]+/)?.[0] || null, { timeout: 15000, what: 'the status line' });
                assert.match(status, /^Showing /, status);
                const state = await page.evaluate(() => ({ forecast: window.CodeXRForecastRuntime?.getState?.().active, focus: window.CodeXRForecastRuntime?.__testing?.state?.focusPath ?? null }));
                return { status, ...state };
            });
            await page.waitForTimeout(1500);
            await evidence.shot(page, 'briefing-show-in-xr', `The scene after Show in XR on ${target.path} (the IDE's scene opened in a browser)`);

            await evidence.check(`Ask agent on #${target.rank} drafts the item in a chat composer, unsent`, async () => {
                await pressInBriefing(ide, 'agent', target.rank);
                const text = await ide.waitFor((file) => {
                    const value = [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)?.querySelector('[data-testid="af-input"]')?.value;
                    return value && value.includes(file) ? value : null;
                }, { args: [target.path.split('/').pop()], timeout: 60000, what: 'the draft in the composer' });
                return text.slice(0, 600);
            });
            await sleep(800);
            await evidence.shot(ide.screenTarget(), 'briefing-ask-agent', 'Ask agent: the briefing item drafted in a chat, waiting for Send');

            // A second window in the light theme on the same folder: under Xvfb a live theme switch does
            // not reach the webview's prefers-color-scheme, so each theme gets the window it starts in.
            const before = shown; // the dark page, read when the tab opened (the chat tab is in front now)
            await ide.close().catch(() => undefined); // done with the dark window; one IDE on the folder at a time
            const light = await IdeDriver.launch({ folder: project.root, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'light' } });
            try {
                await light.trustFolder();
                await setWindowSize(light, 1280, 1000).catch(() => undefined);
                await evidence.check('In a light-theme window, the briefing takes the light colours, and Refresh redraws it with the analyses computed since', async () => {
                    await light.waitFor(() => /\d+ files/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 180000, what: 'the scene header' });
                    await light.waitFor(() => /Analysis ready/.test(document.body.innerText), { timeout: 180000, what: 'the analysis' }).catch(() => null);
                    await runCommand(light, 'Project Briefing');
                    await light.waitFor(() => !!document.querySelector('[data-testid="briefing-frame"]')?.srcdoc, { timeout: 60000, what: 'the briefing page' });
                    let early = null;
                    for (let i = 0; i < 20 && !early?.title; i += 1) {
                        early = await inBriefing(light, pageState).catch(() => null);
                        if (!early?.title) { await sleep(500); }
                    }
                    assert.equal(early?.scheme, 'light', JSON.stringify(early));
                    assert.notEqual(early.background, before.background, 'the page took the light background');
                    // This window analysed the folder afresh: compute its graph and forecast, then Refresh.
                    const lightAddress = await light.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
                    await page.goto(lightAddress, { waitUntil: 'domcontentloaded', timeout: 60000 });
                    await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded, undefined, { timeout: 90000 });
                    assert.equal((await light.exec(() => window.codexr.codexr.switchSceneMode('dependency-graph')))?.ok, true);
                    await page.waitForFunction(() => !!window.CodeXRDependencyGraphRuntime?.getSmellsState?.().report, undefined, { timeout: 240000 });
                    assert.equal((await light.exec(() => window.codexr.codexr.switchSceneMode('forecast')))?.ok, true);
                    await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().entity?.status === 'ready', undefined, { timeout: 240000 });
                    await sleep(1500);
                    // Mark the page, press Refresh, and wait for a page without the mark: a fresh document.
                    await inBriefing(light, () => { document.body.dataset.stale = '1'; return true; });
                    await pressInBriefing(light, 'refresh');
                    let after = null;
                    for (let i = 0; i < 40; i += 1) {
                        after = await inBriefing(light, () => ({ stale: document.body?.dataset.stale === '1' })).catch(() => null);
                        if (after && !after.stale) { after = await inBriefing(light, pageState).catch(() => null); }
                        if (after && !after.stale && after.cards?.length) { break; }
                        await sleep(500);
                    }
                    assert.ok(after && !after.stale, 'Refresh loaded a new page');
                    assert.equal(after.scheme, 'light');
                    assert.ok(after.cards.length > 0, JSON.stringify(after));
                    return { dark: before.background, light: after.background, before: early.cards.length, after: after.cards.length };
                });
                await sleep(800);
                await evidence.shot(light.screenTarget(), 'briefing-light', 'The Project Briefing tab in the IDE, light theme');
            } finally {
                await light.close();
            }
        } finally {
            await browser.close();
        }
    },
};
