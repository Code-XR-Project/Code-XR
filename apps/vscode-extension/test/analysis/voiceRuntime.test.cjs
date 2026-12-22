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
    host.status = (request) => { host.statusAsked.push(request); return { requestId: request.requestId, ok: true, agents: host.agents, ...(host.reply && request.agentId ? { reply: host.reply } : {}) }; };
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
    assert.deepEqual(changes, [[2, 'session-a']], 'the most recent chat is the default');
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
    // The chat closes: nothing is offered, and a sentence finds no chat.
    host.agents = [];
    await link.refresh();
    assert.equal(link.current(), null);
    assert.deepEqual(plain(changes.at(-1)), [0, null]);
    assert.deepEqual(plain(await link.send('hola', 'es')), { ok: false, reason: 'no-agent' });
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
    const long = speakableText('One sentence here. '.repeat(200), 100);
    assert.ok(long.text.length <= 100 && long.text.endsWith('.'), long.text);
    assert.equal(long.cut, true);
});

function fakeSynth(voices) {
    const spoken = [];
    let cancelled = 0;
    return {
        spoken,
        cancelled: () => cancelled,
        scope: {
            speechSynthesis: { getVoices: () => voices, speak: (utterance) => spoken.push(utterance), cancel: () => { cancelled += 1; } },
            SpeechSynthesisUtterance: function Utterance(text) { this.text = text; },
            localStorage: (() => { const store = {}; return { getItem: (key) => (key in store ? store[key] : null), setItem: (key, value) => { store[key] = String(value); } }; })(),
        },
    };
}

test('#1159 answers are read with a voice of this computer only, and the viewer can turn it off', () => {
    const online = { name: 'Google español', lang: 'es-ES', localService: false };
    const helena = { name: 'Helena', lang: 'es-ES', localService: true };
    const zira = { name: 'Zira', lang: 'en-US', localService: true };
    const synth = fakeSynth([online, helena, zira]);
    const speaker = runtime.__testing.createAgentSpeaker(synth.scope);
    assert.equal(speaker.enabled(), true, 'on by default: the person spoke');
    assert.equal(speaker.speak('Porque tiene 40 ramas.', 'es'), true);
    assert.equal(synth.spoken[0].voice.name, 'Helena', 'never the online voice');
    assert.equal(speaker.speak('Because it has 40 branches.', 'en'), true);
    assert.equal(synth.spoken[1].voice.name, 'Zira');
    speaker.setEnabled(false);
    assert.equal(speaker.enabled(), false);
    assert.equal(speaker.speak('Otra respuesta.', 'es'), false);
    assert.equal(synth.spoken.length, 2);
    const onlyOnline = fakeSynth([online]);
    assert.equal(runtime.__testing.createAgentSpeaker(onlyOnline.scope).speak('Hola.', 'es'), false, 'no local voice: shown, not spoken');
    assert.equal(onlyOnline.spoken.length, 0);
});

test('#1159 the answer reaches the HUD as prose and is spoken in the scene\'s language', () => {
    const synth = fakeSynth([{ name: 'Helena', lang: 'es-ES', localService: true }]);
    const loaded = loadRuntime(synth.scope);
    const shown = [];
    loaded.__testing.setHudForTests({ showReply: (text, from, more) => shown.push({ text, from, more }), setAgent() {}, setLang() {} });
    loaded.setLang('es');
    loaded.__testing.onReply({ text: 'Ya está.\n\n```\nnpm test\n```', agent: { id: 'a', label: 'Claude Code · demo' } });
    assert.deepEqual(plain(shown), [{ text: 'Ya está.', from: 'Claude Code · demo', more: true }]);
    // The speaker exists only once the runtime mounted (a document): unmounted, it is shown only.
    assert.equal(synth.spoken.length, 0);
});

function fakeRecognitionClass(log) {
    return class FakeRecognition {
        constructor() { log.instances.push(this); }
        start() { log.started += 1; this.onstart?.(); }
        stop() { this.onend?.(); }
        abort() { this.onend?.(); }
        emit(transcripts, isFinal) {
            const result = transcripts.map((transcript) => ({ transcript }));
            result.isFinal = isFinal;
            this.onresult?.({ resultIndex: 0, results: [result] });
        }
    };
}

test('the listener streams interim text, delivers the final alternatives once and reports errors', () => {
    const log = { instances: [], started: 0 };
    const events = [];
    const listener = runtime.__testing.createSpeechListener({ webkitSpeechRecognition: fakeRecognitionClass(log) }, {
        onStart: () => events.push('start'),
        onInterim: (text) => events.push(`interim:${text}`),
        onFinal: (alternatives) => events.push(`final:${alternatives.join('|')}`),
        onError: (code) => events.push(`error:${code}`),
        onEnd: () => events.push('end'),
    });
    assert.equal(listener.supported, true);
    assert.equal(listener.start('es'), true);
    const recognition = log.instances[0];
    assert.equal(recognition.lang, 'es-ES');
    assert.equal(recognition.interimResults, true);
    assert.equal(listener.isListening(), true);
    recognition.emit(['show dep'], false);
    recognition.emit(['show dependency graph', 'show dependency graphs'], true);
    recognition.emit(['show dependency graph'], true);
    recognition.onerror({ error: 'aborted' });
    recognition.onerror({ error: 'no-speech' });
    listener.stop();
    assert.deepEqual(events, ['start', 'interim:show dep', 'final:show dependency graph|show dependency graphs', 'error:no-speech', 'end']);
    assert.equal(listener.isListening(), false);
    assert.equal(runtime.__testing.createSpeechListener({}, {}).supported, false, 'no recognizer: unsupported, typed box only');
    assert.equal(runtime.__testing.describeRecognitionError('not-allowed', 'es'), 'Se ha denegado el permiso del micrófono');
});
