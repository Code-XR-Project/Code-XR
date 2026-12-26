/**
 * The scene's voice runtime (templates/components/codexr/voice), #1159: it
 * talks to the AI chat the person has open (agentLink.js), shows and reads
 * aloud the chat's answer (agentSpeech.js) and keeps the Web Speech listener
 * (#619). Loaded without a document, so nothing mounts. The browser path is
 * test/runners/run-voice-harness.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const source = readAssembledRuntime('voice', 'codexrVoiceRuntime.js');

function loadRuntime(globals = {}) {
    const sandbox = Object.assign({
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 0,
        clearTimeout: () => {},
    }, globals);
    sandbox.window = sandbox;
    vm.runInNewContext(source, sandbox, { filename: 'codexrVoiceRuntime.js' });
    return sandbox.CodeXRVoiceRuntime;
}

const runtime = loadRuntime();
const plain = (value) => JSON.parse(JSON.stringify(value));

/** Timers that run only when the test says so. */
function manualTimers() {
    const pending = [];
    return {
        pending,
        setTimeout: (fn, ms) => { pending.push({ fn, ms }); return pending.length; },
        clearTimeout: (id) => { if (pending[id - 1]) { pending[id - 1].fn = null; } },
        runAll() { const due = pending.splice(0); due.forEach((entry) => entry.fn?.()); },
    };
}

/** A server as the room shows it to the scene (core/server/analysis/agentVoiceBridge.ts). */
function fakeHost(agents) {
    const host = { agents, sent: [], statusAsked: [], reply: null };
    host.status = (request) => { host.statusAsked.push(request); return { requestId: request.requestId, ok: true, agents: host.agents, ...(host.owner ? { owner: host.owner } : {}), ...(host.reply && request.agentId ? { reply: host.reply } : {}) }; };
    host.send = (request) => {
        host.sent.push(request);
        const agent = host.agents.find((entry) => entry.id === request.agentId);
        return agent ? { requestId: request.requestId, ok: true, agent, utteranceId: 'u1', at: 1000 } : { requestId: request.requestId, ok: false, reason: 'no-agent' };
    };
    return host;
}

test('#1159 without a server nothing is offered, and a sentence is not sent', async () => {
    const timers = manualTimers();
    const events = [];
    const link = runtime.__testing.createAgentLink({ setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout }, { onAgents: (list) => events.push(list.length) });
    assert.deepEqual(plain(await link.refresh()), []);
    assert.equal(link.current(), null);
    assert.deepEqual(plain(await link.send('hola', 'es')), { ok: false, reason: 'no-connection' });
});

test('#1159 the link lists the open chats, sends to the chosen one and hands back its answer', async () => {
    const timers = manualTimers();
    const host = fakeHost([
        { id: 'session-a', kind: 'claude-code', label: 'Claude Code · demo' },
        { id: 'chat-b', kind: 'ide-chat', label: 'Code-XR IDE · Fix the parser' },
    ]);
    const changes = [];
    const replies = [];
    const scope = { CodeXRAgentVoiceHost: host, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout };
    const link = runtime.__testing.createAgentLink(scope, { onAgents: (list, current) => changes.push([list.length, current && current.id]), onReply: (reply) => replies.push(reply) });
    await link.refresh();
    assert.deepEqual(changes, [[2, null]], '#1164: two chats and none opened the scene: no guess, the person picks');
    assert.equal(link.next().id, 'session-a', 'the chip picks the first');
    assert.equal(link.next().id, 'chat-b', 'the chip walks the open chats');
    const sent = await link.send('¿Por qué es tan complejo el parser?', 'es');
    assert.equal(sent.ok, true);
    assert.equal(sent.agent.id, 'chat-b');
    assert.deepEqual(plain(host.sent.map(({ text, lang, agentId }) => ({ text, lang, agentId }))), [{ text: '¿Por qué es tan complejo el parser?', lang: 'es', agentId: 'chat-b' }]);
    assert.equal(link.waiting(), true);
    // No answer yet: the poll asks for this chat's answer after the sentence.
    await link.refresh();
    assert.equal(host.statusAsked.at(-1).agentId, 'chat-b');
    assert.equal(host.statusAsked.at(-1).since, 999);
    assert.equal(replies.length, 0);
    host.reply = { text: 'Porque **parseExpression** tiene 40 ramas.', at: 2000 };
    await link.refresh();
    assert.equal(replies.length, 1);
    assert.equal(replies[0].text, 'Porque **parseExpression** tiene 40 ramas.');
    assert.equal(replies[0].agent.id, 'chat-b');
    assert.equal(link.waiting(), false, 'one answer per sentence');
    // #1178: the chat goes on by itself after its answer (sub-agents finishing): followed, each message once.
    assert.equal(link.following(), true);
    await link.refresh();
    assert.equal(replies.length, 1, 'the same answer is not handed back again');
    assert.equal(host.statusAsked.at(-1).since, 2000);
    host.reply = { text: 'Los cuatro subagentes han terminado.', at: 3000 };
    await link.refresh();
    assert.deepEqual(replies.map((reply) => reply.text), ['Porque **parseExpression** tiene 40 ramas.', 'Los cuatro subagentes han terminado.']);
    // #1164: the list reorders or another chat appears: the chosen one stays.
    host.agents = [{ id: 'chat-z', kind: 'claude-code', label: 'Claude Code · Desarrollo' }, ...host.agents.slice().reverse()];
    await link.refresh();
    assert.equal(link.current().id, 'chat-b');
    // The chosen chat is away: no other chat takes the words on its own.
    host.agents = host.agents.filter((agent) => agent.id !== 'chat-b');
    await link.refresh();
    assert.equal(link.current(), null);
    host.agents.push({ id: 'chat-b', kind: 'ide-chat', label: 'Code-XR IDE · Fix the parser' });
    await link.refresh();
    assert.equal(link.current().id, 'chat-b', 'back after a late heartbeat');
    // The chat closes: nothing is offered, and a sentence finds no chat.
    host.agents = [];
    await link.refresh();
    assert.equal(link.current(), null);
    assert.deepEqual(plain(changes.at(-1)), [0, null]);
    assert.deepEqual(plain(await link.send('hola', 'es')), { ok: false, reason: 'no-agent' });
});

