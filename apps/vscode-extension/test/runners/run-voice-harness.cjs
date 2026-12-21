/**
 * Voice commands harness (#619): loads the voice runtime into the existing
 * mode-cycle and Agent Flow harness pages in Playwright Chromium and checks
 * that spoken and typed commands really change the scene, including (#682)
 * free sentences through the local scorer and a fake host AI.
 *
 * The real SpeechRecognition cannot run headless (no microphone, no speech
 * service), so a fake recognizer is installed before the page loads: it is a
 * stand-in for `webkitSpeechRecognition` that emits the transcripts the test
 * asks for, interim first, then the final result, exactly as Chrome does.
 *
 *   node test/runners/run-voice-harness.cjs              run the scenarios
 *   node test/runners/run-voice-harness.cjs --shots DIR  also write showcase screenshots into DIR
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startStaticServer } = require('../helpers/staticHttpServer.cjs');
const { buildAssembledRuntimes } = require('../manual/buildAssembledRuntimes.cjs');
const { launchHarnessChromium, VENDOR } = require('../helpers/harnessBrowser.cjs');
const { readFlight, waitForFlightEnd, assertFramed, assertHandBack } = require('../helpers/cameraFlightHarness.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const shotsFlag = process.argv.indexOf('--shots');
const shotsDir = shotsFlag > 0 ? path.resolve(process.argv[shotsFlag + 1]) : null;

buildAssembledRuntimes();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The fake recognizer, installed before any page script runs. */
function installFakeRecognition({ supported = true } = {}) {
    if (!supported) {
        delete window.SpeechRecognition;
        delete window.webkitSpeechRecognition;
        Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true });
        return;
    }
    const fake = { instances: [], current: null };
    class FakeSpeechRecognition {
        constructor() { fake.instances.push(this); }
        start() { fake.current = this; setTimeout(() => this.onstart?.(), 10); }
        stop() { setTimeout(() => this.finish(), 10); }
        abort() { setTimeout(() => this.finish(), 0); }
        finish() { if (fake.current === this) { fake.current = null; this.onend?.(); } }
        emit(transcripts, isFinal) {
            const result = transcripts.map((transcript) => ({ transcript, confidence: 0.9 }));
            result.isFinal = isFinal;
            this.onresult?.({ resultIndex: 0, results: [result] });
        }
    }
    window.SpeechRecognition = FakeSpeechRecognition;
    window.webkitSpeechRecognition = FakeSpeechRecognition;
    window.__voiceFake = fake;
}

async function routeFonts(page) {
    await page.route(/cdn\.aframe\.io\/fonts\/Roboto-msdf\.(json|png)/, (route) => {
        const name = route.request().url().endsWith('.png') ? 'Roboto-msdf.png' : 'Roboto-msdf.json';
        return route.fulfill({ path: path.join(VENDOR, 'fonts', name) });
    });
}

async function openPage(browser, url, options = {}) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: shotsDir ? 2 : 1 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await routeFonts(page);
    await page.addInitScript(installFakeRecognition, { supported: options.supported !== false });
    if (options.initScript) { await page.addInitScript(options.initScript); }
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.addScriptTag({ url: '/test/manual/assembled/codexrVoiceRuntime.js' });
    await page.waitForFunction(() => window.CodeXRVoiceRuntime?.getState().mounted === true, null, { timeout: 10000 });
    page.voiceErrors = errors;
    return page;
}

/** Holds V, lets the fake recognizer hear `interim` then `final`, releases V. */
async function speak(page, finalText, { interim, holdForShot } = {}) {
    await page.keyboard.down('v');
    // The recognizer's own start event, not just the start() call.
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    if (interim) {
        await page.evaluate((text) => window.__voiceFake.current.emit([text], false), interim);
        if (holdForShot) { await holdForShot(); }
    }
    await page.evaluate((text) => window.__voiceFake.current.emit(Array.isArray(text) ? text : [text], true), finalText);
    await page.keyboard.up('v');
    await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().listening === false, null, { timeout: 5000 });
    return page.evaluate(() => window.CodeXRVoiceRuntime.getState().last);
}

