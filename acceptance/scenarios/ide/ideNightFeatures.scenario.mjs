// #631: the night improvements reach the Code-XR IDE. The IDE opens a
// project with a few hundred commits (the demo lab plus extendDemoHistory),
// its own analysis server attaches the new code forecast, the IDE's scene
// control switches the room to it, the dependency graph carries its
// architecture smells, the evolution movie its anomalies, and the voice
// runtime falls back to the typed command box where there is no speech
// recognition (WebKitGTK, the IDE's engine).
//
// The scene pane is a native child webview that Xvfb captures black, so the
// scene is read from the same server in Chromium (as ide-open-project-scene
// does); the voice fallback is checked in WebKitGTK itself, through
// WebKitWebDriver driving the MiniBrowser that ships with webkit2gtk.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MINIBROWSER = process.env.CODEXR_ACCEPTANCE_MINIBROWSER || '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser';

/** Points the scene's camera from `from` at `to` (world metres), as a person walking up would. */
function lookAt(page, from, to) {
    return page.evaluate(([p, t]) => {
        const rig = document.getElementById('rig');
        const head = document.getElementById('head');
        rig.object3D.rotation.set(0, 0, 0);
        rig.object3D.position.set(p.x, p.y, p.z);
        const look = head.components['look-controls'];
        const dx = t.x - p.x; const dy = t.y - p.y; const dz = t.z - p.z;
        look.yawObject.rotation.y = Math.atan2(-dx, -dz);
        look.pitchObject.rotation.x = Math.atan2(dy, Math.hypot(dx, dz));
    }, [from, to]).then(() => sleep(800));
}

/** Switches the scene as the person does in the IDE's Code-XR view: the Analysis picker, else the same IPC it calls. */
async function switchFromIde(ide, mode) {
    return ide.exec(async (target) => {
        const picker = document.querySelector('[data-testid="codexr-scene-mode"]');
        const modes = await window.codexr.codexr.sceneModes();
        const offered = modes?.modes?.find((option) => option.id === target) || null;
        if (picker && [...picker.options].some((option) => option.value === target && !option.disabled)) {
            picker.value = target;
            picker.dispatchEvent(new Event('change', { bubbles: true }));
            return { via: 'picker', offered };
        }
        const result = await window.codexr.codexr.switchSceneMode(target);
        return { via: 'ipc', offered, result };
    }, mode);
}

function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
        server.on('error', reject);
    });
}