test('#1164 the chat that opened the scene is the one it talks to, and stands in while the chosen one is away', async () => {
    const timers = manualTimers();
    const host = fakeHost([
        { id: 'newer', kind: 'claude-code', label: 'Claude Code · Desarrollo' },
        { id: 'opener', kind: 'claude-code', label: 'Claude Code · demo' },
    ]);
    host.owner = 'opener';
    const link = runtime.__testing.createAgentLink({ CodeXRAgentVoiceHost: host, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout }, {});
    await link.refresh();
    assert.equal(link.current().id, 'opener');
    assert.equal(link.next().id, 'newer', 'the person can still switch');
    host.agents = host.agents.filter((agent) => agent.id !== 'newer');
    await link.refresh();
    assert.equal(link.current().id, 'opener', 'the opener stands in');
    host.agents.push({ id: 'third', kind: 'claude-code', label: 'x' });
    host.owner = 'third';
    await link.refresh();
    assert.equal(link.current().id, 'third', '/code-xr typed in another chat moves the scene to it');
});

test('#1159 no chat open: the runtime is not available and sends nothing', async () => {
    const loaded = loadRuntime();
    const state = loaded.getState();
    assert.equal(state.available, false);
    assert.equal(state.agent, null);
    const result = await loaded.send('show me the parser');
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'no-agent');
});

test('#1159 only the prose of an answer is shown and read: no code, diffs, tables, commands or links', () => {
    const { speakableText } = runtime.__testing;
    const answer = [
        'Sí, el **parser** es complejo porque `parseExpression` tiene 40 ramas.',
        '',
        '```diff',
        '- if (a) {',
        '+ if (a && b) {',
        '```',
        '',
        'He cambiado [el fichero](https://example.com/x) en `src/parser.ts`.',
        '',
        '| Fichero | CCN |',
        '|---|---|',
        '| parser.ts | 40 |',
        '',
        '$ npm test',
        '',
        '## Siguiente paso',
        '- Primero: mide.',
        '- Segundo: prueba',
    ].join('\n');
    const prose = plain(speakableText(answer));
    assert.equal(prose.text, 'Sí, el parser es complejo porque parseExpression tiene 40 ramas. He cambiado el fichero en src/parser.ts. Siguiente paso. Primero: mide. Segundo: prueba');
    assert.equal(prose.cut, true, 'something was left in the chat');
    assert.deepEqual(plain(speakableText('Done: all 12 tests pass.')), { text: 'Done: all 12 tests pass.', cut: false });
    assert.deepEqual(plain(speakableText('```js\nrun()\n```')), { text: '', cut: true }, 'an answer that is only code says nothing');
    assert.equal(speakableText('Look at `' + 'x'.repeat(60) + '` there.').text, 'Look at there.', 'long inline code is code');
    // #1400: a point of a point is not code.
    assert.deepEqual(plain(speakableText('1. Open the settings\n    - turn off the cache\n\n    and wait\n\t* a tab\n2. Restart')), { text: 'Open the settings. turn off the cache. and wait. a tab. Restart', cut: false });
    assert.deepEqual(plain(speakableText('- Run this:\n\n        rm cache\n\nThen this.\n\n    npm test')), { text: 'Run this: Then this.', cut: true });
    const long = speakableText('One sentence here. '.repeat(200), 100);
    assert.ok(long.text.length <= 100 && long.text.endsWith('.'), long.text);
    assert.equal(long.cut, true);
});

