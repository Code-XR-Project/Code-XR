/**
 * Voice harness (#1159, #1175; was the voice commands of #619): loads the
 * voice runtime into the mode-cycle harness page in Playwright Chromium and
 * checks, as a person would, that the microphone talks to the AI chat the
 * person has open: no chat, no microphone; with one, what is said is known
 * live while the key is held and reaches the chat as said, and its answer is
 * read aloud without its code. #1227: with the microphone open, "Code XR" does
 * the same with no hands, and the sign around the page says that the AI listens.
 *
 * #1175: every browser takes the same path, the local speech model on this
 * computer, so the harness drives that path: a fake microphone (a tone
 * through real Web Audio) feeds the runtime's own capture, which streams
 * quarter-second pieces to a fake `window.CodeXRVoiceSpeechHost` that answers
 * the text so far and, after the release, the final text, as the server's
 * `voice-stream-text` does. The chat is a fake `window.CodeXRAgentVoiceHost`
 * (the server's agent-voice-status / agent-voice-send answers) and Code-XR's
 * voice a fake `window.CodeXRVoiceOutputHost` that records what it says.
 *
 *   node test/runners/run-voice-harness.cjs              run the scenarios
 *   node test/runners/run-voice-harness.cjs --shots DIR  also write showcase screenshots into DIR
 *   node test/runners/run-voice-harness.cjs --only Brave only the scenarios with that in their name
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
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';

buildAssembledRuntimes();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The microphone and the local speech host, installed before any page script runs. The microphone plays a tone;
 * the host answers each piece with the next of `__speech.partials` and the end with `__speech.final`.
 */
function installFakeSpeech({ supported = true, state = 'ready' } = {}) {
    window.__micCalls = 0;
    if (!supported) {
        // A page that cannot record (no getUserMedia): the typed box still talks to the chat.
        Object.defineProperty(globalThis.navigator, 'mediaDevices', { value: undefined, configurable: true });
        return;
    }
    globalThis.navigator.mediaDevices.getUserMedia = async () => {
        window.__micCalls++;
        const context = new globalThis.AudioContext();
        const oscillator = context.createOscillator();
        const destination = context.createMediaStreamDestination();
        window.__tone = context.createGain();
        oscillator.connect(window.__tone).connect(destination);
        oscillator.start();
        return destination.stream;
    };
    const speech = { state, downloads: 0, pieces: [], partials: [], final: '', finalDelay: 300 };
    window.__speech = speech;
    const model = { label: 'NVIDIA Parakeet TDT 0.6B v3 (Spanish and English)', megabytes: 672, source: 'huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', licence: 'CC-BY-4.0' };
    window.CodeXRVoiceSpeechHost = {
        status: () => ({ state: speech.state, model }),
        download: (onStatus) => new Promise((resolve) => {
            speech.downloads++;
            let received = 0;
            const timer = setInterval(() => {
                received += 168e6;
                onStatus({ state: 'downloading', received, total: 672e6 });
                if (received >= 672e6) { clearInterval(timer); speech.state = 'ready'; resolve({ state: 'ready', model }); }
            }, 150);
        }),
        stream: (piece, answer) => {
            speech.pieces.push({ requestId: piece.requestId, seq: piece.seq, lang: piece.lang, bytes: piece.pcm ? atob(piece.pcm).length : 0, end: piece.end === true });
            if (!piece.end) {
                const text = speech.partials[Math.min(piece.seq, speech.partials.length - 1)];
                if (text) { setTimeout(() => answer({ requestId: piece.requestId, final: false, text }), 20); }
                return;
            }
            const final = speech.final;
            setTimeout(() => answer(final ? { requestId: piece.requestId, final: true, ok: true, text: final } : { requestId: piece.requestId, final: true, ok: false, text: '', reason: 'empty' }), speech.finalDelay);
        },
    };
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
    await page.addInitScript(installFakeSpeech, { supported: options.supported !== false, state: options.speechState || 'ready' });
    await page.addInitScript(installFakeAgent, { agents: options.agents || [] });
    await page.addInitScript(installFakeScreen);
    if (options.initScript) { await page.addInitScript(options.initScript); }
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    if (options.beforeVoice) { await page.evaluate(options.beforeVoice); }
    await page.addScriptTag({ url: '/test/manual/assembled/codexrVoiceRuntime.js' });
    await page.waitForFunction(() => window.CodeXRVoiceRuntime?.getState().mounted === true, null, { timeout: 10000 });
    page.voiceErrors = errors;
    return page;
}