/** A WebKitGTK page (MiniBrowser under WebKitWebDriver) on `url`: the IDE's own engine. */
async function webkitPage(url) {
    const port = await freePort();
    const driver = spawn('WebKitWebDriver', [`--port=${port}`], { stdio: 'ignore', detached: true });
    const base = `http://127.0.0.1:${port}`;
    const call = async (method, route, body) => {
        const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        const json = await response.json().catch(() => ({}));
        if (!response.ok) { throw new Error(`WebKitWebDriver ${method} ${route}: ${json?.value?.message ?? response.status}`); }
        return json.value;
    };
    for (let i = 0; i < 40; i += 1) { try { await fetch(`${base}/status`); break; } catch { await sleep(250); } }
    const session = await call('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'MiniBrowser', 'webkitgtk:browserOptions': { binary: MINIBROWSER, args: ['--automation', '--geometry=1280x800'] } } } });
    const id = session.sessionId;
    await call('POST', `/session/${id}/url`, { url });
    return {
        async exec(fn, ...args) {
            const script = `const done = arguments[arguments.length - 1];
                Promise.resolve((${fn.toString()}).apply(null, ${JSON.stringify(args)})).then((value) => done({ ok: true, value }), (error) => done({ ok: false, error: String(error && error.stack || error) }));`;
            const result = await call('POST', `/session/${id}/execute/async`, { script, args: [] });
            if (!result?.ok) { throw new Error(`in WebKitGTK: ${result?.error}`); }
            return result.value;
        },
        async waitFor(fn, timeout = 90000) {
            const end = Date.now() + timeout;
            let last;
            while (Date.now() < end) {
                last = await this.exec(fn).catch((error) => { last = error; return null; });
                if (last) { return last; }
                await sleep(500);
            }
            throw new Error('WebKitGTK: condition not met');
        },
        async screenshot({ path: file }) {
            const png = await call('GET', `/session/${id}/screenshot`);
            fs.writeFileSync(file, Buffer.from(png, 'base64'));
        },
        async close() {
            await call('DELETE', `/session/${id}`).catch(() => {});
            try { process.kill(-driver.pid, 'SIGTERM'); } catch { /* already gone */ }
        },
    };
}

export default {
    id: 'ide-night-features',
    title: 'IDE: code forecast, architecture smells, evolution anomalies and the typed voice box in the IDE\'s scene',
    layer: 'ide',
    issues: [631],
    manual: [
        { name: 'The forecast weather (rain, lightning) and the Director camera move smoothly in the IDE\'s scene pane', why: 'motion is judged by eye, and the native scene pane is captured black under Xvfb' },
        { name: 'Push-to-talk on a Chromium-based host or headset (real microphone)', why: 'no microphone or speech service in the container; WebKitGTK has no speech recognition at all, so the IDE always uses the typed box' },
        { name: 'The XR performance batch feels smoother on a Quest', why: 'needs a headset (multiview, raycast budget)' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project, head } = await context.shared('ide:history-lab', async () => {
            const lab = new DemoProject(scratchDir('ide-night'));
            const tip = extendDemoHistory(lab.root, { commits: 300 });
            const driver = await IdeDriver.launch({ folder: lab.root });
            // A person trusts their own project; Restricted Mode keeps Git-backed features off.
            await driver.trustFolder();
            return { project: lab, ide: driver, head: tip, close: () => driver.close() };
        });
        const commits = Number(project.git('rev-list', '--count', head));
        await evidence.check(`The project has a long Git history (${commits} commits, at least the 75 the forecast needs)`, () => assert.ok(commits >= 75));

        const address = await evidence.check('The IDE analyses the folder and serves its scene on a local address', async () => {
            await ide.waitFor(() => /\d+ files/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 180000, what: 'the scene header' });
            const text = await ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
            assert.match(text, /^https?:\/\/(localhost|127\.0\.0\.1):\d+/);
            return text;
        });
        const offered = await evidence.check('The IDE\'s scene control offers "Code forecast" and it can open', async () => {
            const modes = await ide.waitFor(async () => {
                const value = await window.codexr.codexr.sceneModes();
                return value?.modes?.length ? value : null;
            }, { timeout: 60000, what: 'the scene\'s analyses' });
            const forecast = modes.modes.find((mode) => mode.id === 'forecast');
            assert.ok(forecast, `modes: ${modes.modes.map((mode) => mode.id).join(', ')}`);
            assert.equal(forecast.label, 'Code forecast');
            assert.equal(forecast.enabled, true, forecast.reason || '');
            return modes.modes.map((mode) => `${mode.id}${mode.enabled ? '' : ' (off)'}`);
        });
        await evidence.shot(ide.screenTarget(), 'ide-window', 'The IDE on the long-history demo lab, its scene served by the IDE\'s own analysis server');
        if (!address || !offered) { return; }

        const browser = await launchChromium();
        try {
            const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded, undefined, { timeout: 90000 });
            await page.waitForTimeout(3000);

            // --- Code forecast, switched from the IDE: the room's view moves this browser too.
            const switched = await evidence.check('Picking "Code forecast" in the IDE switches the scene', async () => {
                const answer = await switchFromIde(ide, 'forecast');
                if (answer.via === 'ipc') { assert.equal(answer.result?.ok, true, answer.result?.message); }
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().active === true, undefined, { timeout: 60000 });
                return answer.via;
            });
            if (switched) {
                const forecast = await evidence.check('The forecast learns from the history and draws its city: buildings, districts and weather', async () => {
                    await page.waitForFunction(() => {
                        const state = window.CodeXRForecastRuntime.getState();
                        return state.buildings > 0 && state.entity?.status === 'ready';
                    }, undefined, { timeout: 240000 });
                    const state = await page.evaluate(() => window.CodeXRForecastRuntime.getState());
                    assert.ok(state.files >= 10, `files ${state.files}`);
                    return { files: state.files, buildings: state.buildings, districts: state.districts, weather: state.weather };
                });
                await evidence.check('The hot files of the history (loans.py, billing.py) top the bug-fix forecast', async () => {
                    const dataset = await page.evaluate(async () => {
                        const url = window.CodeXRForecastRuntime.getState().entity?.datasetUrl;
                        return url ? (await fetch(url)).json() : null;
                    });
                    assert.ok(dataset, 'no dataset URL on the forecast entity');
                    assert.equal(dataset.status, 'ready', dataset.message);
                    const top = (dataset.top?.fix || []).slice(0, 5).map((entry) => (typeof entry === 'string' ? entry : entry.path));
                    assert.ok(top.some((file) => /services\/(loans|billing)\.py$/.test(file)), `top fix: ${top.join(', ')}`);
                    return top;
                });
                if (forecast) {
                    await lookAt(page, { x: 0.25, y: 2.55, z: -14.1 }, { x: 0.25, y: 0.95, z: -18 });
                    await page.waitForTimeout(1500);
                    await evidence.shot(page, 'forecast-city', 'Code forecast in the IDE\'s scene: the city coloured by risk, with the weather over it');
                    const hot = await page.evaluate(() => {
                        const url = window.CodeXRForecastRuntime.getState().entity?.datasetUrl;
                        return fetch(url).then((response) => response.json()).then((dataset) => {
                            const first = dataset.top?.fix?.[0];
                            return typeof first === 'string' ? first : first?.path;
                        });
                    });
                    if (hot) {
                        await page.evaluate((file) => window.CodeXRForecastRuntime.hoverFile(file), hot);
                        await page.waitForTimeout(800);
                        await evidence.shot(page, 'forecast-hover', `The hover card of the riskiest file (${hot}), with both probabilities and the reasons`);
                        await page.evaluate(() => window.CodeXRForecastRuntime.hoverFile(null));
                    }
                }
            }

            // --- Dependency graph with its architecture smells.
            const graph = await evidence.check('Picking "Dependency graph" in the IDE opens the graph', async () => {
                const answer = await switchFromIde(ide, 'dependency-graph');
                if (answer.via === 'ipc') { assert.equal(answer.result?.ok, true, answer.result?.message); }
                await page.waitForFunction(() => {
                    const runtime = window.CodeXRDependencyGraphRuntime;
                    return !!runtime?.getSmellsState?.().report;
                }, undefined, { timeout: 240000 });
                return true;
            });
            if (graph) {
                const smells = await evidence.check('The smells overlay turns on and lists the billing <-> loans cycle', async () => {
                    await page.evaluate(() => window.CodeXRDependencyGraphRuntime.setSmellsEnabled(true));
                    await page.waitForTimeout(1500);
                    const state = await page.evaluate(() => {
                        const runtime = window.CodeXRDependencyGraphRuntime;
                        const smellsState = runtime.getSmellsState();
                        const dataset = runtime.getState().projectDataset || runtime.getState().dataset;
                        const paths = Object.fromEntries((dataset?.nodes || []).map((node) => [node.id, node.relativePath || node.label]));
                        smellsState.report.smells.forEach((smell) => { smell.paths = smell.nodeIds.map((id) => paths[id] || id); });
                        return smellsState;
                    });
                    assert.equal(state.enabled, true);
                    const cycle = state.report.smells.find((smell) => smell.kind === 'cycle'
                        && smell.paths.some((file) => /billing\.py$/.test(file)) && smell.paths.some((file) => /loans\.py$/.test(file)));
                    assert.ok(cycle, `smells: ${JSON.stringify(state.report.smells.map((smell) => [smell.id, smell.paths]))}`);
                    return { summary: state.report.summary, cycle: cycle.id, modules: cycle.paths };
                });
                if (smells) {
                    await lookAt(page, { x: 0, y: 3.2, z: -12.6 }, { x: 0, y: 1.2, z: -18 });
                    await page.waitForTimeout(2500);
                    await evidence.shot(page, 'smells-overlay', 'Dependency graph in the IDE\'s scene with the architecture smells overlay on');
                    await page.evaluate((id) => window.CodeXRDependencyGraphRuntime.focusSmell(id), smells.cycle);
                    await page.waitForTimeout(2000);
                    await evidence.shot(page, 'smells-cycle', 'The billing <-> loans cycle focused: the rest of the graph dims');
                }
            }

            // --- Project evolution with its anomalies.
            const evolution = await evidence.check('Picking "Project evolution" in the IDE opens the movie with anomaly markers', async () => {
                const answer = await switchFromIde(ide, 'project-evolution');
                if (answer.via === 'ipc') { assert.equal(answer.result?.ok, true, answer.result?.message); }
                const hasAnomalies = () => (window.CodeXRProjectEvolutionRuntime?.getAnomalyState?.().count || 0) > 0;
                // The IDE makes a movie in the background; when the scene has none yet the
                // person presses Generate on the evolution panel (the same call).
                const ready = await page.waitForFunction(hasAnomalies, undefined, { timeout: 30000 }).then(() => true, () => false);
                if (!ready) { await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.start()); }
                await page.waitForFunction(hasAnomalies, undefined, { timeout: 480000 }).catch(async (error) => {
                    const status = await page.evaluate(() => JSON.stringify(window.CodeXRProjectEvolutionRuntime?.getAnomalyState?.()));
                    throw new Error(`${error.message} (anomaly state ${status}, generated by ${ready ? 'the IDE' : 'Generate'})`);
                });
                return page.evaluate(() => window.CodeXRProjectEvolutionRuntime.getAnomalyState());
            });
            if (evolution) {
                await evidence.check('Stepping through the anomalies highlights the files behind them, the hot files of the history (billing.py, loans.py) among them', async () => {
                    const visits = await page.evaluate(async () => {
                        const runtime = window.CodeXRProjectEvolutionRuntime;
                        const out = [];
                        for (const frame of runtime.getAnomalyState().frames) {
                            await runtime.jumpToAnomalyFrame(frame);
                            await new Promise((resolve) => setTimeout(resolve, 1500));
                            const state = runtime.getAnomalyState();
                            out.push({ frame, kinds: state.atFrame, files: state.highlightedFiles.map((file) => file.split('codexr-demo-lab/').pop()) });
                        }
                        return out;
                    });
                    assert.ok(visits.every((visit) => visit.kinds.length > 0), 'a marked frame without an anomaly');
                    const hot = visits.find((visit) => visit.files.some((file) => /services\/(billing|loans)\.py$/.test(file)));
                    assert.ok(hot, JSON.stringify(visits).slice(0, 1200));
                    await page.evaluate((frame) => window.CodeXRProjectEvolutionRuntime.jumpToAnomalyFrame(frame), hot.frame);
                    await page.waitForTimeout(1500);
                    return visits.map((visit) => `frame ${visit.frame}: ${visit.kinds.join('+')} (${visit.files.slice(0, 3).join(', ')})`);
                });
                await lookAt(page, { x: 0, y: 3.2, z: -12.4 }, { x: 0, y: 1.1, z: -18 });
                await page.waitForTimeout(2000);
                await evidence.shot(page, 'evolution-anomaly', 'Project evolution in the IDE\'s scene, stopped on an anomaly: markers on the timeline and the files responsible highlighted');
            }

            // --- Voice: in Chromium the runtime mounts; the typed box runs a command.
            await evidence.check('The voice runtime is in the IDE\'s scene, and a typed "show the code forecast" switches the analysis', async () => {
                await page.waitForFunction(() => window.CodeXRVoiceRuntime?.getState?.().mounted === true, undefined, { timeout: 30000 });
                await page.evaluate(() => window.CodeXRVoiceRuntime.openCommandBox());
                await page.evaluate(() => window.CodeXRVoiceRuntime.run('show the code forecast'));
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().active === true, undefined, { timeout: 60000 });
                return page.evaluate(() => window.CodeXRVoiceRuntime.getState().last);
            });
            await page.evaluate(() => window.CodeXRVoiceRuntime.openCommandBox());
            await page.waitForTimeout(800);
            await evidence.shot(page, 'voice-typed-chromium', 'The typed command box after "show the code forecast", in the IDE\'s scene opened in a browser');
        } finally {
            await browser.close();
        }

        // --- Voice in WebKitGTK, the IDE's own engine: no speech recognition, so the typed box.
        if (spawnSync('which', ['WebKitWebDriver']).status !== 0 || !fs.existsSync(MINIBROWSER)) {
            evidence.needsHuman('Voice typed fallback in WebKitGTK', 'MiniBrowser or WebKitWebDriver missing');
            return;
        }
        let webkit = null;
        try {
            webkit = await webkitPage(address);
            await evidence.check('In WebKitGTK (the IDE\'s engine) voice reports no speech recognition and the typed command box opens and runs a command', async () => {
                await webkit.waitFor(() => window.CodeXRVoiceRuntime?.getState?.().mounted === true, 120000);
                const before = await webkit.exec(() => ({ supported: window.CodeXRVoiceRuntime.getState().supported, speech: typeof (window.SpeechRecognition || window.webkitSpeechRecognition) }));
                assert.equal(before.supported, false, JSON.stringify(before));
                await webkit.exec(() => window.CodeXRVoiceRuntime.openCommandBox());
                await webkit.exec(() => window.CodeXRVoiceRuntime.run('muestra el pronóstico'));
                const after = await webkit.exec(() => window.CodeXRVoiceRuntime.getState());
                assert.equal(after.commandBoxOpen, true);
                assert.ok(after.last, 'no command recorded');
                return { before, last: after.last };
            });
            await sleep(1500);
            await evidence.shot(webkit, 'voice-typed-webkitgtk', 'WebKitGTK (MiniBrowser, the IDE\'s engine): no microphone button, the typed command box instead');
        } catch (error) {
            await evidence.check('WebKitGTK page for the voice fallback', () => { throw error; });
        } finally {
            await webkit?.close();
        }
    },
};