/** Code-XR's voice as the server gives it (core/voice/voiceOutputProtocol.ts), and Web Audio that records what plays. */
function fakeVoice({ state = 'ready', fail = null } = {}) {
    const said = [];
    const played = [];
    const stopped = [];
    const voice = { state, downloads: 0 };
    class FakeContext {
        constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
        resume() { return Promise.resolve(); }
        createBuffer(channels, length, rate) { const data = new Float32Array(length); return { duration: length / rate, getChannelData: () => data }; }
        createBufferSource() { const source = { connect() {}, start: (at) => played.push({ at, seconds: source.buffer.duration }), stop: () => stopped.push(source) }; return source; }
    }
    // Two samples of 16-bit PCM, base64.
    const pcm = Buffer.from([0, 0, 255, 127]).toString('base64');
    const scope = {
        CodeXRVoiceOutputHost: {
            status: () => ({ state: voice.state, model: { label: 'Supertonic 2', megabytes: 264, source: 'huggingface.co/onnx-community/Supertonic-TTS-2-ONNX', licence: 'OpenRAIL-M' } }),
            download: async (onStatus) => { voice.downloads += 1; onStatus({ state: 'downloading', received: 1, total: 2 }); voice.state = 'ready'; return { state: 'ready' }; },
            speak: async (request) => { said.push(request); if (voice.state !== 'ready') { return { ok: false, reason: 'model-missing' }; } return fail ? { ok: false, reason: fail } : { ok: true, sampleRate: 22050, pcm: [pcm, pcm] }; },
        },
        AudioContext: FakeContext,
        atob: (text) => Buffer.from(text, 'base64').toString('binary'),
        speechSynthesis: { speak: () => { throw new Error('a browser voice was used'); }, getVoices: () => [] },
        setTimeout: () => 0,
        clearTimeout: () => {},
        localStorage: (() => { const store = {}; return { getItem: (key) => (key in store ? store[key] : null), setItem: (key, value) => { store[key] = String(value); } }; })(),
    };
    return { scope, said, played, stopped, voice };
}

test('#1164 answers are read with Code-XR\'s own voice, never a voice of the browser, and the viewer can turn it off', async () => {
    const fake = fakeVoice();
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope);
    assert.equal(speaker.enabled(), true, 'on by default: the person spoke');
    assert.deepEqual(plain(await speaker.speak('Porque tiene 40 ramas.', 'en')), { spoken: true, lang: 'es' });
    assert.deepEqual(plain(fake.said).map(({ text, lang }) => ({ text, lang })), [{ text: 'Porque tiene 40 ramas.', lang: 'es' }], 'the language the answer is written in');
    assert.equal(fake.played.length, 1, 'played with Web Audio');
    speaker.setEnabled(false);
    assert.equal((await speaker.speak('Otra respuesta.', 'es')).reason, 'off');
    assert.equal(fake.said.length, 1);
});

test('#1164 without Code-XR\'s voice downloaded the answer is only shown, and the scene knows why', async () => {
    const fake = fakeVoice({ state: 'absent' });
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope);
    assert.equal((await speaker.status()).state, 'absent');
    assert.equal(speaker.ready(), false);
    assert.deepEqual(plain(await speaker.speak('Hola, ya está.', 'es')), { spoken: false, reason: 'no-voice', lang: 'es' });
    assert.equal(fake.played.length, 0);
    assert.equal((await speaker.download(() => undefined)).state, 'ready');
    assert.equal(speaker.ready(), true);
    assert.equal((await speaker.speak('Hola, ya está.', 'es')).spoken, true);
});

test('#1373 the whole answer is read: a sentence without an end is cut at its commas, and a file name is not', () => {
    const { speechChunks } = runtime.__testing;
    const list = Array.from({ length: 30 }, (_, index) => `the file number ${index} of the list, that was changed today`).join(', ');
    for (const text of [list, 'a'.repeat(450), `${'word '.repeat(90)}end`, list.replaceAll(',', '')]) {
        const chunks = speechChunks(text);
        assert.ok(chunks.length > 1 && chunks.every((chunk) => chunk.length <= 200), 'what the voice takes');
        assert.equal(chunks.join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
    }
    assert.ok(speechChunks(list).slice(0, -1).every((chunk) => chunk.endsWith(',')));
    assert.deepEqual(plain(speechChunks('I read sessionStores.ts. Version 1.3.0 is "ready." Done!', 30)), ['I read sessionStores.ts.', 'Version 1.3.0 is "ready."', 'Done!']);
});

test('#1164 the answer is read in the language it is written in, sentence by sentence and in order', async () => {
    assert.equal(runtime.__testing.answerLanguage('He cambiado el archivo y ya están las pruebas.', 'en'), 'es');
    assert.equal(runtime.__testing.answerLanguage('I changed the file and the tests pass.', 'es'), 'en');
    assert.equal(runtime.__testing.answerLanguage('OK.', 'es'), 'es', 'no clue: the scene language');
    const chunks = runtime.__testing.speechChunks('Uno. '.repeat(100), 200);
    assert.ok(chunks.length > 1 && chunks.every((chunk) => chunk.length <= 200));
    const fake = fakeVoice();
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope);
    await speaker.speak('First I read the parser. '.repeat(12), 'en');
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(fake.said.length > 1 && fake.said.every((request) => request.text.length <= 200));
    assert.ok(fake.played.every((entry, index) => index === 0 || entry.at >= fake.played[index - 1].at + entry.seconds - 1e-9), 'one after another, never on top');
});

test('#1164 what the chat says while it works is queued, a new sentence of the person stops it all', async () => {
    const fake = fakeVoice();
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope);
    await speaker.speak('I will read the parser.', 'en', { queue: true });
    await speaker.speak('Now I edit it.', 'en', { queue: true });
    assert.equal(fake.stopped.length, 0, 'queued: the first is not cut');
    speaker.stop();
    assert.equal(fake.stopped.length, 2);
});