async function shot(page, name) {
    if (!shotsDir) { return; }
    fs.mkdirSync(shotsDir, { recursive: true });
    const file = path.join(shotsDir, `${name}.png`);
    await page.screenshot({ path: file });
    console.log(`[voice-harness] screenshot ${file}`);
}

async function hideHarnessChrome(page) {
    await page.addStyleTag({ content: '#test-status,#test-controls,[data-testid="agent-flow-harness-status"],#controls{display:none!important}' });
}

async function runModeScenario(browser, server) {
    const page = await openPage(browser, server.url('test/manual/xr-mode-cycle-harness.html'), {
        // Clean slate: no stored consent, English.
        initScript: () => { try { globalThis.localStorage.removeItem('codexr:voice:consent'); globalThis.localStorage.setItem('codexr:voice:lang', 'en'); } catch { /* ignore */ } },
    });
    await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded, null, { timeout: 10000 });
    await page.waitForFunction(() => !!window.CodeXRAnalysisModeRuntime?.selectModeOption, null, { timeout: 10000 });
    await hideHarnessChrome(page);
    // Closer to the table than the harness default, for legible screenshots.
    await page.evaluate(() => {
        const rig = document.getElementById('rig');
        rig.setAttribute('position', '1.2 2.7 -12.6');
        rig.setAttribute('rotation', '-16 8 0');
    });
    let state = await page.evaluate(() => window.CodeXRVoiceRuntime.getState());
    assert.equal(state.supported, true, 'the fake recognizer counts as supported');
    assert.equal(state.consented, false);
    assert.equal(await page.getAttribute('[data-codexr-voice="mic"]', 'data-state'), 'idle');

    // First press asks for consent; nothing listens until it is given.
    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"]', { timeout: 5000 });
    await page.keyboard.up('v');
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).listening, false, 'no listening before consent');
    await shot(page, '00-consent');
    await page.click('[data-codexr-voice="consent-yes"]');
    await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().listening === true, null, { timeout: 5000 });
    await page.evaluate(() => window.__voiceFake.current.abort());
    await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().listening === false);
    assert.equal(await page.evaluate(() => globalThis.localStorage.getItem('codexr:voice:consent')), 'granted');

    // "show dependency graph" switches the analysis through the selector option.
    const last = await speak(page, 'show dependency graph', {
        interim: 'show dependency',
        holdForShot: async () => {
            assert.equal(await page.getAttribute('[data-codexr-voice="mic"]', 'data-state'), 'listening');
            assert.match(await page.textContent('[data-codexr-voice="caption"]'), /show dependency/);
            await shot(page, '01-listening-caption');
        },
    });
    assert.equal(last.command.intent, 'mode');
    assert.equal(last.result.ok, true, last.result.message);
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'dependency-graph', null, { timeout: 10000 });
    await page.waitForFunction(() => {
        const graph = document.querySelector('[codexr-dependency-graph]')?.components?.['codexr-dependency-graph'];
        return graph && Object.keys(graph.nodes || {}).length > 0;
    }, null, { timeout: 15000 });
    await sleep(900);
    assert.match(await page.textContent('[data-codexr-voice="toast"]'), /Opening Dependency graph/);
    await shot(page, '02-toast-dependency-graph');

    // "focus on server" finds src/server.ts among the graph's nodes, pins + marks
    // it and (#635) flies the desktop camera there.
    const flightsBefore = (await readFlight(page)).flights;
    const focus = await speak(page, ['focus on server', 'focus on serve']);
    assert.equal(focus.command.intent, 'focus');
    assert.equal(focus.result.ok, true, focus.result.message);
    assert.equal(focus.result.path, 'src/server.ts');
    assert.equal(focus.result.flown, true, 'the camera flies on a desktop screen');
    assert.equal(focus.result.message, 'Flying to src/server.ts');
    await page.waitForSelector('#codexr-reveal-marker', { state: 'attached', timeout: 5000 });
    const graphFlight = await waitForFlightEnd(page, flightsBefore);
    assertFramed(graphFlight, 'voice fly to (dependency graph)');
    await sleep(500);
    await shot(page, '03-focus-marker');
    // Any input of the viewer's own hands the camera back mid-flight.
    await assertHandBack(page, () => speak(page, 'fly to analysis'), 'voice fly to');

    // Typed fallback: "/" opens the box; Spanish works too.
    await page.keyboard.press('/');
    await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]');
    await page.keyboard.type('restablece la vista');
    await page.keyboard.press('Enter');
    state = await page.evaluate(() => window.CodeXRVoiceRuntime.getState());
    assert.equal(state.last.typed, true);
    assert.equal(state.last.result.intent, 'reset-view');
    assert.equal(state.last.result.message, 'Vista restablecida');
    assert.equal(await page.evaluate(() => document.getElementById('codexr-reveal-marker')), null, 'reset clears the marker');
    // Typed keys must not reach the scene's WASD controls.
    await page.keyboard.type('wwww');
    const rigZ = await page.evaluate(() => document.getElementById('rig').getAttribute('position').z);
    await sleep(300);
    assert.equal(await page.evaluate(() => document.getElementById('rig').getAttribute('position').z), rigZ, 'typing does not walk the rig');
    // A movement key held while "/" opens the box is released inside it: the
    // release must still reach the scene, or the camera walks on by itself.
    await page.keyboard.press('Escape');
    await page.mouse.click(700, 120);
    const headZ = () => page.evaluate(() => document.getElementById('head').object3D.position.z);
    await page.keyboard.down('w');
    await sleep(150);
    await page.keyboard.press('/');
    await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]');
    await page.keyboard.up('w');
    // wasd-controls eases out for a moment after a release; held, it never stops.
    await sleep(1500);
    const releasedAt = await headZ();
    await sleep(500);
    assert.ok(Math.abs((await headZ()) - releasedAt) < 0.01, 'a key released in the command box stops the walk');
    await page.fill('[data-codexr-voice="command-box"] input', '');
    await page.keyboard.type('vuelve al análisis clásico');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'single', null, { timeout: 10000 });
    await page.keyboard.press('Escape');

    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).commandBoxOpen, false);

    // Playback outside a timeline answers instead of failing silently.
    const play = await speak(page, 'play');
    assert.equal(play.result.ok, false);
    assert.equal(play.result.message, 'Playback works in project evolution, agent flow and the Team layer of the Code forecast');

    // Help overlay.
    await speak(page, 'what can I say');
    await page.waitForSelector('[data-codexr-voice="help"][data-shown="true"]');
    await shot(page, '04-help-overlay');
    await page.keyboard.press('Escape');
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).helpOpen, false);

    // #707 N10: in a headset the help card is invisible. Entering VR closes an open
    // one; "help" there opens none and puts example phrases on the VR caption.
    await speak(page, 'what can I say');
    await page.waitForSelector('[data-codexr-voice="help"][data-shown="true"]');
    await page.evaluate(() => {
        const scene = document.querySelector('a-scene');
        scene.__isBeforeVr = scene.is;
        scene.is = (state) => state === 'vr-mode' || scene.__isBeforeVr.call(scene, state);
        scene.emit('enter-vr');
    });
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).helpOpen, false, 'enter-vr closes the help card');
    const vrHelp = await speak(page, 'help');
    assert.equal(vrHelp.result.ok, true);
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).helpOpen, false, 'no help card in VR');
    const vrCaption = await page.evaluate(() => document.querySelector('[data-codexr-voice="vr-caption"] a-text').getAttribute('value'));
    assert.match(vrCaption, /Try saying: “show dependency graph”/, `the VR caption carries examples: ${vrCaption}`);
    // (The glyph check is in test/analysis/vrVoiceHelp.test.cjs: this page does not load the Code-XR font.)
    // "turn on AI interpretation" in VR: no DOM consent card, a VR notice instead.
    await speak(page, 'turn on AI interpretation');
    await sleep(50);
    assert.notEqual(await page.evaluate(() => document.querySelector('[data-codexr-voice="consent"]').getAttribute('data-shown')), 'true', 'no AI consent card in VR');
    assert.match(await page.evaluate(() => document.querySelector('[data-codexr-voice="vr-caption"] a-text').getAttribute('value')), /outside the headset/);
    await page.evaluate(() => {
        const scene = document.querySelector('a-scene');
        scene.is = scene.__isBeforeVr;
        scene.emit('exit-vr');
    });

    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runAgentFlowScenario(browser, server) {
    const page = await openPage(browser, server.url('test/manual/agent-flow-harness.html'), {
        initScript: () => {
            try { globalThis.localStorage.setItem('codexr:voice:consent', 'granted'); globalThis.localStorage.setItem('codexr:voice:lang', 'en'); } catch { /* ignore */ }
            const subscribers = new Set();
            const snapshot = { quality: 'full', averageFps: 60, frameTimeP95: 16.7, targetFps: 60, xrSession: false };
            window.CodeXRRenderBudgetRuntime = {
                getSnapshot: () => ({ ...snapshot }),
                subscribe: (fn) => { subscribers.add(fn); fn({ ...snapshot }); return () => subscribers.delete(fn); },
                start: () => {},
            };
        },
    });
    await page.waitForFunction(() => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0, null, { timeout: 15000 });
    await page.evaluate(() => window.CodeXRAgentFlowHarness.hideControls());
    await hideHarnessChrome(page);
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    await page.evaluate(() => window.CodeXRAgentFlowHarness.openSample());
    await page.waitForFunction(() => window.CodeXRAgentFlowRuntime.getState().steps > 0, null, { timeout: 15000 });
    const agent = () => page.evaluate(() => window.CodeXRAgentFlowRuntime.getState());

    let result = await speak(page, 'jump to start');
    assert.equal(result.result.ok, true);
    assert.equal((await agent()).stepIndex, -1);
    result = await speak(page, 'play', { interim: 'pla' });
    assert.equal(result.result.message, 'Playing');
    assert.equal((await agent()).playing, true);
    result = await speak(page, 'faster');
    assert.equal((await agent()).speed, 2);
    result = await speak(page, 'más rápido');
    assert.equal(result.result.message, 'Velocidad 4x');
    assert.equal((await agent()).speed, 4);
    await sleep(1500);
    result = await speak(page, 'pause');
    const paused = await agent();
    assert.equal(paused.playing, false);
    assert.ok(paused.stepIndex > -1, 'playback advanced while playing');
    result = await speak(page, 'show heat map');
    assert.equal((await agent()).toggles.heat, true);
    result = await speak(page, 'turn off real time');
    assert.equal((await agent()).realTime, false);
    result = await speak(page, 'go to the end');
    const end = await agent();
    assert.equal(end.stepIndex, end.steps - 1);
    await sleep(900);
    await shot(page, '05-agent-flow-toast');
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

// Night audit r2: the help dialog and the command box are the body's
// children, outside the HUD's border-box rule, so their padding and border
// came on top of `calc(100vw - 32px)`: in the IDE's scene pane (320-560 px
// wide) the help card ran 18 px past the right edge. Both must stay inside a
// narrow scene with the same 16 px margin as the HUD.
async function runNarrowPaneScenario(browser, server) {
    const page = await openPage(browser, server.url('test/manual/xr-mode-cycle-harness.html'), {
        initScript: () => { try { globalThis.localStorage.setItem('codexr:voice:lang', 'en'); } catch { /* ignore */ } },
    });
    await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded, null, { timeout: 10000 });
    await hideHarnessChrome(page);
    const inside = (selector) => page.evaluate((sel) => {
        const box = document.querySelector(sel).getBoundingClientRect();
        return { left: Math.round(box.left), right: Math.round(window.innerWidth - box.right), width: Math.round(box.width), viewport: window.innerWidth };
    }, selector);
    for (const width of [320, 531]) {
        await page.setViewportSize({ width, height: 640 });
        await page.evaluate(() => window.CodeXRVoiceRuntime.run('help'));
        await page.waitForSelector('[data-codexr-voice="help"][data-shown="true"]');
        const card = await inside('[data-codexr-voice="help"] .cxv-card');
        assert.ok(card.left >= 15 && card.right >= 15, `${width} px: the help card keeps its margin inside the scene ${JSON.stringify(card)}`);
        if (width === 320) { await shot(page, '07-narrow-help'); }
        await page.keyboard.press('Escape');
        await page.evaluate(() => window.CodeXRVoiceRuntime.openCommandBox());
        await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]');
        const box = await inside('[data-codexr-voice="command-box"]');
        assert.ok(box.left >= 15 && box.right >= 15, `${width} px: the command box keeps its margin inside the scene ${JSON.stringify(box)}`);
        await page.keyboard.press('Escape');
    }
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runUnsupportedScenario(browser, server) {
    // No recognizer and no microphone API either (#687: with a microphone the local engine would take over).
    const page = await openPage(browser, server.url('test/manual/xr-mode-cycle-harness.html'), {
        supported: false,
        initScript: () => { try { Object.defineProperty(globalThis.navigator, 'mediaDevices', { value: undefined, configurable: true }); } catch { /* ignore */ } },
    });
    await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded, null, { timeout: 10000 });
    await hideHarnessChrome(page);
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).supported, false);
    assert.equal(await page.getAttribute('[data-codexr-voice="mic"]', 'data-state'), 'unsupported');
    // V opens the typed box with the reason, instead of a silent button.
    await page.keyboard.press('v');
    await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]');
    assert.match(await page.textContent('[data-codexr-voice="command-box"]'), /not available in this browser/);
    await page.keyboard.type('show dependency graph');
    await sleep(200);
    await shot(page, '06-unsupported-typed-box');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'dependency-graph', null, { timeout: 10000 });
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

