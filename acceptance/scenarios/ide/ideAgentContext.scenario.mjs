// #641: the agent context and the risk lens of the night work (#626, #632,
// #637) in the Code-XR IDE. The IDE opens a project with a few hundred commits
// (the demo lab plus extendDemoHistory), its scene is switched to the Code
// Forecast from the IDE, and then:
//  - the Code-XR MCP server the IDE hands every chat (out/codexrMcp/index.cjs,
//    now the shared core server) lists and answers the four new tools
//    (get_file_risk, get_forecast, get_architecture_smells,
//    get_evolution_anomalies, and get_knowledge from #640) on the IDE's own
//    analysis folder;
//  - a risky file opened in the editor carries the risk lens on line 1, the
//    lens opens the IDE's quick input with the reasons, "Show in XR" and
//    "Ask agent about this risk", and Ask agent drafts the briefing in a chat;
//  - sending that draft to a local model shows the built-in agent now offers
//    the same four tools.
// Monaco runs in the main webview, which Xvfb captures (unlike the scene pane).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, REPO_ROOT, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { McpStdioClient } from '../../lib/mcpClient.mjs';
import { addLocalModel, clickEl, closeToasts, codeLenses, composerText, fill, openFile, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { startMockModel } from '../../fixtures/mockModel.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

const MCP_ENTRY = path.join(REPO_ROOT, 'apps', 'ide', 'out', 'codexrMcp', 'index.cjs');
const NEW_TOOLS = ['get_file_risk', 'get_forecast', 'get_architecture_smells', 'get_evolution_anomalies'];
const RISKY = 'backend/services/billing.py';

async function waitUntil(fn, timeoutMs, intervalMs = 2000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
        const value = await fn();
        if (value || Date.now() > end) { return value; }
        await sleep(intervalMs);
    }
}

/** A real mouse click (WebDriver pointer) on the first visible `selector` whose text contains `text`. */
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
        // Then away from the lens (to the empty menu bar), or its tooltip covers the screenshots.
        { type: 'pointerMove', duration: 0, x: 600, y: 10, origin: 'viewport' }] }] });
    await ide.request('DELETE', ide.session('/actions')).catch(() => {});
}