test('#1164 a sentence that cannot be said is reported once', async () => {
    const errors = [];
    const fake = fakeVoice({ fail: 'failed' });
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope, { onError: (code) => errors.push(code) });
    const outcome = await speaker.speak('One sentence here. '.repeat(30), 'en');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(outcome.spoken, false, 'the first sentence\'s outcome is the result');
    assert.deepEqual(errors, ['failed'], 'later ones once');
});

test('#1164 the answer reaches the HUD as prose, silence is explained and nothing is read twice', async () => {
    const loaded = loadRuntime();
    const shown = [];
    const notices = [];
    const spoken = [];
    loaded.__testing.setHudForTests({ announce: (kind, text, from, more) => shown.push({ kind, text, from, more }), showResult: (result) => notices.push(result.message), text: (key) => key, isCommandBoxOpen: () => false, setAgent() {}, setLang() {} });
    loaded.setLang('es');
    loaded.__testing.setSpeakerForTests({ enabled: () => true, reads: () => true, stop() {}, speak: async (text, lang, options) => { options?.onDone?.(); return { spoken: false, reason: 'no-voice', lang: 'es' }; } });
    await loaded.__testing.onReply({ text: 'Ya está.\n\n```\nnpm test\n```', agent: { id: 'a', label: 'Claude Code · demo' } });
    assert.deepEqual(plain(shown), [{ kind: 'answer', text: 'Ya está.', from: 'Claude Code · demo', more: true }]);
    assert.deepEqual(notices, ['noVoice'], 'no voice: the scene says so instead of staying silent');
    assert.equal(loaded.getState().speech.reason, 'no-voice');
    // Each failure says what to do, never a bare code (Adrián heard only "unavailable").
    for (const [reason, detail, key] of [['unavailable', undefined, 'speakUnavailable'], ['no-connection', undefined, 'speakNoConnection'], ['timeout', undefined, 'speakTimeout'], ['failed', 'ORT could not load', 'speakFailedDetail'], ['failed', undefined, 'speakFailed']]) {
        notices.length = 0;
        loaded.__testing.setSpeakerForTests({ enabled: () => true, reads: () => true, stop() {}, speak: async (text, lang, options) => { options?.onDone?.(); return { spoken: false, reason, detail, lang: 'es' }; } });
        await loaded.__testing.onReply({ text: `Otra respuesta ${reason} ${detail}.`, agent: { id: 'a', label: 'x' } });
        assert.deepEqual(notices, [key], reason);
    }
    loaded.__testing.setSpeakerForTests({ enabled: () => true, reads: () => true, stop() {}, speak: async (text, lang, options) => { options?.onDone?.(); return { spoken: false, reason: 'no-voice', lang: 'es' }; } });
    notices.length = 0;
    shown.length = 0;
    loaded.__testing.setSpeakerForTests({ enabled: () => true, reads: () => true, stop() {}, speak: async (text, lang, options) => { spoken.push(text); options?.onDone?.(); return { spoken: true, lang: 'es' }; } });
    await loaded.__testing.onProgress({ text: 'Voy a leer el parser.', agent: { id: 'a', label: 'x' } });
    await loaded.__testing.onProgress({ text: '```\ncode\n```', agent: { id: 'a', label: 'x' } });
    await loaded.__testing.onReply({ text: 'Hecho: el parser es más simple.', agent: { id: 'a', label: 'x' } });
    assert.deepEqual(plain(shown.map((entry) => [entry.text, entry.kind])), [['Voy a leer el parser.', 'working'], ['Hecho: el parser es más simple.', 'answer']], 'code-only progress is not shown');
    assert.deepEqual(spoken, ['Voy a leer el parser.', 'Hecho: el parser es más simple.']);
    spoken.length = 0;
    await loaded.__testing.onProgress({ text: 'Listo.', agent: { id: 'a', label: 'x' } });
    await loaded.__testing.onReply({ text: 'Listo.', agent: { id: 'a', label: 'x' } });
    assert.deepEqual(spoken, ['Listo.'], 'its last message was its answer: read once');
    loaded.__testing.setSpeakerForTests({ enabled: () => false, reads: () => false, stop() {}, speak: async (text, lang, options) => { options?.onDone?.(); return { spoken: false, reason: 'off', lang: 'es' }; } });
    notices.length = 0;
    await loaded.__testing.onReply({ text: 'Hecho.', agent: { id: 'a', label: 'x' } });
    assert.deepEqual(notices, [], 'turned off by the person: no notice');
});