/**
 * #682 free language: the local scorer and, behind the consent card, a fake
 * host interpreter standing in for the editor's AI (window.CodeXRVoiceAiHost,
 * the hook the runtime prefers over the collaboration room). It records every
 * request, so the test checks what would leave the scene.
 */
async function runFreeLanguageScenario(browser, server) {
    const page = await openPage(browser, server.url('test/manual/xr-mode-cycle-harness.html'), {
        initScript: () => {
            try {
                globalThis.localStorage.setItem('codexr:voice:consent', 'granted');
                globalThis.localStorage.setItem('codexr:voice:lang', 'es');
                globalThis.localStorage.removeItem('codexr:voice:ai-consent');
            } catch { /* ignore */ }
            window.__aiRequests = [];
            window.CodeXRVoiceAiHost = {
                interpret(request) {
                    window.__aiRequests.push(request);
                    return new Promise((resolve) => setTimeout(() => resolve({ ok: true, actions: [{ intent: 'mode', mode: 'single' }, { intent: 'run_shell', cmd: 'rm -rf /' }], reply: 'Vuelvo al análisis clásico' }), 1500));
                },
            };
        },
    });
    await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded, null, { timeout: 10000 });
    await page.waitForFunction(() => !!window.CodeXRAnalysisModeRuntime?.selectModeOption, null, { timeout: 10000 });
    await hideHarnessChrome(page);
    const voiceState = () => page.evaluate(() => window.CodeXRVoiceRuntime.getState());
    const lastDone = async (count) => {
        await page.waitForFunction((n) => window.CodeXRVoiceRuntime.getState().history.filter((entry) => entry.done).length >= n, count, { timeout: 15000 });
        return (await voiceState()).last;
    };

    // Local scorer: no AI involved, the caption says what was understood.
    let last = await speak(page, 'enséñame cómo se relacionan los módulos, quién importa a quién');
    assert.equal(last.source, 'local');
    assert.equal(last.command.mode, 'dependency-graph');
    assert.match(await page.textContent('[data-codexr-voice="caption"]'), /Entendido\s*abrir el grafo de dependencias/);
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'dependency-graph', null, { timeout: 15000 });
    await shot(page, '07-free-language-understood');
    assert.equal((await page.evaluate(() => window.__aiRequests.length)), 0, 'the scorer answered locally');

    // An unanswered AI card goes away with the next command: it neither stays
    // over the scene nor sends the old sentence later (night 11-dic).
    await speak(page, 'blorp sin sentido');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"][data-kind="ai"]', { timeout: 5000 });
    last = await speak(page, 'vuelve al análisis clásico');
    assert.equal(last.command.intent, 'mode');
    assert.equal(await page.getAttribute('[data-codexr-voice="consent"]', 'data-shown'), 'false', 'the next command closes the stale AI card');
    assert.equal(await page.evaluate(() => window.__aiRequests.length), 0, 'the stale sentence is never sent');
    assert.equal(await page.evaluate(() => globalThis.localStorage.getItem('codexr:voice:ai-consent')), null, 'no consent stored');
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'single', null, { timeout: 15000 });
    await speak(page, 'enséñame cómo se relacionan los módulos, quién importa a quién');
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'dependency-graph', null, { timeout: 15000 });

    // Nothing local fits: the AI consent card, nothing sent before the answer.
    await speak(page, 'lo de las cositas que se mueven solas');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"][data-kind="ai"]', { timeout: 5000 });
    assert.match(await page.textContent('[data-codexr-voice="consent"]'), /nunca su contenido/);
    assert.equal(await page.evaluate(() => window.__aiRequests.length), 0, 'no request before consent');
    await shot(page, '08-ai-consent');
    await page.click('[data-codexr-voice="ai-consent-yes"]');
    await page.waitForSelector('[data-codexr-voice="caption"][data-kind="thinking"]', { timeout: 3000 });
    const thinkingState = await voiceState();
    assert.equal(thinkingState.aiPending, true, JSON.stringify(thinkingState.last?.result));
    await shot(page, '09-ai-thinking');
    last = await lastDone(5);
    assert.equal(last.source, 'ai');
    assert.equal(last.result.ok, true, last.result.message);
    assert.deepEqual(last.actions.map((action) => action.intent), ['mode'], 'the invalid action never runs');
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'single', null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => globalThis.localStorage.getItem('codexr:voice:ai-consent')), 'granted');
    const request = await page.evaluate(() => window.__aiRequests[0]);
    assert.deepEqual(Object.keys(request).sort(), ['files', 'lang', 'mode', 'requestId', 'utterance']);
    assert.equal(request.utterance, 'lo de las cositas que se mueven solas');
    assert.equal(request.lang, 'es');
    assert.equal(request.mode, 'dependency-graph');
    assert.ok(request.files.includes('src/server.ts'), 'the file names of the view go along, nothing else');
    assert.ok(Array.isArray(request.files) && request.files.every((file) => typeof file === 'string'));

    // A slow host: the scene gives up at 15 s with a clear message.
    await page.evaluate(() => { window.CodeXRVoiceAiHost.interpret = (req) => { window.__aiRequests.push(req); return new Promise(() => {}); }; });
    await speak(page, 'blorp zibble wobble');
    await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().aiPending === false, null, { timeout: 20000 });
    last = await lastDone(6);
    assert.equal(last.result.reason, 'timeout');
    assert.match(last.result.message, /15 segundos/);

    // Revoking: "desactiva la IA", then an unknown sentence is not sent.
    const sent = await page.evaluate(() => window.__aiRequests.length);
    last = await speak(page, 'desactiva la IA');
    assert.equal(last.result.intent, 'ai');
    assert.equal(await page.evaluate(() => globalThis.localStorage.getItem('codexr:voice:ai-consent')), 'revoked');
    last = await speak(page, 'blorp zibble wobble otra vez');
    assert.match(last.result.message, /desactivada/);
    assert.equal(await page.evaluate(() => window.__aiRequests.length), sent, 'nothing sent after revoking');

    // The help card says free language works.
    await speak(page, 'ayuda');
    await page.waitForSelector('[data-codexr-voice="help-free"]');
    assert.match(await page.textContent('[data-codexr-voice="help-free"]'), /Dilo a tu manera/);
    await page.keyboard.press('Escape');

    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

