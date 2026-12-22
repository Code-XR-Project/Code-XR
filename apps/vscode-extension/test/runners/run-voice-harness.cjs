/**
 * Voice harness (#1159, was the voice commands of #619): loads the voice
 * runtime into the mode-cycle harness page in Playwright Chromium and checks,
 * as a person would, that the microphone talks to the AI chat the person has
 * open: no chat, no microphone; with one, what is said reaches it as said, and
 * its answer is shown and read aloud without its code.
 *
 * The real SpeechRecognition cannot run headless (no microphone, no speech
 * service), so a fake recognizer is installed before the page loads: it is a
 * stand-in for `webkitSpeechRecognition` that emits the transcripts the test
 * asks for, interim first, then the final result, exactly as Chrome does. The
 * chat is a fake `window.CodeXRAgentVoiceHost` (the server's
 * agent-voice-status / agent-voice-send answers) and `speechSynthesis` records
 * what it was asked to say.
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

/**
 * The open chat, as the server would report it, and a speech synthesizer that
 * records what it says. `agents` is the list of open chats; the answer to a
 * sentence comes back on the next status poll.
 */
function installFakeAgent({ agents = [] } = {}) {
    const chat = { agents, sent: [], answer: null, statusCalls: 0 };
    window.__chat = chat;
    window.CodeXRAgentVoiceHost = {
        status: (request) => {
            chat.statusCalls++;
            const result = { requestId: request.requestId, ok: true, agents: chat.agents };
            if (request.agentId && chat.answer) {
                result.reply = { text: chat.answer, at: Date.now() };
                chat.answer = null;
            }
            return result;
        },
        send: (request) => {
            chat.sent.push({ text: request.text, lang: request.lang, agentId: request.agentId });
            const agent = chat.agents.find((entry) => entry.id === request.agentId);
            return agent ? { requestId: request.requestId, ok: true, agent, utteranceId: 'u' + chat.sent.length, at: Date.now() } : { requestId: request.requestId, ok: false, reason: 'no-agent' };
        },
    };
    const spoken = [];
    window.__spoken = spoken;
    const voices = [
        { name: 'Local English', lang: 'en-US', localService: true, default: true },
        { name: 'Local Spanish', lang: 'es-ES', localService: true, default: false },
        { name: 'Cloud English', lang: 'en-GB', localService: false, default: false },
    ];
    const synth = {
        speaking: false,
        getVoices: () => window.__voicesOverride || voices,
        speak: (utterance) => { spoken.push({ text: utterance.text, voice: utterance.voice?.name ?? null, lang: utterance.lang }); },
        cancel: () => { spoken.push({ cancelled: true }); },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    // The real one only takes real SpeechSynthesisVoice objects as its voice.
    window.SpeechSynthesisUtterance = function SpeechSynthesisUtterance(text) { this.text = text; };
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
    await page.addInitScript(installFakeAgent, { agents: options.agents || [] });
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

const CHAT = { id: 'cc-1', kind: 'claude-code', label: 'Claude Code · demo' };
const IDE_CHAT = { id: 'ide-1', kind: 'ide-chat', label: 'Claude Code · Parser review' };
const ANSWER = [
    'The parser is complex because **parseExpression** has 40 branches.',
    '',
    '```ts',
    'function parseExpression(tokens) { /* ... */ }',
    '```',
    '',
    '| file | CCN |',
    '| --- | --- |',
    '| parser.ts | 40 |',
    '',
    'See https://example.com/docs and run `npm test` to check it.',
].join('\n');

async function openScene(browser, server, options) {
    const page = await openPage(browser, server.url('test/manual/xr-mode-cycle-harness.html'), options);
    await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded, null, { timeout: 10000 });
    await hideHarnessChrome(page);
    return page;
}

const cleanSlate = () => {
    try {
        globalThis.localStorage.removeItem('codexr:voice:consent');
        globalThis.localStorage.removeItem('codexr:voice:read-aloud');
        globalThis.localStorage.setItem('codexr:voice:lang', 'en');
    } catch { /* ignore */ }
};

async function runNoAgentScenario(browser, server) {
    const page = await openScene(browser, server, { initScript: cleanSlate });
    await page.waitForFunction(() => window.__chat.statusCalls > 0, null, { timeout: 5000 });
    const state = await page.evaluate(() => window.CodeXRVoiceRuntime.getState());
    assert.equal(state.available, false, 'no open chat: the voice is not offered');
    assert.equal(state.agent, null);
    assert.equal(await page.isVisible('[data-codexr-voice="mic"]'), false, 'no microphone without a chat');
    await page.keyboard.down('v');
    await sleep(200);
    await page.keyboard.up('v');
    await page.keyboard.press('/');
    await sleep(100);
    assert.equal(await page.evaluate(() => window.__voiceFake.instances.length), 0, 'V does not open the microphone');
    assert.notEqual(await page.getAttribute('[data-codexr-voice="command-box"]', 'data-shown'), 'true', '/ does not open the typed box');
    await shot(page, '01-no-agent');
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runAgentScenario(browser, server) {
    const page = await openScene(browser, server, { initScript: cleanSlate, agents: [CHAT] });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    assert.equal(await page.textContent('[data-codexr-voice="agent"]'), CHAT.label, 'the chip names the chat');
    await shot(page, '02-agent-detected');

    // First use: the consent card; nothing is listened to before it.
    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"]', { timeout: 5000 });
    await page.keyboard.up('v');
    assert.equal(await page.evaluate(() => window.__voiceFake.instances.length), 0);
    await page.click('[data-codexr-voice="consent-yes"]');
    await page.evaluate(() => window.__voiceFake.current?.abort());
    await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().listening === false, null, { timeout: 5000 });

    // Spoken: the words reach the chat exactly as said.
    await speak(page, 'why is the parser so complex?', { interim: 'why is the parser', holdForShot: () => shot(page, '03-listening') });
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__chat.sent[0]), { text: 'why is the parser so complex?', lang: 'en', agentId: CHAT.id });
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).waitingForReply, true);

    // The answer: shown as prose, read aloud without code, table, link or command, in a local voice.
    await page.evaluate((text) => { window.__chat.answer = text; }, ANSWER);
    await page.waitForSelector('[data-codexr-voice="reply"][data-shown="true"]', { timeout: 6000 });
    const shown = await page.textContent('[data-codexr-voice="reply"]');
    assert.match(shown, /40 branches/);
    await page.waitForFunction(() => window.__spoken.some((entry) => entry.text), null, { timeout: 3000 });
    const parts = await page.evaluate(() => window.__spoken.filter((entry) => entry.text));
    // Read sentence by sentence (long utterances are cut short by some engines), all in one voice.
    const said = [{ text: parts.map((entry) => entry.text).join(' '), voice: parts[0].voice }];
    assert.ok(parts.every((entry) => entry.voice === parts[0].voice && entry.text.length <= 200));
    assert.match(said[0].text, /The parser is complex because parseExpression has 40 branches/);
    // Code blocks, tables and links go; a short inline name stays, as a word of the sentence.
    assert.doesNotMatch(said[0].text, /function|parser\.ts|CCN|https?:|example\.com|```|`|\*\*/, `only the prose is read: ${said[0].text}`);
    assert.equal(said[0].voice, 'Local English', 'only a voice on this computer reads it');
    await shot(page, '04-answer');

    // Escape stops reading and hides the answer.
    await page.keyboard.press('Escape');
    assert.equal(await page.getAttribute('[data-codexr-voice="reply"]', 'data-shown'), 'false');
    assert.ok(await page.evaluate(() => window.__spoken.some((entry) => entry.cancelled)));

    // Read aloud off: the next answer is shown, not spoken; the choice is remembered.
    await page.click('[data-codexr-voice="read-aloud"]');
    assert.equal(await page.getAttribute('[data-codexr-voice="read-aloud"]', 'aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => globalThis.localStorage.getItem('codexr:voice:read-aloud')), 'off');
    const before = await page.evaluate(() => window.__spoken.filter((entry) => entry.text).length);
    await page.keyboard.press('/');
    await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]', { timeout: 3000 });
    await page.keyboard.type('and the tests?');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chat.sent.length === 2, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__chat.sent[1].text), 'and the tests?');
    await page.evaluate(() => { window.__chat.answer = 'They pass.'; });
    await page.waitForSelector('[data-codexr-voice="reply"][data-shown="true"]', { timeout: 6000 });
    await sleep(200);
    assert.equal(await page.evaluate(() => window.__spoken.filter((entry) => entry.text).length), before, 'read aloud off: nothing spoken');

    // The chat closes: the microphone goes with it.
    await page.evaluate(() => { window.__chat.agents = []; });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'hidden', timeout: 8000 });
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runTwoChatsScenario(browser, server) {
    const page = await openScene(browser, server, {
        initScript: () => { try { globalThis.localStorage.setItem('codexr:voice:consent', 'granted'); globalThis.localStorage.setItem('codexr:voice:lang', 'es'); } catch { /* ignore */ } },
        agents: [IDE_CHAT, CHAT],
    });
    await page.waitForSelector('[data-codexr-voice="agent"]', { state: 'visible', timeout: 6000 });
    assert.equal(await page.textContent('[data-codexr-voice="agent"]'), IDE_CHAT.label, 'the newest chat first');
    await page.click('[data-codexr-voice="agent"]');
    assert.equal(await page.textContent('[data-codexr-voice="agent"]'), CHAT.label, 'a click switches chat');
    await speak(page, '¿por qué es tan complejo el parser?');
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__chat.sent[0]), { text: '¿por qué es tan complejo el parser?', lang: 'es', agentId: CHAT.id });
    await page.evaluate(() => { window.__chat.answer = 'Porque tiene 40 ramas.'; });
    await page.waitForFunction(() => window.__spoken.some((entry) => entry.text), null, { timeout: 6000 });
    const said = await page.evaluate(() => window.__spoken.find((entry) => entry.text));
    assert.equal(said.voice, 'Local Spanish', 'Spanish answer, Spanish local voice');
    await shot(page, '05-two-chats-es');
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runUnsupportedScenario(browser, server) {
    // Firefox-like: no recognizer and no local engine host: the typed box still talks to the chat.
    const page = await openScene(browser, server, { initScript: cleanSlate, agents: [CHAT], supported: false });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    await page.keyboard.press('/');
    await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]', { timeout: 3000 });
    await page.keyboard.type('explain the hotspots');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__chat.sent[0].text), 'explain the hotspots');
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runLocalSpeechScenario(browser, server) {
    // The IDE's webview (WebView2) has a recognizer with no service: Whisper, on this computer, transcribes.
    const page = await openScene(browser, server, {
        agents: [CHAT],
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
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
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
    await shot(page, '06-speech-model-consent');

    // Consent: the download, with progress, then ready.
    await page.click('[data-codexr-voice="speech-consent-yes"]');
    await page.waitForFunction(() => /Descargando el modelo de voz/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    await shot(page, '07-speech-model-download');
    await page.waitForFunction(() => /modelo de voz está listo/.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || document.body.textContent), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__speech.downloads), 1);

    // Push to talk: record, "Transcribiendo...", the text goes to the chat.
    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    // #697: while the key is held, the words so far.
    await page.waitForFunction(() => /muestra el grafo de dependencias/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 5000 })
        .catch(async () => { throw new Error(`the words so far are not shown live: ${await page.textContent('[data-codexr-voice="caption"]')}`); });
    await sleep(300);
    await shot(page, '08-local-live-transcript');
    await page.keyboard.up('v');
    await page.waitForFunction(() => /Transcribiendo/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    assert.equal((await voiceState()).transcribing, true);
    await shot(page, '09-local-transcribing');
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 15000 });
    assert.deepEqual(await page.evaluate(() => window.__chat.sent[0]), { text: 'muestra el grafo de dependencias', lang: 'es', agentId: CHAT.id });
    const last = (await voiceState()).last;
    assert.equal(last.text, 'muestra el grafo de dependencias');
    assert.equal(last.typed, false);
    const request = await page.evaluate(() => window.__speech.requests[0]);
    assert.deepEqual(Object.keys(request).sort(), ['chunks', 'lang', 'requestId']);
    assert.equal(request.lang, 'es');
    const bytes = await page.evaluate((chunks) => chunks.reduce((sum, chunk) => sum + atob(chunk).length, 0), request.chunks);
    // About 1.2 s, longer when screenshots are taken while the key is held.
    assert.ok(bytes > 0.8 * 32000 && bytes < 5 * 32000, `about 1.2 s of 16 kHz 16-bit audio, got ${bytes} bytes`);
    assert.equal(await page.evaluate(() => window.__micCalls), 1);
    assert.ok(await page.evaluate(() => window.__speech.pieces >= 2), 'pieces were streamed while recording');

    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}