test('#1159 the wait for an answer survives a failed check and a chat briefly missing', async () => {
    const timers = manualTimers();
    const host = fakeHost([{ id: 'session-a', kind: 'claude-code', label: 'Claude Code · demo' }]);
    const replies = [];
    const changes = [];
    const scope = { CodeXRAgentVoiceHost: host, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout };
    const progress = [];
    const link = runtime.__testing.createAgentLink(scope, { onAgents: (list) => changes.push(list.length), onProgress: (message) => progress.push(message.text), onReply: (reply) => replies.push(reply) });
    await link.refresh();
    assert.equal((await link.send('simplifica el parser', 'es')).ok, true);
    // One check times out: the chat stays offered and the wait goes on.
    const status = host.status;
    host.status = (request) => ({ requestId: request.requestId, ok: false, reason: 'timeout', agents: [] });
    await link.refresh();
    assert.equal(link.current().id, 'session-a');
    assert.equal(link.waiting(), true);
    // The chat is missing from one list (its heartbeat was late): still waiting.
    host.status = (request) => ({ requestId: request.requestId, ok: true, agents: [] });
    await link.refresh();
    assert.equal(link.waiting(), true);
    host.status = (request) => ({ ...status(request), replies: [{ text: 'Leo el parser.', at: 4000, final: false }, { text: 'Hecho: el parser es más simple.', at: 5000, final: true }] });
    await link.refresh();
    assert.deepEqual(progress, ['Leo el parser.'], '#1164: what it said while working comes first');
    assert.equal(replies.length, 1, 'the answer still arrives');
    host.status = status;
    // Two failed checks in a row: the chats are gone.
    host.status = (request) => ({ requestId: request.requestId, ok: false, reason: 'timeout', agents: [] });
    await link.refresh();
    await link.refresh();
    assert.equal(link.current(), null);
});

test('#1175 there is no browser speech service left: one local engine in every browser', () => {
    assert.equal(runtime.__testing.createSpeechListener, undefined);
    assert.equal(runtime.__testing.describeRecognitionError('not-allowed', 'es'), 'Se ha denegado el permiso del micrófono');
});

test('#1175 the chat\'s messages are read one after another, none lost: Next skips, talking again stops', async () => {
    const loaded = loadRuntime();
    loaded.__testing.setHudForTests({ announce() {}, showResult() {}, text: (key) => key, isCommandBoxOpen: () => false, setAgent() {}, setLang() {} });
    const reads = [];
    let stops = 0;
    loaded.__testing.setSpeakerForTests({ enabled: () => true, reads: () => true, stop() { stops++; }, speak: async (text, lang, options) => { reads.push({ text, done: options.onDone }); return { spoken: true, lang: 'es' }; } });
    const agent = { id: 'a', label: 'x' };
    loaded.__testing.onProgress({ text: 'Primero leo las pruebas.', agent });
    loaded.__testing.onProgress({ text: 'Ahora cambio el parser.', agent });
    loaded.__testing.onProgress({ text: 'Vuelvo a pasar las pruebas.', agent });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(reads.map((read) => read.text), ['Primero leo las pruebas.'], 'one at a time');
    assert.equal(loaded.getState().pendingReplies, 2);
    assert.equal(loaded.getState().reading, 'Primero leo las pruebas.');
    reads[0].done();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(reads.map((read) => read.text), ['Primero leo las pruebas.', 'Ahora cambio el parser.'], 'the next when the first has been heard');
    assert.equal(loaded.getState().pendingReplies, 1);
    // Next: the one being read stops and the following starts at once.
    assert.equal(loaded.skipReading(), true);
    assert.equal(stops, 1);
    assert.deepEqual(reads.at(-1).text, 'Vuelvo a pasar las pruebas.');
    assert.equal(loaded.getState().pendingReplies, 0);
    reads[1].done();
    assert.equal(reads.length, 3, 'a skipped message finishing late starts nothing');
    // The answer arrives while the last one is read: it waits its turn, it is not lost.
    loaded.__testing.onReply({ text: 'Hecho: pasan todas.', agent });
    assert.equal(loaded.getState().pendingReplies, 1);
    reads[2].done();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads.at(-1).text, 'Hecho: pasan todas.');
    assert.equal(loaded.getState().reading, 'Hecho: pasan todas.');
    reads.at(-1).done();
    assert.equal(loaded.getState().reading, null);
    // Talking again drops what was waiting (it is still in the chat).
    loaded.__testing.onProgress({ text: 'Uno.', agent });
    loaded.__testing.onProgress({ text: 'Dos.', agent });
    await new Promise((resolve) => setImmediate(resolve));
    loaded.__testing.stopReading();
    assert.equal(loaded.getState().pendingReplies, 0);
    assert.equal(loaded.getState().reading, null);
    assert.equal(loaded.skipReading(), false);
});