/**
 * Holds V while the fake host answers `partials` piece by piece, releases it, and waits for the final text
 * (`finalText`) to reach the chat. `holdForShot` runs while the key is held and the live text is showing.
 */
async function speak(page, finalText, { partials = [], holdForShot } = {}) {
    const sentBefore = await page.evaluate(() => window.__chat.sent.length);
    await page.evaluate(({ partials, finalText }) => { window.__speech.partials = partials; window.__speech.final = finalText; }, { partials, finalText });
    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    if (partials.length) {
        await page.waitForFunction((text) => window.CodeXRVoiceRuntime.getState().draft.includes(text), partials.at(-1), { timeout: 5000 })
            .catch(async () => { throw new Error(`the words so far do not reach the panel: ${await page.evaluate(() => window.CodeXRVoiceRuntime.getState().draft)}`); });
        if (holdForShot) { await holdForShot(); }
    } else {
        await sleep(700);
    }
    await page.keyboard.up('v');
    await page.waitForFunction((count) => window.__chat.sent.length > count, sentBefore, { timeout: 8000 })
        .catch(async () => { throw new Error(`nothing reached the chat: ${JSON.stringify(await page.evaluate(() => window.CodeXRVoiceRuntime.getState().capture))}`); });
    await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().listening === false, null, { timeout: 5000 });
    return page.evaluate(() => window.CodeXRVoiceRuntime.getState().last);
}

/** The microphone button kept pressed: push-to-talk with the mouse. `page.mouse.up()` lets it go. */
async function holdMicrophone(page) {
    await page.hover('[data-codexr-voice="mic"]');
    await page.mouse.down();
    await sleep(400);
}

/** The conversation shows in its panel (run-agent-call-harness.cjs --chat); here, what a screen reader gets of it. */
const logged = (page, words) => page.waitForFunction((text) => document.querySelector('[data-codexr-voice="log"]').textContent.includes(text), words, { timeout: 6000 });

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

/** The buttons under the shared screen (#1196), without a screen: the harness has none; the real ones are in virtualScreenRuntime.test.cjs and collaboration-e2e/agent-voice.cjs. */
function installFakeScreen() {
    window.CodeXRVirtualScreenRuntime = { setSoundSource(controls) { window.__buttons = controls; }, refreshSound() {} };
}
const onScreen = (page, name, ...values) => page.evaluate(([key, args]) => window.__buttons[key](...args), [name, values]);

async function openScene(browser, server, options) {
    const page = await openPage(browser, server.url('test/manual/xr-mode-cycle-harness.html'), options);
    await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded, null, { timeout: 10000 });
    await hideHarnessChrome(page);
    return page;
}

