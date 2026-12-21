// #633 in the Code-XR IDE: while an agent works, Agent Flow shows the
// project's Code Forecast as weather over the agent's city, and a write to a
// storm file is a "risky edit" (a lightning strike, a Risky edit card, the
// turn line in the controller, an urgent Director close-up).
//
// The IDE opens a project with a few hundred commits (the demo lab plus
// extendDemoHistory, whose hot files are billing.py and loans.py). A chat with
// a local mock model edits backend/services/billing.py; "Watch in XR" opens the
// chat in the scene's Agent Flow. The forecast is joined on the IDE's own
// analysis server (AnalysisFeatureHost -> linkAgentFlowForecast): no model in
// the browser, nothing wired by the IDE itself. The scene is read from the same
// server in Chromium, which follows the room, and the IDE window is captured too.
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { addLocalModel, answerPermission, clickEl, newChat, sendPrompt, setWindowSize, sleep, waitForAssistant } from '../../lib/agentchatHelpers.mjs';
import { startMockModel } from '../../fixtures/mockModel.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

const RISKY = 'backend/services/billing.py';

export default {
    id: 'ide-flow-forecast',
    title: 'IDE: Agent Flow shows the Code Forecast as weather over the agent\'s city, and an edit to a storm file is a risky edit',
    layer: 'ide',
    issues: [633],
    manual: [
        { name: 'The lightning strike and the rain move smoothly in the IDE\'s scene pane and on a headset', why: 'motion is judged by eye; the run checks the strike through the runtime state and stills' },
        { name: 'A real agent (Claude Code) editing a storm file shows the same strike live', why: 'no AI account in the container; a local mock model makes the edit' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project, mock, agentRef } = await context.shared('ide:flow-forecast', async () => {
            const lab = new DemoProject(scratchDir('ide-flow-forecast'));
            extendDemoHistory(lab.root, { commits: 300 });
            const model = await startMockModel({ script: [] });
            const driver = await IdeDriver.launch({ folder: lab.root, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false } });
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
            const text = await ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
            assert.match(text, /^https?:\/\/(localhost|127\.0\.0\.1):\d+/);
            return text;
        });
        if (!address) { return; }

        // --- The agent edits the hottest file of the history.
        const firstLine = project.read(RISKY).split('\n')[0];
        mock.push(
            { toolCalls: [{ name: 'read_file', arguments: { path: RISKY } }] },
            { toolCalls: [{ name: 'edit_file', arguments: { path: RISKY, old_string: firstLine, new_string: firstLine.replace(/"""$/, ' Rounded to cents."""') } }] },
            { text: 'Done: billing.py now documents the rounding.' },
        );
        const edited = await evidence.check(`A chat with a local agent edits ${RISKY} (the forecast's top bug-fix risk)`, async () => {
            await newChat(ide, agentRef);
            await sendPrompt(ide, 'Document the rounding of late fees in billing.py.');
            // Ask mode: the edit waits for the person's permission.
            await answerPermission(ide).catch(() => undefined);
            await waitForAssistant(ide, /Done: billing\.py/, { timeout: 120000 });
            assert.match(project.read(RISKY), /Rounded to cents/);
            return project.read(RISKY).split('\n')[0];
        });
        if (!edited) { return; }

        const browser = await launchChromium();
        try {
            const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded, undefined, { timeout: 90000 });
            await page.waitForTimeout(2000);

            const opened = await evidence.check('"Watch in XR" opens the chat in the scene\'s Agent Flow, with the edit on its timeline', async () => {
                await clickEl(ide, '[data-testid="af-chat"] [data-testid="af-chat-watch-xr"]', 'Watch in XR');
                await page.waitForFunction(() => {
                    const state = window.CodeXRAgentFlowRuntime?.getState?.();
                    return state?.active === true && state.steps > 0;
                }, undefined, { timeout: 120000 });
                return page.evaluate(() => ({ steps: window.CodeXRAgentFlowRuntime.getState().steps }));
            });
            if (!opened) { return; }

            const forecast = await evidence.check('The IDE\'s server joins the folder\'s Code Forecast to the agent\'s dataset: storms over the hot files, billing.py among them, and the edit as a risky edit', async () => {
                // Opening the session computes the forecast once, in the background; the weather arrives with a later revision.
                await page.waitForFunction(() => {
                    const f = window.CodeXRAgentFlowRuntime.__testing.getView()?.dataset?.forecast;
                    return f && f.status !== 'loading' && (f.riskyEdits?.length > 0 || f.status === 'unavailable');
                }, undefined, { timeout: 300000 });
                const joined = await page.evaluate(() => {
                    const dataset = window.CodeXRAgentFlowRuntime.__testing.getView().dataset;
                    const f = dataset.forecast;
                    // Forecast entries point into the city's files by index.
                    const pathOf = (index) => dataset.files[index]?.path ?? String(index);
                    return {
                        status: f.status, message: f.message, storms: f.storms,
                        files: f.files.map((entry) => `${pathOf(entry.file)}:${entry.weather}`),
                        riskyEdits: f.riskyEdits.map((edit) => ({ ...edit, file: pathOf(edit.file) })),
                        turns: f.turns,
                    };
                });
                assert.equal(joined.status, 'ready', joined.message);
                assert.ok(joined.storms > 0, JSON.stringify(joined));
                assert.ok(joined.files.some((entry) => /services\/billing\.py:storm$/.test(entry)), joined.files.join(', '));
                assert.ok(joined.riskyEdits.some((edit) => /services\/billing\.py$/.test(edit.file)), JSON.stringify(joined.riskyEdits));
                return joined;
            });
            if (!forecast) { return; }

            const risky = forecast.riskyEdits.find((edit) => /services\/billing\.py$/.test(edit.file));
            const indexOfRisky = await page.evaluate((seq) => window.CodeXRAgentFlowRuntime.__testing.getView().dataset.steps.findIndex((step) => step.seq === seq), risky.seq);

            await evidence.check('Before the edit, the city carries the weather (clouds and rain over the flagged buildings) and the controller its Forecast line', async () => {
                const snap = await page.evaluate((i) => {
                    const runtime = window.CodeXRAgentFlowRuntime;
                    runtime.seek(Math.max(0, i - 1));
                    runtime.__testing.settleView();
                    return { weather: runtime.__testing.forecastSnapshot(), toggles: runtime.getState().toggles };
                }, indexOfRisky);
                assert.equal(snap.toggles.forecast, true, 'the Forecast toggle is on by default');
                assert.equal(snap.weather.visible, true, JSON.stringify(snap.weather));
                assert.ok(snap.weather.cells.storm > 0, JSON.stringify(snap.weather.cells));
                assert.ok(snap.weather.puffs > 0 && snap.weather.drops > 0, JSON.stringify(snap.weather));
                assert.match(snap.weather.panelLine || '', /^Forecast: \d+ storms?/);
                return { cells: snap.weather.cells, panelLine: snap.weather.panelLine };
            });
            // The Director's establishing shot frames the whole city, close enough to see the weather.
            await page.evaluate(() => window.CodeXRAgentFlowRuntime.setDirector(true));
            await page.waitForTimeout(4500);
            await evidence.shot(page, 'flow-forecast-city', 'Agent Flow in the IDE\'s scene: the Code Forecast as weather over the agent\'s city (storm clouds over the hot files)');

            const strike = await evidence.check(`On the edit of ${RISKY}: lightning strikes it, the Risky edit card shows, and the turn line counts the storm file written`, async () => {
                const snap = await page.evaluate((i) => {
                    const runtime = window.CodeXRAgentFlowRuntime;
                    runtime.seek(i);
                    runtime.__testing.settleView();
                    return runtime.__testing.forecastSnapshot();
                }, indexOfRisky);
                assert.ok(snap.card, `no card: ${JSON.stringify(snap)}`);
                assert.equal(snap.card.title, 'billing.py');
                assert.match(snap.card.subtitle, /^Risky edit: \d+% bug-fix risk/);
                assert.match(snap.summary?.text || '', /\(1 written\)/);
                assert.ok(snap.strikes >= 1, 'no strike');
                return { card: snap.card, summary: snap.summary, strikes: snap.strikes };
            });
            if (strike) {
                // The Director frames a risky edit as an urgent close-up.
                // The Director (on since the city shot) cuts to what the steps show.
                await page.evaluate((i) => {
                    const runtime = window.CodeXRAgentFlowRuntime;
                    runtime.seek(Math.max(0, i - 1));
                    runtime.__testing.settleView();
                    runtime.stepForward();
                }, indexOfRisky);
                await page.waitForTimeout(4000);
                const director = await page.evaluate((i) => {
                    const runtime = window.CodeXRAgentFlowRuntime;
                    const t = runtime.__testing;
                    const v = t.getView();
                    const planned = t.directorShotForStep(v.timeline, i, v.files, v.dataset?.mcpServers, t.forecastStorms(v.forecastWeather?.forecast));
                    return { planned: planned ? { kind: planned.kind, label: planned.label, priority: planned.priority } : null, live: runtime.getState().director.shot };
                }, indexOfRisky);
                await page.evaluate(() => {
                    // Frozen at the strike's brightest for the still (the render loop goes on).
                    const runtime = window.CodeXRAgentFlowRuntime;
                    document.querySelector('a-scene').pause();
                    runtime.__testing.getView().forecastWeather.chargedSeq = -1;
                    runtime.setToggle('trail', runtime.getState().toggles.trail);
                });
                await page.waitForTimeout(300);
                await evidence.check('The Director treats the risky edit as an urgent close-up', () => {
                    assert.ok(director.planned, 'no planned shot for the edit');
                    assert.match(director.planned.label, /^Risky edit → .*billing\.py \(\d+% bug-fix risk\)$/, JSON.stringify(director));
                    assert.match(director.live?.label || '', /^Risky edit/, `on screen: ${JSON.stringify(director.live)}`);
                    return director;
                });
                await evidence.shot(page, 'flow-forecast-risky-edit', 'The risky edit of billing.py: the lightning strike and the Risky edit card, framed by the Director');
                await page.evaluate(() => document.querySelector('a-scene').play());
            }
            await evidence.shot(ide.screenTarget(), 'ide-window-flow-forecast', 'The IDE window: the chat that edited billing.py beside the scene\'s Agent Flow');
        } finally {
            await browser.close();
        }
    },
};