test('#1477 the chat asked from another window is shown here and read there; another chat is still read', async () => {
    const timers = manualTimers();
    const host = fakeHost([{ id: 'chat-a', kind: 'claude-code', label: 'demo' }]);
    const heard = [];
    const note = (message) => heard.push([message.text, message.quiet]);
    const link = runtime.__testing.createAgentLink({ CodeXRAgentVoiceHost: host, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout }, { onProgress: note, onReply: note });
    await link.refresh();
    await link.send('uno', 'es');
    host.reply = { text: 'Respuesta uno.', at: 2000 };
    await link.refresh();
    link.askedElsewhere('chat-b');
    host.reply = { text: 'Sigo.', at: 3000 };
    await link.refresh();
    link.askedElsewhere('chat-a');
    host.reply = { text: 'Respuesta a la otra ventana.', at: 4000 };
    await link.refresh();
    await link.send('dos', 'es');
    host.reply = { text: 'Respuesta dos.', at: 5000 };
    await link.refresh();
    assert.deepEqual(heard, [['Respuesta uno.', false], ['Sigo.', false], ['Respuesta a la otra ventana.', true], ['Respuesta dos.', false]]);

    const loaded = loadRuntime();
    const shown = [];
    const reads = [];
    loaded.__testing.setHudForTests({ announce: (kind, text) => shown.push(text), showResult() {}, text: (key) => key, isCommandBoxOpen: () => false, setAgent() {}, setLang() {} });
    loaded.__testing.setSpeakerForTests({ enabled: () => true, reads: () => true, stop() {}, speak: async (text) => { reads.push(text); return { spoken: true }; } });
    loaded.__testing.onProgress({ text: 'Leo el parser.', quiet: true });
    loaded.__testing.onReply({ text: 'Hecho.', quiet: true });
    loaded.__testing.onReply({ text: 'Lo mio.', quiet: false });
    assert.deepEqual([shown, reads], [['Leo el parser.', 'Hecho.', 'Lo mio.'], ['Lo mio.']]);
    loaded.__testing.onReadingElsewhere({ asked: 'chat-a' });
    assert.equal(loaded.getState().reading, 'Lo mio.', 'a new question does not cut what is being read');
    loaded.__testing.onReadingElsewhere({});
    assert.equal(loaded.getState().reading, null, 'talking or Escape in the other window does');
});

test('#1486 the window left behind reads the chat again, and a mute in another window is applied here at once', async () => {
    const timers = manualTimers();
    const host = fakeHost([{ id: 'chat-a', kind: 'claude-code', label: 'demo' }]);
    const heard = [];
    const link = runtime.__testing.createAgentLink({ CodeXRAgentVoiceHost: host, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout }, { onReply: (message) => heard.push([message.text, message.quiet]) });
    await link.refresh();
    assert.equal(link.reads(), null);
    await link.send('uno', 'es');
    assert.equal(link.reads(), 'chat-a');
    link.askedElsewhere('chat-a');
    assert.equal(link.reads(), null, 'the other window has it');
    link.readHereAgain('chat-b');
    assert.equal(link.reads(), null);
    link.readHereAgain('chat-a');
    host.reply = { text: 'Respuesta.', at: 2000 };
    await link.refresh();
    assert.deepEqual([heard, link.reads()], [[['Respuesta.', false]], 'chat-a']);

    let refreshed = 0;
    const loaded = loadRuntime();
    loaded.__testing.setSpeakerForTests({ enabled: () => true, refresh: () => { refreshed += 1; } });
    loaded.__testing.onStorage({ key: 'something-else' });
    loaded.__testing.onStorage({ key: 'codexr:voice:read-aloud' });
    assert.equal(refreshed, 1);
});

test('#1175 a speaker reports the end of a text only once it has been heard, or at once when stopped', async () => {
    const fake = fakeVoice();
    const timers = [];
    fake.scope.setTimeout = (fn, ms) => { timers.push(fn); return timers.length; };
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope);
    let done = 0;
    await speaker.speak('Hola.', 'es', { onDone: () => done++ });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(done, 0, 'still sounding');
    speaker.stop();
    timers.splice(0).forEach((fn) => fn());
    assert.equal(done, 1, 'stopped: done at once, once');
    let off = 0;
    speaker.setEnabled(false);
    await speaker.speak('Nada.', 'es', { onDone: () => off++ });
    assert.equal(off, 1, 'nothing to read: done at once');
});

test('#1178 an audio clock that stops (a suspended context, a tab put away) does not hold reading: the end comes by the wall clock', async () => {
    const fake = fakeVoice();
    const timers = [];
    fake.scope.setTimeout = (fn) => { timers.push(fn); return timers.length; };
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope);
    let done = 0;
    // The context's currentTime never moves from 0, as when the browser suspends it.
    assert.equal((await speaker.speak('Hola.', 'es', { onDone: () => done++ })).spoken, true);
    const started = Date.now();
    while (!done && Date.now() - started < 4000) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        timers.splice(0).forEach((fn) => fn());
    }
    assert.equal(done, 1, 'done by the wall clock');
    assert.ok(Date.now() - started >= 1000, 'not before the audio could have played, plus a margin');
});