const cleanSlate = () => {
    try {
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
    assert.equal(await page.evaluate(() => window.__micCalls), 0, 'V does not open the microphone');
    assert.notEqual(await page.getAttribute('[data-codexr-voice="command-box"]', 'data-shown'), 'true', '/ does not open the typed box');
    await shot(page, '01-no-agent');
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runAgentScenario(browser, server) {
    const page = await openScene(browser, server, { initScript: cleanSlate, agents: [CHAT] });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    assert.equal(await onScreen(page, 'chat'), CHAT.label, 'the button names the chat');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cxv-row > *')].map((el) => el.getAttribute('data-codexr-voice')).join()), 'mic', 'the page keeps only the microphone (#1196)');
    assert.deepEqual([await onScreen(page, 'language'), await onScreen(page, 'missing')], ['EN', false]);
    await shot(page, '02-agent-detected');

    // Spoken: the words show while the key is held, then reach the chat exactly as said.
    await speak(page, 'why is the parser so complex?', { partials: ['why is', 'why is the parser'], holdForShot: () => shot(page, '03-listening') });
    assert.deepEqual(await page.evaluate(() => window.__chat.sent[0]), { text: 'why is the parser so complex?', lang: 'en', agentId: CHAT.id });
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).waitingForReply, true);

    // The answer: shown as prose, read aloud without code, table, link or command, in a local voice.
    await page.evaluate((text) => { window.__chat.answer = text; }, ANSWER);
    await logged(page, '40 branches');
    assert.deepEqual(await page.evaluate(() => ['caption', 'toast', 'log'].filter((part) => { const box = document.querySelector(`[data-codexr-voice="${part}"]`).getBoundingClientRect(); return box.width > 2 && box.height > 2; })), [], '#1202: what is said and answered pops up nowhere');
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

    // Escape stops reading.
    await page.keyboard.press('Escape');
    assert.ok(await page.evaluate(() => window.__spoken.some((entry) => entry.cancelled)), JSON.stringify(await page.evaluate(() => [window.__spoken, window.CodeXRVoiceRuntime.getState().speech])));

    // Read aloud off: the next answer is shown, not spoken; the choice is remembered.
    await onScreen(page, 'setMuted', true);
    assert.deepEqual([await onScreen(page, 'muted'), await onScreen(page, 'present')], [true, true], 'alone and muted, the button to hear it again stays (#1196)');
    assert.equal(await page.evaluate(() => globalThis.localStorage.getItem('codexr:voice:read-aloud')), 'off');
    const before = await page.evaluate(() => window.__spoken.filter((entry) => entry.text).length);
    await page.keyboard.press('/');
    await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]', { timeout: 3000 });
    await page.keyboard.type('and the tests?');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chat.sent.length === 2, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__chat.sent[1].text), 'and the tests?');
    await page.evaluate(() => { window.__chat.answer = 'They pass.'; });
    await logged(page, 'They pass.');
    await sleep(200);
    assert.equal(await page.evaluate(() => window.__spoken.filter((entry) => entry.text).length), before, 'read aloud off: nothing spoken');

    // #1168: only the final answer, turned on in the settings with the scene open: the message before it is not read.
    const settings = (voice) => page.evaluate((payload) => window.CodeXRVoiceRuntime.__testing.onHostPreferences(payload), { voice });
    await settings({ readAloud: 'answer' });
    assert.equal(await onScreen(page, 'muted'), false);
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

