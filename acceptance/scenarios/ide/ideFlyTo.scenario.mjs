// #635 in the Code-XR IDE: every "show me this file" from the IDE flies the
// scene's desktop camera to it. The IDE opens the demo lab with a few hundred
// commits; "Reveal Active File in XR Scene" from the command palette flies in
// the classic analysis and the dependency graph, the risk lens's "Show in XR"
// switches the scene to the Code forecast and flies once the city is drawn,
// the viewer's W key takes the camera back mid-flight, and a typed voice
// "fly to <file>" flies too. The flights are read in the IDE's scene opened in
// Chromium on the same local server (a page on this machine, so it reacts to
// the IDE like the IDE's own scene pane); the IDE window is captured as well.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { clickEl, closeToasts, codeLenses, openFile, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const { readFlight, waitForFlightEnd, assertFramed, assertHandBack } = require(path.join(REPO_ROOT, 'apps', 'vscode-extension', 'test', 'helpers', 'cameraFlightHarness.cjs'));

const FILE = 'backend/services/loans.py';
const RISKY = 'backend/services/billing.py';

async function waitUntil(fn, timeoutMs, intervalMs = 1000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
        const value = await fn();
        if (value || Date.now() > end) { return value; }
        await sleep(intervalMs);
    }
}

/** A real mouse click (WebDriver pointer) on the first visible `selector` whose text contains `text`, then away from it. */
async function realClickWhere(ide, selector, text) {
    const box = await ide.exec((sel, wanted) => {
        const node = [...document.querySelectorAll(sel)].find((candidate) => candidate.getClientRects().length > 0 && candidate.innerText.includes(wanted));
        if (!node) { return null; }
        const rect = node.getBoundingClientRect();
        return { x: Math.round(rect.left + Math.min(rect.width / 2, 60)), y: Math.round(rect.top + rect.height / 2) };
    }, selector, text);
    if (!box) { throw new Error(`nothing to click: ${selector} "${text}"`); }
    const at = { type: 'pointerMove', duration: 0, x: box.x, y: box.y, origin: 'viewport' };
    await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [at, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
        { type: 'pointerMove', duration: 0, x: 600, y: 10, origin: 'viewport' }] }] });
    await ide.request('DELETE', ide.session('/actions')).catch(() => {});
}

/**
 * The flight an action started, checked as framed. Every view on this machine
 * flies (the IDE's scene pane too) and they share one camera (#352): when the
 * pane leads, this page's flight ends as `followed` and its camera follows the
 * pane's flight to the same pose, so it is checked once it has settled.
 */
async function flownBy(page, label, action, timeout = 20000, { sameLayout = true } = {}) {
    const before = (await readFlight(page)).flights;
    await action();
    let state = await waitForFlightEnd(page, before, timeout);
    const reason = state.reason;
    if (reason === 'followed') {
        let last = null;
        for (let i = 0; i < 40; i += 1) {
            await page.waitForTimeout(250);
            const now = await readFlight(page);
            if (last && Math.hypot(now.eye.x - last.eye.x, now.eye.y - last.eye.y, now.eye.z - last.eye.z) < 0.001) { state = now; break; }
            last = now;
        }
    }
    if (reason !== 'followed') {
        const distance = assertFramed(state, label);
        return { label: state.label, reason, flights: state.flights, distance: Number(distance.toFixed(2)) };
    }
    // A force-3d graph is laid out by each view on its own: a view following the pane's
    // camera looks at where the pane drew the node, so only the start of its flight counts here.
    if (!sameLayout) {
        return { label: state.label, reason, flights: state.flights, followed: true };
    }
    // The pane frames for its own (narrower) aspect, so a followed view ends on the
    // pane's pose, not on its own goal: it must still look at the same target from near.
    const { eye, target, forward } = state;
    const to = { x: target.x - eye.x, y: target.y - eye.y, z: target.z - eye.z };
    const length = Math.hypot(to.x, to.y, to.z);
    assert.ok(length > 0.3 && length < 15, `${label}: near the target (${length.toFixed(2)} m)`);
    const cos = (forward.x * to.x + forward.y * to.y + forward.z * to.z) / length;
    assert.ok(cos > 0.99, `${label}: looking at the target (cos ${cos.toFixed(4)})`);
    const distance = length;
    return { label: state.label, reason, flights: state.flights, distance: Number(distance.toFixed(2)) };
}