test('#1178 a message whose synthesis fails is skipped: the queue goes on with the next', async () => {
    const loaded = loadRuntime();
    const spoken = [];
    let fail = true;
    loaded.__testing.setSpeakerForTests({
        enabled: () => true, reads: () => true,
        stop: () => undefined,
        speak: async (text, _lang, options) => {
            spoken.push(text);
            const outcome = fail ? { spoken: false, reason: 'failed' } : { spoken: true };
            fail = false;
            // The end comes after the outcome, as with real audio.
            setTimeout(() => options?.onDone?.(), 5);
            return outcome;
        },
    });
    loaded.__testing.setHudForTests({ announce() {}, showResult() {}, text: (key) => key, isCommandBoxOpen: () => false, setAgent() {}, setLang() {} });
    loaded.__testing.onProgress({ text: 'Primero.', agent: { label: 'Claude' } });
    loaded.__testing.onProgress({ text: 'Segundo.', agent: { label: 'Claude' } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(spoken, ['Primero.', 'Segundo.'], 'the second is still read');
});

test('getPresence: speaking only while the voice really sounds, with its loudness; listening and thinking from the pipeline; one reused object', async () => {
    const fake = fakeVoice();
    let context = null;
    const Base = fake.scope.AudioContext;
    fake.scope.AudioContext = class extends Base {
        constructor() { super(); context = this; }
        createAnalyser() { return { fftSize: 0, connect() {}, getFloatTimeDomainData: (data) => data.fill(0.1) }; }
    };
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope);
    assert.equal(speaker.sounding(), false);
    await speaker.speak('Hola, ya está.', 'es');
    // Queued 0.05 s ahead: requested is not sounding yet.
    assert.equal(speaker.sounding(), false);
    assert.equal(speaker.level(), 0);
    context.currentTime = 0.05;
    assert.equal(speaker.sounding(), true);
    assert.ok(Math.abs(speaker.level() - 0.4) < 1e-6, 'RMS 0.1, scaled');
    context.currentTime = 10;
    assert.equal(speaker.sounding(), false, 'past the last sentence');

    const loaded = loadRuntime();
    let listening = false;
    let busy = false;
    let sounding = false;
    loaded.__testing.setListenerForTests({ supported: true, isListening: () => listening, isBusy: () => busy });
    loaded.__testing.setSpeakerForTests({ enabled: () => true, sounding: () => sounding, level: () => 0.7 });
    const first = loaded.getPresence();
    assert.deepEqual(plain(first), { agent: null, phase: 'idle', level: 0 });
    busy = true;
    assert.equal(loaded.getPresence().phase, 'thinking');
    sounding = true;
    assert.deepEqual(plain(loaded.getPresence()), { agent: null, phase: 'speaking', level: 0.7 }, 'speaking wins over thinking');
    listening = true;
    assert.deepEqual(plain(loaded.getPresence()), { agent: null, phase: 'listening', level: 0 }, 'listening wins over both');
    assert.equal(loaded.getPresence(), first, 'the same object every frame');
});

// ---- #1191: everybody in the room hears the chat, each mutes it for themselves -----------

/** Web Audio with a volume, a context that may want a click first, and the room's hush. */
function roomVoice({ suspended = false, others = true, setting = 'all' } = {}) {
    const fake = fakeVoice();
    const context = { gain: { value: null }, state: suspended ? 'suspended' : 'running' };
    fake.scope.AudioContext = class extends fake.scope.AudioContext {
        constructor() { super(); this.state = context.state; context.current = this; }
        createGain() { return { gain: context.gain, connect() {} }; }
        resume() { return context.allowed ? Promise.resolve().then(() => { this.state = 'running'; }) : new Promise(() => {}); }
    };
    const timers = [];
    fake.scope.setTimeout = (fn) => { timers.push(fn); return timers.length; };
    const hushes = [];
    fake.scope.CodeXRVoiceOutputHost.hush = (stream) => hushes.push(stream);
    const blocked = [];
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope, { others: () => others, setting: () => setting, onBlocked: (value) => blocked.push(value) });
    return { ...fake, context, timers, hushes, blocked, speaker };
}
const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise((resolve) => setImmediate(resolve)); } };
const PIECE = { index: 0, total: 1, sampleRate: 22050, pcm: Buffer.from([0, 0, 255, 127]).toString('base64') };

test('#1191 muting is the volume of this page: the others still get what is read, and alone nothing is said', async () => {
    const room = roomVoice();
    await room.speaker.speak('Leo el parser.', 'es');
    assert.equal(room.context.gain.value, 1);
    assert.match(room.said[0].stream, /^[A-Za-z0-9_-]{1,64}$/);
    room.speaker.setEnabled(false);
    assert.equal(room.context.gain.value, 0);
    assert.deepEqual([room.stopped.length, room.hushes.length], [0, 0], 'it goes on for the others');
    assert.deepEqual([room.speaker.enabled(), room.speaker.reads()], [false, true]);
    assert.equal((await room.speaker.speak('Y las pruebas.', 'es')).spoken, true);
    assert.equal(room.context.gain.value, 0, 'the next message is silent here too');

    const alone = roomVoice({ others: false });
    alone.speaker.setEnabled(false);
    assert.equal((await alone.speaker.speak('Hola.', 'es')).reason, 'off');
    const off = roomVoice({ setting: 'off' });
    assert.equal((await off.speaker.speak('Hola.', 'es')).reason, 'off', 'the host wants nothing read, to anybody');
});

test('#1191 a reading cut short is cut for everybody; one that ended is not', async () => {
    const room = roomVoice();
    await room.speaker.speak('Leo el parser.', 'es');
    room.speaker.stop();
    assert.deepEqual(room.hushes, [room.said[0].stream]);
    room.speaker.stop();
    assert.equal(room.hushes.length, 1, 'once');
    await room.speaker.speak('Otra cosa.', 'es');
    await settle();
    room.context.current.currentTime = 60;
    room.timers.splice(0).forEach((fn) => fn());
    await room.speaker.speak('Y otra.', 'es');
    assert.equal(room.hushes.length, 1, 'the end of a message is not cut on a page that is a moment behind');
});