/** #1445: the setting is about the AI chat; the people of the room go on talking. */
async function runVoiceOffInCompanyScenario(browser, server) {
    const page = await openScene(browser, server, { initScript: cleanSlate, agents: [CHAT], beforeVoice: () => {
        const person = (peerId) => ({ peerId, displayName: peerId, microphone: 'off' });
        const room = { connectionStatus: 'connected', peerId: 'me', participants: [person('me'), person('Ana')] };
        window.__room = room;
        const client = { getState: () => room, onBinary() {}, onMessage: () => () => undefined, sendMessage: () => true, sendBinary: () => true };
        window.CodeXRCollaborationRuntime = { getClient: () => client, STATE_CHANGED_EVENT: 'codexr-room-changed' };
        const settings = document.createElement('script');
        settings.type = 'application/json';
        settings.id = 'codexr-scene-preferences';
        settings.textContent = '{"voice":{"enabled":false}}';
        document.body.appendChild(settings);
    } });
    const settings = (voice) => page.evaluate((payload) => window.CodeXRVoiceRuntime.__testing.onHostPreferences(payload), { voice });
    const microphone = () => page.evaluate(() => window.CodeXRRoomVoice.microphone().state);
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    await page.keyboard.press('m');
    await page.waitForFunction(() => window.CodeXRRoomVoice.microphone().state === 'on', null, { timeout: 5000 });
    await sleep(500);
    assert.deepEqual(await page.evaluate(() => [window.CodeXRVoiceRuntime.getState().available, window.__chat.statusCalls]), [false, 0], 'the chat is neither offered nor asked for');
    await settings({ enabled: true });
    await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().available, null, { timeout: 6000 });
    await settings({ enabled: false });
    assert.equal(await microphone(), 'on', 'the others still hear this person');
    assert.equal(await page.evaluate(() => window.CodeXRVoiceRuntime.getState().available), false);
    // Alone, nobody is left to hear the microphone.
    await page.evaluate(() => { window.__room.participants.pop(); document.dispatchEvent(new Event('codexr-room-changed')); });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'hidden', timeout: 3000 });
    await settings({ enabled: true });
    await settings({ enabled: false });
    assert.notEqual(await microphone(), 'on');
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runTwoChatsScenario(browser, server) {
    const page = await openScene(browser, server, {
        initScript: () => { try { globalThis.localStorage.setItem('codexr:voice:lang', 'es'); } catch { /* ignore */ } },
        agents: [IDE_CHAT, CHAT],
    });
    await page.waitForFunction(() => window.__buttons?.chat(), null, { timeout: 6000 });
    // #1164: two chats and none opened the scene: the button asks to choose, and the microphone says where.
    assert.equal(await onScreen(page, 'chat'), 'Elige un chat (2)');
    await holdMicrophone(page);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__micCalls), 0, 'the microphone stays closed while no chat is chosen');
    assert.match(await page.textContent('[data-codexr-voice="caption"]'), /debajo de la pantalla compartida/);
    await shot(page, '05a-choose-chat');
    await onScreen(page, 'nextChat');
    assert.equal(await onScreen(page, 'chat'), IDE_CHAT.label, 'a click picks the first');
    await onScreen(page, 'nextChat');
    assert.equal(await onScreen(page, 'chat'), CHAT.label, 'a click switches chat');
    await speak(page, '¿por qué es tan complejo el parser?');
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
    // A page that cannot record at all: the typed box still talks to the chat.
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
    // #1175: the model is not on this computer yet: offered before the microphone opens, downloaded with progress,
    // then the press is streamed in quarter-second pieces, the text so far is shown live, and the final text is sent.
    const page = await openScene(browser, server, {
        agents: [CHAT],
        speechState: 'absent',
        initScript: () => { try { globalThis.localStorage.setItem('codexr:voice:lang', 'es'); } catch { /* ignore */ } },
    });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    const voiceState = () => page.evaluate(() => window.CodeXRVoiceRuntime.getState());
    assert.equal('engine' in (await voiceState()), false, 'one engine in every browser: nothing to choose');

    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"][data-kind="speech"]', { timeout: 5000 });
    await page.keyboard.up('v');
    const card = await page.textContent('[data-codexr-voice="consent"]');
    assert.match(card, /Parakeet TDT 0\.6B v3/);
    assert.match(card, /672 MB/);
    assert.match(card, /huggingface\.co\/csukuangfj/);
    assert.match(card, /CC-BY-4\.0/);
    assert.match(card, /igual en todos los navegadores/);
    assert.match(card, /nunca sale de este ordenador/);
    assert.equal(await page.isVisible('[data-codexr-voice="speech-model"]'), false, 'no model chip: there is one model');
    assert.equal(await page.evaluate(() => window.__speech.downloads + window.__micCalls), 0, 'nothing downloaded, microphone untouched before consent');
    await shot(page, '06-speech-model-consent');

    await page.click('[data-codexr-voice="speech-consent-yes"]');
    await page.waitForFunction(() => /Descargando el modelo de voz/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    await shot(page, '07-speech-model-download');
    await page.waitForFunction(() => /modelo de voz está listo/.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || document.body.textContent), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__speech.downloads), 1);

    // Push to talk: the words so far while the key is held, kept after the release, then the chat.
    await page.evaluate(() => { window.__speech.finalDelay = 1500; });
    await page.evaluate(() => { window.__speech.partials = ['muestra', 'muestra el grafo', 'muestra el grafo de dependencias']; window.__speech.final = 'Muestra el grafo de dependencias.'; });
    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    await page.waitForFunction(() => /muestra el grafo de dependencias/.test(window.CodeXRVoiceRuntime.getState().draft), null, { timeout: 5000 })
        .catch(async () => { throw new Error(`the words so far do not reach the panel: ${await page.evaluate(() => window.CodeXRVoiceRuntime.getState().draft)}`); });
    await shot(page, '08-local-live-transcript');
    await page.keyboard.up('v');
    await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().transcribing, null, { timeout: 3000 });
    assert.match((await voiceState()).draft, /muestra el grafo de dependencias/, 'what was heard stays while it finishes');
    await shot(page, '09-local-finishing');
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 15000 });
    assert.deepEqual(await page.evaluate(() => window.__chat.sent[0]), { text: 'Muestra el grafo de dependencias.', lang: 'es', agentId: CHAT.id });
    const last = (await voiceState()).last;
    assert.equal(last.typed, false);

    const pieces = await page.evaluate(() => window.__speech.pieces);
    assert.ok(pieces.length >= 3, `pieces streamed while recording (${pieces.length})`);
    assert.ok(pieces.every((piece) => piece.requestId === pieces[0].requestId && piece.lang === 'es'));
    assert.deepEqual(pieces.map((piece) => piece.seq), pieces.map((_, index) => index), 'in order, none lost');
    assert.deepEqual(pieces.map((piece) => piece.end), pieces.map((_, index) => index === pieces.length - 1), 'the release ends the press');
    assert.ok(pieces.slice(0, -1).every((piece) => piece.bytes > 0 && piece.bytes <= 3 * 32000), 'each piece within three seconds');
    const capture = (await voiceState()).capture;
    assert.equal(capture.result, 'ok');
    assert.ok(capture.live.sent >= 3 && capture.live.heard >= 1, JSON.stringify(capture));
    assert.equal(await page.evaluate(() => window.__micCalls), 1);

    // Nothing said: the host's `empty` is worded, nothing reaches the chat.
    await page.evaluate(() => { window.__speech.partials = []; window.__speech.final = ''; window.__speech.finalDelay = 50; });
    await page.keyboard.down('v');
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    await sleep(700);
    await page.keyboard.up('v');
    await page.waitForFunction(() => /No se ha oído nada|no se ha entendido/i.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || ''), null, { timeout: 5000 })
        .catch(async () => { throw new Error(`no notice for an empty press: ${await page.textContent('[data-codexr-voice="toast"]')}`); });
    assert.equal(await page.evaluate(() => window.__chat.sent.length), 1);
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runBraveScenario(browser, server) {
    // #1175: Brave takes the same path as every other browser: the press is streamed and its text reaches the chat.
    const page = await openScene(browser, server, {
        agents: [CHAT],
        initScript: () => {
            try { globalThis.localStorage.setItem('codexr:voice:lang', 'es'); } catch { /* ignore */ }
            Object.defineProperty(globalThis.navigator, 'brave', { value: { isBrave: async () => true }, configurable: true });
        },
    });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    await speak(page, 'Hola desde Brave.', { partials: ['hola', 'hola desde brave'] });
    assert.equal(await page.evaluate(() => window.__chat.sent[0].text), 'Hola desde Brave.');
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).capture.brave, true);
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runSpokenPromptScenario(browser, server) {
    // #1227: the microphone open and "Code XR": the prompt with no hands. The tone comes and goes as a person speaks.
    const page = await openScene(browser, server, { initScript: cleanSlate, agents: [CHAT] });
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="muted"]', { state: 'visible', timeout: 6000 });
    const light = () => page.evaluate(() => Number(document.querySelector('[data-codexr-voice="prompt-sign"]').style.opacity || 0));
    const say = async (partials, final, ms = 1500) => {
        await page.evaluate((words) => { Object.assign(window.__speech, words, { finalDelay: 100 }); window.__tone.gain.value = 0.3; }, { partials, final });
        await sleep(ms);
        await page.evaluate(() => { window.__tone.gain.value = 0; });
    };
    await page.click('[data-codexr-voice="mic"]');
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="open"]', { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.CodeXRRoomVoice.microphone().state), 'on');
    await page.evaluate(() => { window.__tone.gain.value = 0; });
    await sleep(1500);
    await shot(page, '14-microphone-open');
    await say(['the tests are slow'], 'The tests are slow.');
    await sleep(3000);
    assert.equal(await page.evaluate(() => window.__chat.sent.length), 0, 'talking is not a prompt');
    assert.equal(await light(), 0);

    await page.evaluate(() => { window.__tone.gain.value = 0.3; Object.assign(window.__speech, { partials: ['code', 'Code XR', 'Code XR, show me'], final: 'Code XR, show me the slow tests.', finalDelay: 100 }); });
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    await sleep(700);
    assert.ok(await light() > 0.6, `the sign is lit (${await light()})`);
    assert.equal(await page.evaluate(() => window.CodeXRRoomVoice.microphone().state), 'prompt');
    await page.waitForFunction(() => window.CodeXRVoiceRuntime.getState().draft === 'show me', null, { timeout: 5000 });
    await shot(page, '15-prompt-sign');
    await page.evaluate(() => { window.__tone.gain.value = 0; });
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 6000 });
    assert.equal(await page.evaluate(() => window.__chat.sent[0].text), 'show me the slow tests.');
    await sleep(500);
    assert.equal(await light(), 0, 'and out when it is sent');
    assert.equal(await page.getAttribute('[data-codexr-voice="mic"]', 'data-state'), 'open', 'the room still hears them');

    // Esc drops it; M mutes, and lets the computer's microphone go.
    await page.evaluate(() => { window.__tone.gain.value = 0.3; });
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    await page.evaluate(() => { Object.assign(window.__speech, { partials: [], final: 'and the rest of it' }); });
    await page.keyboard.press('Escape');
    await sleep(500);
    await page.evaluate(() => { window.__tone.gain.value = 0; });
    await sleep(3000);
    assert.equal(await page.evaluate(() => window.__chat.sent.length), 1);
    await page.keyboard.press('m');
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="muted"]', { timeout: 3000 });
    assert.equal(await page.evaluate(() => window.CodeXRRoomVoice.microphone().muted), true);
    assert.deepEqual(page.voiceErrors, [], 'no page errors');
    await page.close();
}

