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
                const now = Date.now();
                result.replies = [...(chat.progress || []).map((text, index) => ({ text, at: now - 10 + index, final: false })), { text: chat.answer, at: now, final: true }];
                result.reply = { text: chat.answer, at: now };
                chat.answer = null;
                chat.progress = null;
            }
            return result;
        },
        send: (request) => {
            chat.sent.push({ text: request.text, lang: request.lang, agentId: request.agentId });
            const agent = chat.agents.find((entry) => entry.id === request.agentId);
            return agent ? { requestId: request.requestId, ok: true, agent, utteranceId: 'u' + chat.sent.length, at: Date.now() } : { requestId: request.requestId, ok: false, reason: 'no-agent' };
        },
    };
    // #1164: Code-XR's own voice, as the server answers `voice-tts`: what is asked to be said is recorded.
    const spoken = [];
    window.__spoken = spoken;
    window.__voice = { state: 'ready', downloads: 0 };
    // Ten seconds of silence per sentence, so a sentence is still playing when the person talks again.
    const pcm = btoa('\0'.repeat(22050 * 20));
    window.CodeXRVoiceOutputHost = {
        status: () => ({ state: window.__voice.state, model: { label: 'Supertonic 2', megabytes: 264, source: 'huggingface.co/onnx-community/Supertonic-TTS-2-ONNX', licence: 'OpenRAIL-M' } }),
        download: (onStatus) => new Promise((resolve) => {
            window.__voice.downloads++;
            let received = 0;
            const timer = setInterval(() => {
                received += 66e6;
                onStatus({ state: 'downloading', received, total: 264e6 });
                if (received >= 264e6) { clearInterval(timer); window.__voice.state = 'ready'; resolve({ state: 'ready' }); }
            }, 120);
        }),
        speak: (request) => {
            if (window.__voice.state !== 'ready') { return { ok: false, reason: 'model-missing' }; }
            spoken.push({ text: request.text, lang: request.lang });
            return { ok: true, sampleRate: 22050, pcm: [pcm] };
        },
    };
    // Real Web Audio (headless, nothing is heard); a stop of what the voice plays is recorded.
    const stop = window.AudioBufferSourceNode.prototype.stop;
    window.AudioBufferSourceNode.prototype.stop = function (...args) { spoken.push({ cancelled: true }); return stop.apply(this, args); };
    // A browser voice must never be used (#1164): calling one fails the page.
    Object.defineProperty(window, 'speechSynthesis', { value: { speak: () => { throw new Error('a browser voice was used'); }, getVoices: () => [], cancel: () => undefined }, configurable: true });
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
    await sleep(300);
    const parts = await page.evaluate(() => window.__spoken.filter((entry) => entry.text));
    // Read sentence by sentence, with Code-XR's own voice, in the answer's language.
    const said = [{ text: parts.map((entry) => entry.text).join(' '), lang: parts[0].lang }];
    assert.ok(parts.every((entry) => entry.lang === 'en' && entry.text.length <= 200));
    assert.match(said[0].text, /The parser is complex because parseExpression has 40 branches/);
    // Code blocks, tables and links go; a short inline name stays, as a word of the sentence.
    assert.doesNotMatch(said[0].text, /function|parser\.ts|CCN|https?:|example\.com|```|`|\*\*/, `only the prose is read: ${said[0].text}`);
    assert.equal(said[0].lang, 'en');
    await shot(page, '04-answer');

    // Escape stops reading and hides the answer.
    await page.keyboard.press('Escape');
    assert.equal(await page.getAttribute('[data-codexr-voice="reply"]', 'data-shown'), 'false');
    assert.ok(await page.evaluate(() => window.__spoken.some((entry) => entry.cancelled)), JSON.stringify(await page.evaluate(() => [window.__spoken, window.CodeXRVoiceRuntime.getState().speech])));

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

    // #1168: only the final answer, turned on in the settings with the scene open: the message before it is not read.
    const settings = (voice) => page.evaluate((payload) => window.CodeXRVoiceRuntime.__testing.onHostPreferences(payload), { voice });
    await settings({ readAloud: 'answer' });
    assert.equal(await page.getAttribute('[data-codexr-voice="read-aloud"]', 'aria-pressed'), 'true');
    await page.evaluate(() => { window.CodeXRVoiceRuntime.__testing.onProgress({ text: 'I will read the tests.' }); window.CodeXRVoiceRuntime.__testing.onReply({ text: 'Every test passes.' }); });
    await page.waitForFunction(() => window.__spoken.some((entry) => /Every test passes/.test(entry.text || '')), null, { timeout: 6000 });
    assert.equal(await page.evaluate(() => window.__spoken.some((entry) => /I will read the tests/.test(entry.text || ''))), false);
    // Voice off and on again: the microphone goes and comes back, without a reload.
    await settings({ readAloud: 'answer', enabled: false });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'hidden', timeout: 3000 });
    await settings({ readAloud: 'answer', enabled: true });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });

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
    // #1164: two chats and none opened the scene: only the chip, asking to choose; no microphone until then.
    assert.equal(await page.textContent('[data-codexr-voice="agent"]'), 'Elige un chat (2)');
    assert.equal(await page.isVisible('[data-codexr-voice="mic"]'), false, 'no microphone while no chat is chosen');
    await shot(page, '05a-choose-chat');
    await page.click('[data-codexr-voice="agent"]');
    assert.equal(await page.textContent('[data-codexr-voice="agent"]'), IDE_CHAT.label, 'a click picks the first');
    await page.click('[data-codexr-voice="agent"]');
    assert.equal(await page.textContent('[data-codexr-voice="agent"]'), CHAT.label, 'a click switches chat');
    await speak(page, '¿por qué es tan complejo el parser?');
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__chat.sent[0]), { text: '¿por qué es tan complejo el parser?', lang: 'es', agentId: CHAT.id });
    await page.evaluate(() => { window.__chat.answer = 'Porque tiene 40 ramas.'; });
    await page.waitForFunction(() => window.__spoken.some((entry) => entry.text), null, { timeout: 6000 });
    const said = await page.evaluate(() => window.__spoken.find((entry) => entry.text));
    assert.equal(said.lang, 'es', 'Spanish answer, read in Spanish');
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
            // #1164: two models, each with its own state; the requests name the one they are for.
            window.__speech = { states: { accurate: 'absent', fast: 'absent' }, downloads: [], requests: [] };
            const choices = () => ({
                accurate: { state: window.__speech.states.accurate, label: 'Whisper large-v3-turbo (multilingual, accurate)', megabytes: 760 },
                fast: { state: window.__speech.states.fast, label: 'Whisper small (multilingual)', megabytes: 250 },
            });
            window.CodeXRVoiceSpeechHost = {
                status: (model) => ({ state: window.__speech.states[model], key: model, choices: choices() }),
                download: (onStatus, model) => new Promise((resolve) => {
                    window.__speech.downloads.push(model);
                    let received = 0;
                    const timer = setInterval(() => {
                        received += 20e6;
                        onStatus({ state: 'downloading', received, total: 80e6 });
                        if (received >= 80e6) { clearInterval(timer); window.__speech.states[model] = 'ready'; resolve({ state: 'ready', key: model }); }
                    }, 150);
                }),
                // #697: the live transcript of the audio so far, piece by piece.
                partial: (piece) => {
                    window.__speech.pieces = (window.__speech.pieces || 0) + 1;
                    return piece.seq === 0 ? 'muestra el grafo' : 'muestra el grafo de dependencias';
                },
                transcribe: (request) => new Promise((resolve) => {
                    window.__speech.requests.push(request);
                    setTimeout(() => resolve({ ok: true, text: 'muestra el grafo de dependencias' }), 1800);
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
    // #1164: both models, the accurate one first and preselected.
    assert.match(card, /Preciso · ~760 MB/);
    assert.match(card, /Rápido · ~250 MB/);
    assert.match(card, /huggingface\.co/);
    assert.match(card, /nunca sale de este ordenador/);
    assert.equal(await page.getAttribute('[data-codexr-voice="speech-model-accurate"]', 'class'), 'cxv-btn cxv-primary');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-codexr-voice')), 'speech-model-accurate');
    assert.equal(await page.evaluate(() => window.__speech.downloads.length + window.__micCalls), 0, 'nothing downloaded, microphone untouched before consent');
    await shot(page, '06-speech-model-consent');

    // The fast one is chosen here (it gives the live transcript): the download, with progress, then ready.
    await page.click('[data-codexr-voice="speech-model-fast"]');
    await page.waitForFunction(() => /Descargando el modelo de voz/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    await shot(page, '07-speech-model-download');
    await page.waitForFunction(() => /modelo de voz está listo/.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || document.body.textContent), null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__speech.downloads), ['fast']);
    assert.equal(await page.textContent('[data-codexr-voice="speech-model"]'), 'Rápido');
    assert.equal(await page.evaluate(() => globalThis.localStorage.getItem('codexr:voice:speech-model')), 'fast');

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
    // #1164: the seconds so far, so a slow host never looks stuck.
    await page.waitForFunction(() => /Transcribiendo.*1 s/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    await shot(page, '09-local-transcribing');
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 15000 });
    assert.deepEqual(await page.evaluate(() => window.__chat.sent[0]), { text: 'muestra el grafo de dependencias', lang: 'es', agentId: CHAT.id });
    const last = (await voiceState()).last;
    assert.equal(last.text, 'muestra el grafo de dependencias');
    assert.equal(last.typed, false);
    const request = await page.evaluate(() => window.__speech.requests[0]);
    assert.deepEqual(Object.keys(request).sort(), ['chunks', 'lang', 'model', 'requestId']);
    assert.equal(request.model, 'fast');
    assert.equal(request.lang, 'es');
    const bytes = await page.evaluate((chunks) => chunks.reduce((sum, chunk) => sum + atob(chunk).length, 0), request.chunks);
    // About 1.2 s, longer when screenshots are taken while the key is held.
    assert.ok(bytes > 0.8 * 32000 && bytes < 5 * 32000, `about 1.2 s of 16 kHz 16-bit audio, got ${bytes} bytes`);
    assert.equal(await page.evaluate(() => window.__micCalls), 1);
    assert.ok(await page.evaluate(() => window.__speech.pieces >= 2), 'pieces were streamed while recording');

    // #1164: the model chip switches. The accurate one is not there: the card offers it, preselected; then it transcribes.
    await page.click('[data-codexr-voice="speech-model"]');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"][data-kind="speech"]', { timeout: 5000 });
    assert.match(await page.textContent('[data-codexr-voice="consent"]'), /Rápido · descargado/);
    assert.equal(await page.getAttribute('[data-codexr-voice="speech-model-accurate"]', 'class'), 'cxv-btn cxv-primary');
    await shot(page, '09b-speech-model-switch');
    await page.click('[data-codexr-voice="speech-model-accurate"]');
    await page.waitForFunction(() => window.__speech.states.accurate === 'ready' && document.querySelector('[data-codexr-voice="speech-model"]')?.textContent === 'Preciso', null, { timeout: 5000 });
    const piecesBefore = await page.evaluate(() => window.__speech.pieces);
    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    await sleep(1800);
    await page.keyboard.up('v');
    await page.waitForFunction(() => window.__chat.sent.length === 2, null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.__speech.requests[1].model), 'accurate');
    assert.equal(await page.evaluate(() => window.__speech.pieces), piecesBefore, 'no live transcript with the accurate model');
    // Back to the fast one: it is there, so the chip switches at once, with no card.
    await page.click('[data-codexr-voice="speech-model"]');
    await page.waitForFunction(() => document.querySelector('[data-codexr-voice="speech-model"]')?.textContent === 'Rápido', null, { timeout: 3000 });
    assert.equal(await page.getAttribute('[data-codexr-voice="consent"]', 'data-shown'), 'false');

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