/**
 * #687 local speech-to-text, as in the Code-XR IDE's WebView2: the browser's
 * recognizer exists but fails with `network`. The scene switches to the local
 * engine, asks before the one-time model download (size and source on the
 * card), records a real Web Audio signal through a fake getUserMedia, and sends
 * 16 kHz PCM to a fake host (window.CodeXRVoiceSpeechHost, the hook the
 * runtime prefers over the collaboration room); the returned text runs
 * through the normal pipeline.
 */
async function runLocalSpeechScenario(browser, server) {
    const page = await openPage(browser, server.url('test/manual/xr-mode-cycle-harness.html'), {
        initScript: () => {
            try {
                globalThis.localStorage.setItem('codexr:voice:consent', 'granted');
                globalThis.localStorage.setItem('codexr:voice:lang', 'es');
                globalThis.localStorage.removeItem('codexr:voice:engine');
                globalThis.sessionStorage.removeItem('codexr:voice:browser-failed');
            } catch { /* ignore */ }
            // WebView2: a recognizer with no service behind it.
            class NoServiceRecognition {
                start() { setTimeout(() => { this.onerror?.({ error: 'network' }); this.onend?.(); }, 20); }
                stop() {}
                abort() {}
            }
            window.webkitSpeechRecognition = NoServiceRecognition;
            window.SpeechRecognition = NoServiceRecognition;
            // A microphone that plays a tone: real Web Audio through the runtime's capture.
            window.__micCalls = 0;
            globalThis.navigator.mediaDevices.getUserMedia = async () => {
                window.__micCalls++;
                const context = new globalThis.AudioContext();
                const oscillator = context.createOscillator();
                const destination = context.createMediaStreamDestination();
                oscillator.connect(destination);
                oscillator.start();
                return destination.stream;
            };
            window.__speech = { state: 'absent', downloads: 0, requests: [] };
            window.CodeXRVoiceSpeechHost = {
                status: () => ({ state: window.__speech.state, model: { label: 'Whisper small (multilingual)', megabytes: 250, source: 'huggingface.co/onnx-community/whisper-small' } }),
                download: (onStatus) => new Promise((resolve) => {
                    window.__speech.downloads++;
                    let received = 0;
                    const timer = setInterval(() => {
                        received += 20e6;
                        onStatus({ state: 'downloading', received, total: 80e6 });
                        if (received >= 80e6) { clearInterval(timer); window.__speech.state = 'ready'; resolve({ state: 'ready' }); }
                    }, 150);
                }),
                // #697: the live transcript of the audio so far, piece by piece.
                partial: (piece) => {
                    window.__speech.pieces = (window.__speech.pieces || 0) + 1;
                    return piece.seq === 0 ? 'muestra el grafo' : 'muestra el grafo de dependencias';
                },
                transcribe: (request) => new Promise((resolve) => {
                    window.__speech.requests.push(request);
                    setTimeout(() => resolve({ ok: true, text: 'muestra el grafo de dependencias' }), 800);
                }),
            };
        },
    });
    await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded, null, { timeout: 10000 });
    await page.waitForFunction(() => !!window.CodeXRAnalysisModeRuntime?.selectModeOption, null, { timeout: 10000 });
    await hideHarnessChrome(page);
    const voiceState = () => page.evaluate(() => window.CodeXRVoiceRuntime.getState());
    assert.equal((await voiceState()).engine, 'browser', 'Web Speech is tried first');

    // The browser fails with `network`: local engine, remembered for the session; the model is not there yet.
    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"][data-kind="speech"]', { timeout: 5000 });
    await page.keyboard.up('v');
    assert.equal((await voiceState()).engine, 'local');
    assert.equal(await page.evaluate(() => globalThis.sessionStorage.getItem('codexr:voice:browser-failed')), 'true');
    const card = await page.textContent('[data-codexr-voice="consent"]');
    assert.match(card, /250 MB/);
    assert.match(card, /huggingface\.co\/onnx-community\/whisper-small/);
    assert.match(card, /nunca sale de este ordenador/);
    assert.equal(await page.evaluate(() => window.__speech.downloads + window.__micCalls), 0, 'nothing downloaded, microphone untouched before consent');
    await shot(page, '10-speech-model-consent');

    // Consent: the download, with progress, then ready.
    await page.click('[data-codexr-voice="speech-consent-yes"]');
    await page.waitForFunction(() => /Descargando el modelo de voz/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    await shot(page, '11-speech-model-download');
    await page.waitForFunction(() => /modelo de voz está listo/.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || document.body.textContent), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__speech.downloads), 1);

    // Push to talk: record, "Transcribiendo...", the text runs as a spoken command.
    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    // #697: while the key is held, the words so far and the command they already make.
    await page.waitForFunction(() => /muestra el grafo/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    // The second piece (0.8 s in) brings the whole phrase and, with it, the command it makes.
    await page.waitForFunction(() => /muestra el grafo de dependencias\u2026 \u2192 \S/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 5000 })
        .catch(async () => { throw new Error(`the understood command is not shown live: ${await page.textContent('[data-codexr-voice="caption"]')}`); });
    await sleep(300);
    await shot(page, '12a-local-live-transcript');
    await page.keyboard.up('v');
    await page.waitForFunction(() => /Transcribiendo/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    assert.equal((await voiceState()).transcribing, true);
    await shot(page, '12-local-transcribing');
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'dependency-graph', null, { timeout: 15000 });
    const last = (await voiceState()).last;
    assert.equal(last.heard, 'muestra el grafo de dependencias');
    assert.equal(last.typed, false);
    const request = await page.evaluate(() => window.__speech.requests[0]);
    assert.deepEqual(Object.keys(request).sort(), ['chunks', 'lang', 'requestId']);
    assert.equal(request.lang, 'es');
    const bytes = await page.evaluate((chunks) => chunks.reduce((sum, chunk) => sum + atob(chunk).length, 0), request.chunks);
    assert.ok(bytes > 0.8 * 32000 && bytes < 3 * 32000, `about 1.2 s of 16 kHz 16-bit audio, got ${bytes} bytes`);
    assert.equal(await page.evaluate(() => window.__micCalls), 1);
    assert.ok(await page.evaluate(() => window.__speech.pieces >= 2), 'pieces were streamed while recording');

    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function main() {
    let chromium;
    try {
        ({ chromium } = require('playwright'));
    } catch {
        console.log('[voice-harness] Playwright is not installed; skipped.');
        return;
    }
    const server = await startStaticServer(projectRoot);
    const browser = await launchHarnessChromium(chromium);
    try {
        await runModeScenario(browser, server);
        await runAgentFlowScenario(browser, server);
        await runUnsupportedScenario(browser, server);
        await runNarrowPaneScenario(browser, server);
        await runFreeLanguageScenario(browser, server);
        await runLocalSpeechScenario(browser, server);
    } finally {
        await browser.close();
        await server.close();
    }
    console.log('[voice-harness] voice command validation passed.');
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