async function runVoiceOfferScenario(browser, server) {
    // #1164: Code-XR's voice is not on this computer: offered before the microphone opens; declined, the answer is shown and the scene says why.
    const page = await openScene(browser, server, {
        agents: [CHAT],
        initScript: () => {
            try { globalThis.localStorage.setItem('codexr:voice:lang', 'es'); globalThis.localStorage.removeItem('codexr:voice:read-aloud'); globalThis.sessionStorage.removeItem('codexr:voice:tts-declined'); } catch { /* ignore */ }
            window.__voice.state = 'absent';
        },
    });
    await page.waitForSelector('[data-codexr-voice="mic"]', { state: 'visible', timeout: 6000 });
    await holdMicrophone(page);
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"][data-kind="tts"]', { timeout: 5000 });
    await page.mouse.up();
    const card = await page.textContent('[data-codexr-voice="consent"]');
    assert.match(card, /264 MB/);
    assert.match(card, /huggingface\.co\/onnx-community\/Supertonic-TTS-2-ONNX/);
    assert.match(card, /OpenRAIL-M/);
    assert.equal(await page.evaluate(() => window.__micCalls), 0, 'the microphone waits for the answer to the card');
    await shot(page, '10-voice-offer');
    await page.evaluate(() => { window.__speech.final = 'simplifica el parser'; });
    await page.click('[data-codexr-voice="tts-consent-no"]');
    await sleep(500);
    assert.deepEqual(await page.evaluate(() => [window.__voice.downloads, window.__micCalls, window.CodeXRVoiceRuntime.getState().listening]), [0, 0, false], 'nobody holds the button any more: it does not start by itself');
    await holdMicrophone(page);
    await page.waitForSelector('[data-codexr-voice="mic"][data-state="listening"]', { timeout: 5000 });
    await sleep(700);
    await page.mouse.up();
    await page.waitForFunction(() => window.__chat.sent.length === 1, null, { timeout: 5000 });
    await page.evaluate(() => { window.__chat.answer = 'He simplificado el parser y ya pasan las pruebas.'; });
    await logged(page, 'He simplificado el parser');
    await page.waitForFunction(() => /voz de Code-XR no está descargada/.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || ''), null, { timeout: 5000 })
        .catch(async () => { throw new Error(`no notice for the missing voice: ${await page.textContent('[data-codexr-voice="toast"]')}`); });
    assert.equal((await page.evaluate(() => window.CodeXRVoiceRuntime.getState())).speech.reason, 'no-voice');
    await shot(page, '11-no-voice-notice');

    // The sound button offers it again: accepted, downloaded with progress, and the next answer is read.
    assert.equal(await onScreen(page, 'missing'), true);
    await onScreen(page, 'offer');
    await page.waitForSelector('[data-codexr-voice="consent"][data-shown="true"][data-kind="tts"]', { timeout: 5000 });
    await page.click('[data-codexr-voice="tts-consent-yes"]');
    await page.waitForFunction(() => /Descargando la voz de Code-XR/.test(document.querySelector('[data-codexr-voice="caption"]')?.textContent || ''), null, { timeout: 3000 });
    await shot(page, '12-voice-download');
    await page.waitForFunction(() => /voz de Code-XR está lista/.test(document.querySelector('[data-codexr-voice="toast"]')?.textContent || ''), null, { timeout: 5000 });
    assert.equal(await onScreen(page, 'missing'), false, 'nothing left to offer');
    await page.keyboard.press('/');
    await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]', { timeout: 3000 });
    await page.keyboard.type('y las pruebas?');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chat.sent.length === 2, null, { timeout: 5000 });
    // #1164: what the chat says while it works is read too, then its answer.
    await page.evaluate(() => { window.__chat.progress = ['Primero leo las pruebas.', 'Ahora las paso.']; window.__chat.answer = 'Pasan todas.'; });
    // #1175 follow-up: one at a time, in order; none is lost and Next skips to the following one.
    await page.waitForFunction(() => window.__spoken.filter((entry) => entry.text).length >= 1, null, { timeout: 6000 });
    const queue = () => page.evaluate(() => { const s = window.CodeXRVoiceRuntime.getState(); return [s.reading, s.pendingReplies]; });
    assert.deepEqual(await queue(), ['Primero leo las pruebas.', 2]);
    assert.deepEqual(await page.evaluate(() => window.__spoken.filter((entry) => entry.text).map((entry) => entry.text)), ['Primero leo las pruebas.'], 'the next waits until this one has been heard');
    await shot(page, '13-reading-queue');
    // As a click on Next in the panel, which takes the focus out of the typed box.
    await page.evaluate(() => { document.activeElement.blur(); window.CodeXRVoiceRuntime.skipReading(); });
    await page.waitForFunction(() => window.__spoken.filter((entry) => entry.text).length >= 2, null, { timeout: 3000 });
    assert.deepEqual(await queue(), ['Ahora las paso.', 1]);
    await page.keyboard.press('n');
    await page.waitForFunction(() => window.__spoken.filter((entry) => entry.text).length >= 3, null, { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.__spoken.filter((entry) => entry.text).map((entry) => entry.text)), ['Primero leo las pruebas.', 'Ahora las paso.', 'Pasan todas.']);
    assert.deepEqual(await queue(), ['Pasan todas.', 0]);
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
        for (const scenario of [runNoAgentScenario, runAgentScenario, runVoiceOffInCompanyScenario, runTwoChatsScenario, runUnsupportedScenario, runLocalSpeechScenario, runBraveScenario, runSpokenPromptScenario, runVoiceOfferScenario]) {
            if (!only || scenario.name.includes(only)) { await scenario(browser, server); }
        }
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