export default {
    id: 'ide-fly-to',
    title: 'IDE: Reveal in XR, the risk lens\'s Show in XR and voice "fly to" fly the scene\'s desktop camera to the file',
    layer: 'ide',
    issues: [635],
    manual: [
        { name: 'The flight feels smooth in the IDE\'s own scene pane, and a drag or a key takes the camera back without a jump', why: 'a judgement of motion; the run checks the landed pose and the hand-back in the same scene opened in Chromium' },
        { name: 'In a headset nothing flies: the mark alone stays', why: 'no headset in the container (covered by the unit tests of flyCameraTo)' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide } = await context.shared('ide:fly-to', async () => {
            const lab = new DemoProject(scratchDir('ide-fly-to'));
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
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && typeof window.CodeXRCommonRuntime?.getCameraFlightState === 'function' && typeof window.CodeXRSceneReveal?.lastReveal === 'function', undefined, { timeout: 90000 });
            await page.waitForFunction(() => !!document.querySelector('#chart [babia-name], #chart *') && window.CodeXRAnalysisModeRuntime?.getState?.().mode === 'single', undefined, { timeout: 90000 });
            await page.waitForTimeout(4000);
            await closeToasts(ide).catch(() => undefined);

            await evidence.check(`"Reveal Active File in XR Scene" on ${FILE} flies the camera to its element in the classic analysis`, async () => {
                await openFile(ide, FILE, { backToChats: false });
                const flight = await flownBy(page, 'classic', () => runCommand(ide, 'Reveal Active File in XR Scene'));
                const reveal = await page.evaluate(() => window.CodeXRSceneReveal.lastReveal());
                assert.equal(reveal?.fly, true, JSON.stringify(reveal));
                assert.equal(reveal.mode, 'single');
                assert.equal(reveal.flown, true);
                assert.match(flight.label, /loans\.py$/);
                return { ...flight, reveal };
            });
            await page.waitForTimeout(800);
            await evidence.shot(page, 'fly-classic', `The camera after Reveal in XR on ${FILE}: the element with the reveal cone over it, framed (the IDE's scene opened in a browser)`);
            await evidence.shot(ide.screenTarget(), 'ide-reveal-classic', 'The IDE window after Reveal Active File in XR Scene: the editor on the left, its own scene pane flown to the file on the right');

            await evidence.check(`In the dependency graph, the same command flies to ${FILE}'s node`, async () => {
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('dependency-graph')))?.ok, true);
                await page.waitForFunction(() => !!window.CodeXRDependencyGraphRuntime?.getSmellsState?.().report, undefined, { timeout: 240000 });
                await page.waitForTimeout(3000);
                const flight = await flownBy(page, 'dependency graph', () => runCommand(ide, 'Reveal Active File in XR Scene'), 20000, { sameLayout: false });
                const reveal = await page.evaluate(() => window.CodeXRSceneReveal.lastReveal());
                assert.equal(reveal.mode, 'dependency-graph');
                assert.equal(reveal.flown, true);
                return { ...flight, reveal };
            });
            await page.waitForTimeout(800);
            await evidence.shot(page, 'fly-dependency-graph', `The camera after Reveal in XR on ${FILE} in the dependency graph: its node's card pinned and framed`);

            await evidence.check('In the dependency graph, a typed voice "fly to loans" (this view leads) lands framing the node', async () => {
                await page.waitForFunction(() => window.CodeXRVoiceRuntime?.getState?.().mounted === true, undefined, { timeout: 30000 });
                const flight = await flownBy(page, 'dependency graph (voice)', () => page.evaluate(() => window.CodeXRVoiceRuntime.run('fly to loans')));
                assert.equal(flight.reason, 'landed');
                return flight;
            });
            await page.waitForTimeout(800);
            await evidence.shot(page, 'fly-dependency-graph-voice', 'Voice "fly to loans" in the dependency graph: the camera framing the loans.py node');

            // The Code forecast is learned once (its first visit), then the scene goes back to the graph.
            await evidence.check('The scene learns the Code forecast once', async () => {
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('forecast')))?.ok, true);
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().entity?.status === 'ready', undefined, { timeout: 240000 });
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('dependency-graph')))?.ok, true);
                await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime?.getState?.().mode === 'dependency-graph', undefined, { timeout: 60000 });
                await page.waitForTimeout(3000);
                return true;
            });

            await evidence.check(`The risk lens's "Show in XR" on ${RISKY}, with the scene on the graph, switches to the Code forecast and flies to the building once the city is drawn`, async () => {
                await openFile(ide, RISKY, { backToChats: false });
                const lens = await waitUntil(async () => (await codeLenses(ide)).find((text) => /risk ·/i.test(text)) || null, 60000);
                assert.ok(lens, `lenses: ${JSON.stringify(await codeLenses(ide))}`);
                const flight = await flownBy(page, 'forecast (risk lens)', async () => {
                    await realClickWhere(ide, '.codelens-decoration a', 'risk ·');
                    await ide.waitFor(() => [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-row')].some((row) => /^Show in XR/.test(row.innerText.trim())) || null, { timeout: 15000, what: 'the risk pick' });
                    await ide.exec(() => { [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-row')].find((row) => /^Show in XR/.test(row.innerText.trim()))?.click(); return true; });
                }, 60000);
                const forecast = await page.evaluate(() => ({ active: window.CodeXRForecastRuntime.getState().active, focus: window.CodeXRForecastRuntime.__testing?.state?.focusPath ?? null }));
                assert.equal(forecast.active, true);
                assert.match(flight.label, /billing\.py$/);
                return { lens, ...flight, forecast };
            });
            await page.waitForTimeout(800);
            await evidence.shot(page, 'fly-forecast-risk-lens', `The camera after the risk lens's Show in XR on ${RISKY}: the Code forecast city, its building framed from above`);
            await evidence.shot(ide.screenTarget(), 'ide-risk-lens-forecast', `The IDE window after Show in XR from the risk lens on ${RISKY}`);

            await evidence.check('A typed voice "fly to loans" flies to the file in the forecast city', async () => {
                await page.waitForFunction(() => window.CodeXRVoiceRuntime?.getState?.().mounted === true, undefined, { timeout: 30000 });
                await page.evaluate(() => window.CodeXRVoiceRuntime.openCommandBox());
                const flight = await flownBy(page, 'voice', () => page.evaluate(() => window.CodeXRVoiceRuntime.run('fly to loans')));
                const last = await page.evaluate(() => window.CodeXRVoiceRuntime.getState().last);
                assert.match(JSON.stringify(last), /Flying to/, JSON.stringify(last));
                return { ...flight, last };
            });
            await page.waitForTimeout(800);
            await evidence.shot(page, 'fly-voice', 'The typed voice command "fly to loans": the camera on loans.py in the forecast city, the command box saying "Flying to"');
            await evidence.check('W in the scene mid-flight hands the camera back to the viewer, and nothing moves after', async () => {
                await page.evaluate(() => { document.activeElement?.blur?.(); return true; });
                await assertHandBack(page, () => page.evaluate(() => window.CodeXRVoiceRuntime.run('fly to billing')), 'voice fly to');
                return (await readFlight(page)).reason;
            });
            await clickEl(ide, 'button[data-view="explorer"]', 'the Explorer').catch(() => undefined);
        } finally {
            await browser.close();
        }
    },
};