test('#1191 a page plays what the room sends, in order, until it is hushed; muted it plays in silence', async () => {
    const room = roomVoice();
    room.speaker.hear({ stream: 'a-1', ...PIECE });
    room.speaker.hear({ stream: 'a-1', ...PIECE });
    await settle();
    assert.equal(room.played.length, 2);
    assert.ok(room.played[1].at >= room.played[0].at + room.played[0].seconds);
    assert.deepEqual([room.said.length, room.context.gain.value], [0, 1], 'a guest asks for nothing');
    room.speaker.hushed('a-1');
    assert.equal(room.stopped.length, 2);
    room.speaker.hear({ stream: 'a-1', ...PIECE });
    await settle();
    assert.equal(room.played.length, 2, 'late audio of a reading that was cut');
    room.speaker.setEnabled(false);
    room.speaker.hear({ stream: 'a-2', ...PIECE });
    await settle();
    assert.deepEqual([room.played.length, room.context.gain.value], [3, 0], 'the mouth still moves');
    room.speaker.setEnabled(true);
    assert.equal(room.context.gain.value, 1, 'heard again at once');
});

test('#1191 another tab of the browser that reads stays silent: the same loudspeakers', async () => {
    const room = roomVoice();
    room.scope.localStorage.setItem('codexr:voice:reading-here', 'a-1');
    room.speaker.hear({ stream: 'a-1', ...PIECE });
    await settle();
    assert.equal(room.context.gain.value, 0);
    room.speaker.hear({ stream: 'b-1', ...PIECE });
    await settle();
    assert.equal(room.context.gain.value, 1);
});

test('#1191 a browser that wants a click first says so, and sounds after it', async () => {
    const room = roomVoice({ suspended: true });
    room.speaker.hear({ stream: 'a-1', ...PIECE });
    await settle();
    room.timers.splice(0).forEach((fn) => fn());
    await settle();
    assert.deepEqual([room.blocked, room.played.length], [[true], 0]);
    room.context.allowed = true;
    room.speaker.prime();
    await settle();
    assert.deepEqual(room.blocked, [true, false]);
    room.speaker.hear({ stream: 'a-1', ...PIECE });
    await settle();
    assert.equal(room.played.length, 1);
});

test('#1300 the AI sounds again after a call took the sound of the page', async () => {
    const room = roomVoice();
    await room.speaker.speak('Leo el parser.', 'es');
    room.context.current.state = 'interrupted';
    assert.equal(room.speaker.canSound(), false);
    assert.equal(room.speaker.waiting(), true);
    room.context.allowed = true;
    room.speaker.prime();
    await settle();
    assert.equal(room.context.current.state, 'running');
    assert.equal(room.speaker.canSound(), true);
});

test('#1200 a greeting sounds in one tab of the browser, and never while the microphone is open', async () => {
    const pcm = Buffer.from([0, 0, 255, 127]).toString('base64');
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const one = fakeVoice();
    const other = fakeVoice();
    other.scope.localStorage = one.scope.localStorage;
    let listening = false;
    const tabs = [one, other].map((fake) => runtime.__testing.createAgentSpeaker(fake.scope, { listening: () => listening }));
    const greet = async (stream) => {
        for (const index of [0, 1]) { tabs.forEach((tab) => tab.hear({ stream, index, total: 2, sampleRate: 22050, pcm })); }
        await settle();
        return [one, other].map((fake) => fake.played.splice(0).length);
    };
    assert.deepEqual(await greet('greeting-1'), [2, 0], 'both pieces, one tab');
    assert.deepEqual(await greet('greeting-2'), [2, 0]);
    listening = true;
    assert.deepEqual(await greet('greeting-3'), [0, 0]);
    listening = false;
    assert.deepEqual(await greet('page-7'), [2, 2], 'the chat, read by another page, as always');
});

test('#1200 a page waits for the click its browser wants before it is greeted, unless it would hear nothing', async () => {
    const fake = fakeVoice();
    let context;
    const Running = fake.scope.AudioContext;
    fake.scope.AudioContext = class extends Running { constructor() { super(); this.state = 'suspended'; context = this; } };
    const blocked = [];
    const speaker = runtime.__testing.createAgentSpeaker(fake.scope, { onBlocked: (value) => blocked.push(value) });
    assert.equal(speaker.waiting(), false);
    assert.equal(speaker.canSound(), false);
    assert.equal(speaker.waiting(), true, 'the next click, key or touch turns the sound on');
    context.state = 'running';
    assert.equal(speaker.canSound(), true);
    context.state = 'suspended';
    speaker.setEnabled(false);
    assert.equal(speaker.canSound(), true, 'muted: the words are enough');
    assert.deepEqual(blocked, []);
});

test('#1200 no greeting asks for a click on the screen; the chat being read still does', async () => {
    const room = roomVoice({ suspended: true });
    const expire = async () => { await settle(); room.timers.splice(0).forEach((fn) => fn()); await settle(); };
    room.speaker.canSound();
    room.speaker.hear({ stream: 'greeting-1', ...PIECE });
    await expire();
    assert.deepEqual([room.blocked, room.played.length], [[], 0]);
    room.speaker.hear({ stream: 'a-1', ...PIECE });
    await expire();
    assert.deepEqual(room.blocked, [true]);
});