/** The rows the IDE's quick input shows (label + description). */
function quickInputRows(ide) {
    return ide.exec(() => {
        const field = document.querySelector('[data-testid="quick-input-field"]');
        if (!field?.offsetParent) { return null; }
        return [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-row')].map((row) => row.innerText.replace(/\s+/g, ' ').trim());
    });
}

export default {
    id: 'ide-agent-context',
    title: 'IDE: the Code-XR MCP server and the built-in agent offer the risk, forecast, smells and anomaly tools; the risk lens in Monaco with Show in XR and Ask agent',
    layer: 'ide',
    issues: [641, 640],
    manual: [
        { name: '"Show in XR" visibly flies the IDE\'s scene pane to the file in the Code forecast', why: 'the native scene pane is captured black under Xvfb; the run checks the switch through the scene\'s runtime state instead' },
        { name: 'The built-in agent (Claude Code) uses get_file_risk in a real conversation before editing a risky file', why: 'no AI account in the container; a local mock model shows the tools are offered, not how a model uses them' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project, mock, agentRef } = await context.shared('ide:agent-context', async () => {
            const lab = new DemoProject(scratchDir('ide-agent-context'));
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

        const stateDir = path.join(ide.userData, 'agent-sessions', 'mcp-state');
        const stateFile = await waitUntil(() => fs.existsSync(stateDir) && fs.readdirSync(stateDir).filter((name) => /^[0-9a-f]+\.json$/.test(name)).map((name) => path.join(stateDir, name))[0], 60000);
        const analysisDir = stateFile ? JSON.parse(fs.readFileSync(stateFile, 'utf8')).analysisDir : null;
        await evidence.check('The IDE writes the live state file the MCP server reads, pointing at the scene\'s analysis folder', () => {
            assert.ok(stateFile, 'no state file under agent-sessions/mcp-state');
            assert.ok(analysisDir && fs.existsSync(path.join(analysisDir, 'data.json')), `analysisDir ${analysisDir}`);
            return { stateFile: path.relative(ide.userData, stateFile) };
        });
        if (!analysisDir) { return; }

        // --- The Code Forecast, switched from the IDE; a browser on the same scene follows the room.
        const browser = await launchChromium();
        try {
            const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded, undefined, { timeout: 90000 });
            await evidence.check('Switching the IDE\'s scene to the Dependency graph writes dependency-graph.json in the analysis folder', async () => {
                const result = await ide.exec(() => window.codexr.codexr.switchSceneMode('dependency-graph'));
                assert.equal(result?.ok, true, result?.message);
                await page.waitForFunction(() => !!window.CodeXRDependencyGraphRuntime?.getSmellsState?.().report, undefined, { timeout: 240000 });
                const file = await waitUntil(() => fs.existsSync(path.join(analysisDir, 'dependency-graph.json')), 60000);
                assert.ok(file, 'no dependency-graph.json');
                return true;
            });
            await evidence.check('Switching the IDE\'s scene to the Code forecast writes forecast/forecast.json in the analysis folder', async () => {
                const result = await ide.exec(() => window.codexr.codexr.switchSceneMode('forecast'));
                assert.equal(result?.ok, true, result?.message);
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().entity?.status === 'ready', undefined, { timeout: 240000 });
                const file = await waitUntil(() => fs.existsSync(path.join(analysisDir, 'forecast', 'forecast.json')), 60000);
                assert.ok(file, 'no forecast/forecast.json');
                return true;
            });

            // --- The MCP server, started with the command the IDE hands every chat.
            const mcp = await McpStdioClient.start(process.execPath, [MCP_ENTRY, '--root', project.root, '--analysis', analysisDir, '--state', stateFile]);
            try {
                const tools = await mcp.tools();
                await evidence.check('The IDE\'s Code-XR MCP server lists the four new tools next to the old ones', () => {
                    for (const tool of [...NEW_TOOLS, 'get_analysis_status', 'get_metrics', 'get_hotspots', 'get_dependencies', 'get_evolution', 'get_functions']) {
                        assert.ok(tools.includes(tool), `${tool} missing from ${tools.join(', ')}`);
                    }
                    return tools;
                });
                await evidence.check(`get_file_risk on ${RISKY} names its risk level and the billing <-> loans cycle`, async () => {
                    const text = await mcp.call('get_file_risk', { path: RISKY });
                    assert.match(text, /risk/i);
                    assert.match(text, /cycle/i, text);
                    assert.match(text, /loans/, text);
                    return text.slice(0, 900);
                });
                await evidence.check('get_forecast answers from the forecast the IDE computed, with the hot files on top', async () => {
                    const text = await mcp.call('get_forecast');
                    assert.doesNotMatch(text, /No Code Forecast yet/, text);
                    assert.match(text, /services\/(billing|loans)\.py/, text);
                    return text.slice(0, 900);
                });
                await evidence.check('get_architecture_smells reports the billing <-> loans cycle', async () => {
                    const text = await mcp.call('get_architecture_smells');
                    assert.match(text, /cycle/i, text);
                    assert.match(text, /billing/, text);
                    assert.match(text, /loans/, text);
                    return text.slice(0, 900);
                });
                await evidence.check('get_evolution_anomalies answers (a report, or what is still being prepared)', async () => {
                    const text = await mcp.call('get_evolution_anomalies');
                    assert.ok(text.length > 20, text);
                    return text.slice(0, 600);
                });
                await evidence.check('get_knowledge (#640) names the project\'s truck factor and who owns the files, from the forecast the IDE computed', async () => {
                    assert.ok(tools.includes('get_knowledge'), tools.join(', '));
                    const text = await mcp.call('get_knowledge');
                    assert.match(text, /truck factor/i, text);
                    assert.match(text, /(Ada|Linus|Code-XR) Demo|A\.D\.|L\.D\./, text);
                    assert.doesNotMatch(text, /@code-xr\.invalid/, 'no e-mail addresses');
                    return text.slice(0, 900);
                }, { issues: [640] });
            } finally {
                mcp.close();
            }

            // --- The risk lens in Monaco.
            await closeToasts(ide).catch(() => undefined);
            const lens = await evidence.check(`Opening ${RISKY} in the editor shows the Code-XR risk lens on line 1`, async () => {
                await openFile(ide, RISKY, { backToChats: false });
                // The Explorer's button again hides the side bar: the editor gets the room the lens title needs.
                await clickEl(ide, 'button[data-view="explorer"]', 'the Explorer (hide)');
                const lenses = await waitUntil(async () => {
                    const found = await codeLenses(ide);
                    return found.some((text) => /risk ·/i.test(text)) ? found : null;
                }, 60000, 1000);
                assert.ok(lenses, `lenses: ${JSON.stringify(await codeLenses(ide))}`);
                return lenses.find((text) => /risk ·/i.test(text));
            });
            await evidence.shot(ide.screenTarget(), 'risk-lens', `The risk lens on line 1 of ${RISKY} in the IDE's editor`);
            if (!lens) { return; }

            // Ask agent drafts into a new chat with the selected agent: pick the local model first.
            await fill(ide, '[data-testid="af-new-agent"]', agentRef).catch(() => undefined);
            const openPick = async () => {
                await realClickWhere(ide, '.codelens-decoration a', 'risk ·');
                const rows = await waitUntil(() => quickInputRows(ide).then((found) => (found?.length ? found : null)), 15000, 500);
                // Still open a moment later: nothing (Monaco's focus) closed it behind the click.
                await sleep(1200);
                return rows && (await quickInputRows(ide));
            };
            const rows = await evidence.check('Clicking the lens opens the IDE\'s quick input with the reasons, the precautions, "Show in XR" and "Ask agent about this risk"', async () => {
                const shown = await openPick();
                assert.ok(shown, 'the quick input did not open');
                assert.ok(shown.some((row) => /^Be careful because: /.test(row)), shown.join(' | '));
                assert.ok(shown.some((row) => /cycle/i.test(row)), shown.join(' | '));
                assert.ok(shown.some((row) => /^Show in XR/.test(row)), shown.join(' | '));
                assert.ok(shown.some((row) => /^Ask agent about this risk/.test(row)), shown.join(' | '));
                return shown;
            });
            await evidence.shot(ide.screenTarget(), 'risk-pick', 'The risk lens\'s quick pick: why the file is risky, what to do before editing, Show in XR and Ask agent');
            if (!rows) { return; }

            await evidence.check('"Show in XR" keeps the scene on the Code forecast and focuses the file there', async () => {
                await ide.exec(() => {
                    const row = [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-row')].find((node) => /^Show in XR/.test(node.innerText.trim()));
                    row?.click();
                    return !!row;
                });
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().active === true, undefined, { timeout: 30000 });
                const status = await waitUntil(() => ide.exec(() => document.body.innerText.match(/Showing [^\n]+ in the Code forecast[^\n]*/)?.[0] || null), 15000, 500);
                const state = await page.evaluate(() => window.CodeXRForecastRuntime.getState());
                return { active: state.active, status };
            });
            await page.waitForTimeout(1500);
            await evidence.shot(page, 'show-in-xr-forecast', 'The scene after "Show in XR": the Code forecast, focused on billing.py (the IDE\'s scene opened in a browser)');

            // --- #640: the same forecast, switched to its Knowledge layer (who knows each file).
            const knowledge = await evidence.check('The forecast\'s Knowledge layer: buildings coloured by owner, the truck-factor banner, no weather', async () => {
                await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('knowledge'));
                await page.waitForTimeout(1500);
                const state = await page.evaluate(() => window.CodeXRForecastRuntime.getState());
                assert.equal(state.layer, 'knowledge');
                assert.equal(state.knowledge.available, true, JSON.stringify(state.knowledge));
                assert.equal(state.knowledge.weatherVisible, false, 'the weather is hidden');
                assert.match(state.knowledge.banner, /^Truck factor \d+ \| /);
                assert.ok(!/@/.test(state.knowledge.banner), 'no e-mail in the scene');
                return { banner: state.knowledge.banner, legend: state.knowledge.legend, ghosts: state.knowledge.ghosts };
            }, { issues: [640] });
            if (knowledge) {
                await page.evaluate(() => window.CodeXRForecastRuntime.hoverFile?.(null));
                // Closer, as a person walking up to the table (the same framing as ide-night-features' forecast city).
                await page.evaluate(([p, t]) => {
                    const rig = document.getElementById('rig');
                    const look = document.getElementById('head')?.components['look-controls'];
                    if (!rig || !look) { return; }
                    rig.object3D.rotation.set(0, 0, 0);
                    rig.object3D.position.set(p.x, p.y, p.z);
                    look.yawObject.rotation.y = Math.atan2(-(t.x - p.x), -(t.z - p.z));
                    look.pitchObject.rotation.x = Math.atan2(t.y - p.y, Math.hypot(t.x - p.x, t.z - p.z));
                }, [{ x: 0.25, y: 2.55, z: -14.1 }, { x: 0.25, y: 0.95, z: -18 }]);
                await page.waitForTimeout(1500);
                await evidence.shot(page, 'knowledge-layer', 'The Code forecast\'s Knowledge layer in the IDE\'s scene: the city by main owner, ghosts for orphaned files and the truck-factor banner', { issues: [640] });
                await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('weather'));
            }

            const drafted = await evidence.check('"Ask agent about this risk" drafts the briefing in a chat composer, unsent', async () => {
                const reopened = await openPick();
                assert.ok(reopened, 'the quick input did not reopen');
                await ide.exec(() => {
                    const row = [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-row')].find((node) => /^Ask agent about this risk/.test(node.innerText.trim()));
                    row?.click();
                    return !!row;
                });
                const text = await waitUntil(() => composerText(ide).then((value) => (value && value.includes(RISKY) ? value : null)), 60000, 1000);
                assert.ok(text, `composer: ${await composerText(ide)}`);
                assert.match(text, /get_file_risk/);
                assert.match(text, /Do not edit files yet/);
                return text.slice(0, 700);
            });
            await evidence.shot(ide.screenTarget(), 'ask-agent-draft', 'Ask agent: the risk briefing drafted in the chat composer, waiting for the person to press Send');

            if (drafted) {
                await evidence.check('Sending the draft to the local agent: the model is offered the four new Code-XR tools', async () => {
                    const before = mock.chats().length;
                    await clickEl(ide, '[data-testid="af-chat"] [data-testid="af-send"]', 'Send');
                    const body = await waitUntil(() => (mock.chats().length > before ? mock.chats().at(-1) : null), 60000, 1000);
                    assert.ok(body, 'the model received no request');
                    // The local agent offers MCP tools as `<server>__<tool>`: here `code-xr__get_file_risk`.
                    const offered = (body.tools || []).map((tool) => (tool.function?.name || tool.name).replace(/^code-xr__/, ''));
                    for (const tool of NEW_TOOLS) { assert.ok(offered.includes(tool), `${tool} not offered: ${offered.join(', ')}`); }
                    return offered;
                });
            }
        } finally {
            await browser.close();
        }
    },
};