async function runVoiceOfferScenario(browser, server) {
    // #1164: Code-XR's voice is not on this computer: offered before the microphone opens; declined, the answer is shown and the scene says why.
    const page = await openScene(browser, server, {
        agents: [CHAT],
        initScript: () => {
            try { globalThis.localStorage.setItem('codexr:voice:consent', 'granted'); globalThis.localStorage.setItem('codexr:voice:lang', 'es'); globalThis.localStorage.removeItem('codexr:voice:read-aloud'); globalThis.sessionStorage.removeItem('codexr:voice:tts-declined'); } catch { /* ignore */ }
            window.__voice.state = 'absent';
        },
    });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    await page.click('[data-codexr-voice="mic"]');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"][data-kind="tts"]', { timeout: 5000 });
    const card = await page.textContent('[data-codexr-voice="consent"]');
    assert.match(card, /264 MB/);
    assert.match(card, /huggingface\.co\/onnx-community\/Supertonic-TTS-2-ONNX/);
    assert.match(card, /OpenRAIL-M/);
    assert.equal(await page.evaluate(() => window.__voiceFake.instances.length), 0, 'the microphone waits for the answer to the card');
    await shot(page, '10-voice-offer');
    await page.click('[data-codexr-voice="tts-consent-no"]');
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__voice.downloads), 0);
    await page.evaluate(() => { window.__voiceFake.current.emit(['simplifica el parser'], true); window.__voiceFake.current.stop(); });
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 5000 });
    await page.evaluate(() => { window.__chat.answer = 'He simplificado el parser y ya pasan las pruebas.'; });
    await page.waitForSelector('[data-codexr-voice="reply"][data-shown="true"]', { timeout: 6000 });
    await page.waitForFunction(() => /voz de Code-XR no está descargada/.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || ''), null, { timeout: 5000 })
        .catch(async () => { throw new Error(`no notice for the missing voice: ${await page.textContent('[data-codexr-voice="toast"]')}`); });
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).speech.reason, 'no-voice');
    await shot(page, '11-no-voice-notice');

    // The speaker chip offers it again: accepted, downloaded with progress, and the next answer is read.
    await page.click('[data-codexr-voice="read-aloud"]');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"][data-kind="tts"]', { timeout: 5000 });
    await page.click('[data-codexr-voice="tts-consent-yes"]');
    await page.waitForFunction(() => /Descargando la voz de Code-XR/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    await shot(page, '12-voice-download');
    await page.waitForFunction(() => /voz de Code-XR está lista/.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || ''), null, { timeout: 5000 });
    assert.equal(await page.getAttribute('[data-codexr-voice="read-aloud"]', 'aria-pressed'), 'true', 'still on');
    await page.keyboard.press('/');
    await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]', { timeout: 3000 });
    await page.keyboard.type('y las pruebas?');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chat.sent.length === 2, null, { timeout: 5000 });
    // #1164: what the chat says while it works is read too, then its answer.
    await page.evaluate(() => { window.__chat.progress = ['Primero leo las pruebas.']; window.__chat.answer = 'Pasan todas.'; });
    await page.waitForFunction(() => window.__spoken.filter((entry) => entry.text).length >= 2, null, { timeout: 6000 });
    assert.deepEqual(await page.evaluate(() => window.__spoken.filter((entry) => entry.text).map((entry) => entry.text)), ['Primero leo las pruebas.', 'Pasan todas.']);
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
        await runVoiceOfferScenario(browser, server);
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