async function runBraveScenario(browser, server) {
    // Brave: the recognizer exists but nothing answers behind it. Detected up front: the local engine is used.
    const page = await openScene(browser, server, {
        agents: [CHAT],
        initScript: () => {
            try { globalThis.localStorage.removeItem('codexr:voice:engine'); globalThis.sessionStorage.removeItem('codexr:voice:browser-failed'); } catch { /* ignore */ }
            Object.defineProperty(globalThis.navigator, 'brave', { value: { isBrave: async () => true }, configurable: true });
            window.CodeXRVoiceSpeechHost = {
                status: () => ({ state: 'ready', model: { label: 'Whisper small (multilingual)', megabytes: 250, source: 'huggingface.co' } }),
                download: async () => ({ state: 'ready' }), partial: () => '', transcribe: async () => ({ ok: true, text: 'hola' }),
            };
        },
    });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).engine, 'local', 'Brave: transcribed on this computer');
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runSilentRecognizerScenario(browser, server) {
    // A browser that pretends to listen: no text, no error. Two real presses like that switch to the local engine.
    const page = await openScene(browser, server, {
        agents: [CHAT],
        initScript: () => {
            try {
                globalThis.localStorage.setItem('codexr:voice:consent', 'granted');
                globalThis.localStorage.setItem('codexr:voice:lang', 'es');
                globalThis.localStorage.removeItem('codexr:voice:engine');
                globalThis.sessionStorage.removeItem('codexr:voice:browser-failed');
            } catch { /* ignore */ }
            class SilentRecognition {
                start() { setTimeout(() => this.onstart?.(), 10); }
                stop() { setTimeout(() => this.onend?.(), 10); }
                abort() { setTimeout(() => this.onend?.(), 0); }
            }
            window.webkitSpeechRecognition = SilentRecognition;
            window.SpeechRecognition = SilentRecognition;
            window.CodeXRVoiceSpeechHost = {
                status: () => ({ state: 'ready', model: { label: 'Whisper small (multilingual)', megabytes: 250, source: 'huggingface.co' } }),
                download: async () => ({ state: 'ready' }), partial: () => '', transcribe: async () => ({ ok: true, text: 'hola' }),
            };
        },
    });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    const engine = async () => (await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).engine;
    assert.equal(await engine(), 'browser');
    for (let press = 1; press <= 2; press++) {
        await page.click('[data-codexr-voice="mic"]');
        await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
        await sleep(2200);
        await page.click('[data-codexr-voice="mic"]');
        await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().listening === false, null, { timeout: 5000 });
        if (press === 1) {
            assert.equal(await engine(), 'browser', 'one silent press proves nothing');
            assert.match(await page.textContent('[data-codexr-voice="toast"]'), /No se ha oído nada/);
        }
    }
    assert.equal(await engine(), 'local', 'two silent presses: transcribed on this computer');
    assert.match(await page.textContent('[data-codexr-voice="toast"]').catch(() => ''), /./);
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runNoVoiceScenario(browser, server) {
    // Firefox on a computer with no Spanish voice: the answer is shown, and the scene says why it is not read.
    const page = await openScene(browser, server, {
        agents: [CHAT],
        initScript: () => {
            try { globalThis.localStorage.setItem('codexr:voice:consent', 'granted'); globalThis.localStorage.setItem('codexr:voice:lang', 'es'); globalThis.localStorage.removeItem('codexr:voice:read-aloud'); } catch { /* ignore */ }
            window.__voicesOverride = [{ name: 'Local English', lang: 'en-US', localService: true, default: true }];
        },
    });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    await speak(page, 'simplifica el parser');
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 5000 });
    await page.evaluate(() => { window.__chat.answer = 'He simplificado el parser y ya pasan las pruebas.'; });
    await page.waitForSelector('[data-codexr-voice="reply"][data-shown="true"]', { timeout: 6000 });
    await page.waitForFunction(() => /ninguna voz en español/.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || ''), null, { timeout: 5000 })
        .catch(async () => { throw new Error(`no notice for the missing voice: ${await page.textContent('[data-codexr-voice="toast"]')}`); });
    assert.equal(await page.evaluate(() => window.__spoken.filter((entry) => entry.text).length), 0, 'never read in the wrong language');
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).speech.reason, 'no-voice');
    await shot(page, '10-no-voice-notice');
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
        await runNoAgentScenario(browser, server);
        await runAgentScenario(browser, server);
        await runTwoChatsScenario(browser, server);
        await runUnsupportedScenario(browser, server);
        await runLocalSpeechScenario(browser, server);
        await runBraveScenario(browser, server);
        await runSilentRecognizerScenario(browser, server);
        await runNoVoiceScenario(browser, server);
    } finally {
        await browser.close();
        await server.close();
    }
    console.log('[voice-harness] voice to agent validation passed.');
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
