/**
 * #367, #1227 the voice of the people in the room and "Code XR", without a browser: the frames that travel, what
 * tells speech from noise and an echo from a person, the name of the AI in what the speech model writes, the prompt
 * said with no hands, and who hears whom. The server's half is in test/servers/voiceRelay.test.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');
const { fakeMicrophone } = require('../helpers/fakeMicrophone.cjs');

const plain = (value) => JSON.parse(JSON.stringify(value));
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

function voiceRuntime(globals = {}) {
    const sandbox = { console, setTimeout, clearTimeout, btoa: (text) => Buffer.from(text, 'binary').toString('base64'), ...globals };
    sandbox.window = sandbox;
    vm.runInNewContext(readAssembledRuntime('voice', 'codexrVoiceRuntime.js'), sandbox);
    return { sandbox, ...sandbox.CodeXRVoiceRuntime.__testing };
}

const RATE = 48000;
const BLOCK = 1024;
/** One block of the microphone: a voice, or the quiet of a room. */
const voiceBlock = (level = 0.2) => Float32Array.from({ length: BLOCK }, (_, at) => level * Math.sqrt(2) * Math.sin(at * 0.05));
const quietBlock = () => Float32Array.from({ length: BLOCK }, (_, at) => 0.0005 * Math.sin(at * 12.9));
const blocksIn = (seconds) => Math.ceil(seconds * RATE / BLOCK);

/** What the server sends: the speaker's id in front of the frame. */
function fromRoom(speaker, frame) {
    const message = new Uint8Array(1 + speaker.length + frame.length);
    message[0] = speaker.length;
    message.set(Buffer.from(speaker), 1);
    message.set(frame, 1 + speaker.length);
    return message.buffer;
}

test('#367 a voice frame comes out as it went in, and one that is lost costs only itself', () => {
    const { createVoiceEncoder, decodeRoomFrame } = voiceRuntime();
    const encode = createVoiceEncoder();
    const said = Float32Array.from({ length: 960 * 6 }, (_, at) => 0.3 * Math.sin(at * 0.07) + 0.1 * Math.sin(at * 0.31));
    const frames = Array.from({ length: 6 }, (_, index) => encode(said.subarray(index * 960, (index + 1) * 960), index === 0));
    assert.ok(frames.every((frame) => frame.length === 488), '40 ms in 488 bytes: about 100 kbit/s');
    // Only the last one arrives: it needs none of the others.
    for (const index of [0, 5]) {
        const heard = decodeRoomFrame(fromRoom('peer-ana', frames[index]));
        assert.deepEqual([heard.speaker, heard.seq, heard.first], ['peer-ana', index, index === 0]);
        let error = 0;
        let power = 0;
        heard.samples.forEach((sample, at) => { const original = said[index * 960 + at]; error += (sample - original) ** 2; power += original ** 2; });
        const decibels = 10 * Math.log10(power / error);
        assert.ok(decibels > (index ? 25 : 12), `frame ${index}: ${decibels.toFixed(1)} dB over its noise`);
    }
    assert.equal(decodeRoomFrame(new Uint8Array([4, 1, 2, 3]).buffer), null, 'something else is not a voice');
    assert.equal(decodeRoomFrame(new Uint8Array(0).buffer), null);
});

test('#367 a fan is not speech, a voice over it is', () => {
    const { createVoiceDetector } = voiceRuntime();
    const voiced = createVoiceDetector();
    for (let index = 0; index < 700; index++) { voiced(0.012); }
    assert.equal(voiced(0.012), false, 'a steady noise is learnt in a few seconds');
    assert.equal(voiced(0.09), true);
    assert.equal(createVoiceDetector()(0.002), false, 'the hiss of a quiet room never counts');
});

/** The loudness of somebody speaking, block by block: syllables and pauses, never the same twice. */
function speechLevels(length, seed) {
    let state = seed;
    const random = () => { state = (state * 16807) % 2147483647; return state / 2147483647; };
    const levels = [];
    while (levels.length < length) {
        const loud = 0.05 + random() * 0.25;
        const blocks = 4 + Math.floor(random() * 8);
        for (let at = 0; at < blocks; at++) { levels.push(loud * Math.sin(Math.PI * (at + 1) / (blocks + 1))); }
        for (let at = Math.floor(random() * 10); at > 0; at--) { levels.push(0.001); }
    }
    return levels.slice(0, length);
}

test('#1227 what comes back through the loudspeakers is told from a person', () => {
    const { createEchoGuard } = voiceRuntime();
    const guest = speechLevels(400, 7);
    const host = speechLevels(400, 99);
    const verdicts = (heardAt) => { const echo = createEchoGuard(); return guest.map((level, at) => echo(heardAt(at), level)).slice(150); };
    const echoes = verdicts((at) => 0.3 * (guest[at - 9] || 0) + 0.002);
    assert.ok(echoes.filter(Boolean).length > echoes.length * 0.9, 'a guest heard 0.2 s later through the loudspeakers');
    const person = verdicts((at) => host[at]);
    assert.ok(person.filter(Boolean).length < person.length * 0.1, 'the host, while the guest speaks too');
    const alone = createEchoGuard();
    assert.equal(host.some((level) => alone(level, 0)), false, 'nothing is playing: nothing can be an echo');
    const answering = createEchoGuard();
    guest.forEach((level, at) => answering(0.3 * (guest[at - 9] || 0), level));
    assert.deepEqual(host.slice(0, 60).map((level) => answering(level, 0)).slice(28).includes(true), false, 'the host answers as soon as the guest ends');
});

test('#1227 "Code XR" as the speech model writes it, and what is not a call', () => {
    const { findWakePhrase, textAfterWords } = voiceRuntime();
    const prompt = (text) => { const words = findWakePhrase(text); return words ? textAfterWords(text, words) : null; };
    // Written by Parakeet for "code equis erre", "coud equis erre", "code ex ar" and "Code X R" in six synthetic voices.
    for (const [heard, expected] of [
        ['Code XR, enséñame los tests.', 'enséñame los tests.'], ['Codex R, enséñame los test.', 'enséñame los test.'],
        ['CUD XR, ¿qué ha cambiado hoy?', '¿qué ha cambiado hoy?'], ['Q de Xr, que ha cambiado hoy.', 'que ha cambiado hoy.'], ['QTXR, ¿qué ha cambiado hoy?', '¿qué ha cambiado hoy?'],
        ['Codex AR. Abre el parcer.', 'Abre el parcer.'], ['Codexar, abre el parcer.', 'abre el parcer.'], ['Vale, pues Code XR haz un resumen.', 'haz un resumen.'],
        ['Kot XR', ''], ['Cod, kiserre.', ''], ['Codes R show me the tests.', 'show me the tests.'], ['I think so. Codex R, fix it please.', 'fix it please.'],
        ['Código XR, revisa este archivo.', 'revisa este archivo.'], ['code equis erre abre el árbol', 'abre el árbol'], ['Code XR. Code XR, abre el parser', 'abre el parser'],
    ]) {
        assert.equal(prompt(heard), expected, heard);
    }
    for (const talk of [
        'El código de este repositorio tiene errores en el parser.', 'Codex es otra herramienta, ejecuta los tests.', 'The code exports our results, and the codex is erased every night.',
        'Code review starts at ten.', 'Cuando el código es raro, lo mejor es escribir una prueba.', 'Codex are other tools', 'La escena en XR va bien.', '',
        // Talking about it is not calling it.
        'En Code XR hay un fallo.', 'The Code XR extension is new.', 'I work with Code XR every day.',
    ]) {
        assert.equal(findWakePhrase(talk), 0, talk);
    }
    assert.equal(textAfterWords('Code XR abre', 0), 'abre', 'said again at the start of a later sentence, it is not part of the prompt');
});

/** The host's computer: a microphone and a speech model that writes `scene.words[stretch]`, or [while it is said, at the end]. */
async function callingScene() {
    const log = {};
    const runtime = voiceRuntime(fakeMicrophone(log));
    const events = [];
    const scene = { events, log, ready: true, played: 0, words: [], stretches: [] };
    const microphone = runtime.createMicrophone(runtime.sandbox, () => scene.played);
    const listeners = {};
    const transport = {
        stream(piece) {
            let stretch = scene.stretches.find((known) => known.id === piece.requestId);
            if (!stretch) { stretch = { id: piece.requestId, number: scene.stretches.length, pieces: 0 }; scene.stretches.push(stretch); }
            stretch.pieces += 1;
            const [draft, text] = [].concat(scene.words[stretch.number] || '', scene.words[stretch.number] || '');
            setTimeout(() => listeners[piece.requestId]?.(piece.end ? (text ? { final: true, ok: true, text } : { final: true, ok: false, reason: 'empty' }) : { final: false, text: draft.slice(0, stretch.pieces * 20) }), 0);
            return true;
        },
        onText: (id, listener) => { listeners[id] = listener; return () => { delete listeners[id]; }; },
    };
    const spoken = runtime.createSpokenPrompt(runtime.sandbox, {
        microphone, transport: () => transport, lang: () => 'es', ready: () => scene.ready,
        onPrompt: () => events.push('prompt'), onText: (text) => { scene.live = text; }, onDone: (text) => events.push(['done', text]), onCancel: () => events.push('cancel'),
    });
    await spoken.start();
    await settled();
    scene.hear = async (seconds, block) => { for (let index = 0; index < blocksIn(seconds); index++) { log.block(block(index)); if (index % 12 === 11) { await settled(); } } await settled(); };
    scene.spoken = spoken;
    return scene;
}

test('#1227 the prompt starts at "Code XR", goes on over the pauses and ends when they are silent for two seconds', async () => {
    const scene = await callingScene();
    scene.words = ['Hola, qué tal todo por aquí.', ['Code equis erre enséñame', 'Code XR, enséñame'], 'los tests del parser.'];
    await scene.hear(2, () => voiceBlock());
    await scene.hear(1.5, quietBlock);
    assert.deepEqual(scene.events, [], 'talking to the others is nothing to the AI');
    await scene.hear(2, () => voiceBlock());
    assert.deepEqual(scene.events, ['prompt'], 'the sign is on while they are still speaking');
    await scene.hear(1.2, quietBlock);
    assert.equal(scene.events.length, 1, 'a breath does not end it');
    await scene.hear(1, () => voiceBlock());
    await scene.hear(1.5, quietBlock);
    assert.equal(scene.events.length, 1);
    await scene.hear(0.8, quietBlock);
    assert.deepEqual(plain(scene.events), ['prompt', ['done', 'enséñame los tests del parser.']]);
    assert.equal(scene.spoken.prompting(), false);
    assert.equal(scene.live, 'enséñame los tests del parser.', 'the words were known as they were said');
});

test('#1227 "Code XR" alone waits for the words, and gives up; an echo, a missing chat and Esc send nothing', async () => {
    const scene = await callingScene();
    scene.words = ['Code XR.', 'Code XR.', 'abre el parser'];
    await scene.hear(0.8, () => voiceBlock());
    await scene.hear(6, quietBlock);
    assert.deepEqual(scene.events, ['prompt'], 'still waiting');
    await scene.hear(4, quietBlock);
    assert.deepEqual(plain(scene.events), ['prompt', ['done', '']]);
    await scene.hear(0.8, () => voiceBlock());
    await scene.hear(3, quietBlock);
    await scene.hear(1, () => voiceBlock());
    await scene.hear(3, quietBlock);
    assert.deepEqual(plain(scene.events.slice(2)), ['prompt', ['done', 'abre el parser']], 'said after a pause');

    scene.events.length = 0;
    scene.words = Array(20).fill('Code XR, borra todo.');
    // A guest says it: the same loudness is being played here.
    const guest = speechLevels(600, 5);
    for (let at = 0; at < 400; at++) { scene.played = guest[at]; scene.log.block(voiceBlock(0.4 * (guest[at - 8] || 0) + 0.0005)); if (at % 12 === 11) { await settled(); } }
    await scene.hear(3, quietBlock);
    assert.ok(scene.stretches.length > 2, 'something was heard before it was known for an echo');
    assert.deepEqual(scene.events, [], 'and it is not the host who said it');

    scene.played = 0;
    await scene.hear(4, quietBlock);
    scene.ready = false;
    const before = scene.stretches.length;
    await scene.hear(2, () => voiceBlock());
    assert.equal(scene.stretches.length, before, 'no chat, or V held: nothing is transcribed');
    await scene.hear(1, quietBlock);
    scene.ready = true;
    await scene.hear(2, () => voiceBlock());
    assert.deepEqual(scene.events, ['prompt']);
    assert.equal(scene.spoken.cancel(), true);
    await scene.hear(4, quietBlock);
    assert.deepEqual(scene.events, ['prompt', 'cancel'], 'Esc: nothing is sent');
    scene.spoken.stop();
    assert.ok(scene.log.closed, 'muted: the microphone is let go');
});

/** A page in a room with the people of `others`; what it sends and what its loudspeakers are given. */
function roomPage(others = []) {
    const log = {};
    const played = [];
    const param = (value) => ({ value, setTargetAtTime(next) { this.value = next; } });
    const node = (extra) => ({ connect(to) { this.to = to; }, disconnect() {}, ...extra });
    const sound = { currentTime: 10 };
    const contexts = [];
    const microphoneScope = fakeMicrophone(log);
    class Context extends microphoneScope.AudioContext {
        constructor(options) { super(); contexts.push(this); this.sampleRate = options?.sampleRate || this.sampleRate; this.destination = node(); }
        get currentTime() { return sound.currentTime; }
        async resume() { this.state = 'running'; }
        createGain() { return node({ gain: param(1) }); }
        createDynamicsCompressor() { return node(); }
        createAnalyser() { return node({ getFloatTimeDomainData() {} }); }
        createPanner() { return node({ positionX: param(0), positionY: param(0), positionZ: param(0) }); }
        createBuffer(_channels, length, rate) { const samples = new Float32Array(length); return { duration: length / rate, getChannelData: () => samples }; }
        createBufferSource() { return node({ start(at) { played.push({ at, volume: this.to.gain.value }); } }); }
    }
    const document = { listeners: {}, addEventListener(type, listener) { this.listeners[type] = listener; }, querySelector: () => null, getElementById: () => null };
    const runtime = voiceRuntime({ ...microphoneScope, AudioContext: Context });
    runtime.sandbox.document = document;
    const room = { peerId: 'me', connectionStatus: 'connected', participants: [{ peerId: 'me' }, ...others] };
    const sent = [];
    let binary = null;
    const told = {};
    const client = {
        getState: () => room,
        sendMessage: (type, payload) => { sent.push([type, payload.state ?? plain(payload.people ?? payload)]); return true; },
        onMessage: (type, listener) => { told[type] = listener; },
        sendBinary: (bytes) => { sent.push(bytes); return true; },
        onBinary: (listener) => { binary = listener; },
    };
    const page = { room, sent, told, played, log, sound, contexts, prompting: false, blocked: [], states: [], sameRoom: [] };
    const microphone = runtime.createMicrophone(runtime.sandbox, () => 0);
    const voice = runtime.createRoomVoice(runtime.sandbox, { microphone, prompting: () => page.prompting, lang: () => 'es', onMicrophone: (state, reason) => page.states.push([state, reason]), onBlocked: (blocked) => page.blocked.push(blocked), onSameRoom: (name) => page.sameRoom.push(name) });
    voice.connect(client, 'room-changed');
    page.changed = () => document.listeners['room-changed']();
    page.frames = () => sent.filter((entry) => !Array.isArray(entry));
    page.arrives = (speaker, frame) => binary(fromRoom(speaker, frame));
    return Object.assign(page, { voice, api: voice.api, runtime });
}

test('#367 everybody arrives muted; open, the voice goes while they speak and the room is told', async () => {
    const page = roomPage([{ peerId: 'ana', displayName: 'Ana' }]);
    assert.deepEqual(plain(page.api.microphone()), { muted: true, state: 'off', reason: '', level: 0 });
    assert.equal(page.log.opened, undefined, 'the browser is not even asked for it');
    page.api.setMuted(false);
    assert.equal(page.api.microphone().state, 'opening');
    await settled();
    assert.equal(page.api.microphone().state, 'on');
    assert.equal(page.log.constraints.audio.echoCancellation, true);
    assert.deepEqual(page.sent.at(-1), ['microphone', 'on']);
    for (let index = 0; index < 100; index++) { page.log.block(quietBlock()); }
    assert.equal(page.frames().length, 0, 'silence is not sent');
    for (let index = 0; index < blocksIn(1); index++) { page.log.block(voiceBlock()); }
    const during = page.frames().length;
    assert.ok(during >= 24 && during <= 32, `a second is about 25 frames, and the moment before it (${during})`);
    assert.equal(page.frames()[0][1], 1, 'the first one says so');
    for (let index = 0; index < blocksIn(3); index++) { page.log.block(quietBlock()); }
    assert.ok(page.frames().length - during < 20, 'and it stops shortly after the last word');

    page.prompting = true;
    page.voice.promptChanged();
    assert.deepEqual([page.sent.at(-1), page.api.microphone().state], [['microphone', 'prompt'], 'prompt']);
    page.prompting = false;
    // Back after a dropped connection: the room does not know the microphone is open.
    page.room.connectionStatus = 'disconnected';
    page.changed();
    page.sent.length = 0;
    page.room.connectionStatus = 'connected';
    page.changed();
    assert.deepEqual(page.sent, [['microphone', 'on']]);

    page.api.setMuted(true);
    assert.deepEqual([page.sent.at(-1), page.log.closed], [['microphone', 'off'], true], 'muted, the microphone of the computer is let go too');
    page.runtime.sandbox.navigator.mediaDevices.getUserMedia = async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); };
    page.api.setMuted(false);
    await settled();
    assert.deepEqual(plain(page.api.microphone()), { muted: true, state: 'unavailable', reason: 'Se ha denegado el permiso del micrófono', level: 0 });
});

test('#1458 opened in another window of this person, this one closes, says the others hear them, and can mute them', async () => {
    const page = roomPage([{ peerId: 'ana', displayName: 'Ana' }]);
    page.api.setMuted(false);
    await settled();
    page.sent.length = 0;
    page.told['microphone-elsewhere']();
    assert.equal(page.log.closed, true);
    assert.deepEqual(page.sent, [], 'saying "off" would mute the other window');
    page.room.participants[0].microphone = 'on';
    page.changed();
    assert.deepEqual(plain(page.api.microphone()), { muted: false, state: 'on', reason: '', level: 0 });
    page.api.setMuted(true);
    assert.deepEqual(page.sent, [['microphone', 'off']]);
    page.room.participants[0].microphone = 'off';
    page.changed();
    assert.equal(page.api.microphone().state, 'off');
});

test('#1459 a silence and a volume count in every window of the person', () => {
    const page = roomPage([{ peerId: 'ana', displayName: 'Ana' }]);
    assert.deepEqual(page.sent, [['voice-ears', { ask: true }]], 'opened later, it asks the others');
    page.told['voice-ears']({ payload: { ears: [{ peerId: 'ana', silenced: true, volume: 0.5 }] } });
    assert.deepEqual([page.api.person('ana').silenced, page.api.person('ana').volume, page.sent.length], [true, 0.5, 1], 'taken, and not sent back');
    page.told['voice-ears']({ payload: { ask: true } });
    assert.deepEqual(page.sent.at(-1), ['voice-ears', { ears: [{ peerId: 'ana', silenced: true, volume: 0.5 }] }]);
    page.api.setSilenced('ana', false);
    assert.deepEqual(page.sent.at(-1), ['voice-ears', { ears: [{ peerId: 'ana', silenced: false, volume: 0.5 }] }]);
    page.told['voice-ears']({ payload: { ears: 'no list' } });
});

test('#1362 on, off and on again before it opens: the last press counts, and the page says what is true', async () => {
    const page = roomPage([{ peerId: 'ana', displayName: 'Ana' }]);
    page.api.setMuted(false);
    page.api.setMuted(true);
    page.api.setMuted(false);
    await settled();
    assert.equal(page.api.microphone().state, 'on');
    page.api.setMuted(true);
    page.log.closed = false;
    page.api.setMuted(false);
    page.api.setMuted(true);
    await settled();
    assert.equal(page.api.microphone().state, 'off');
});

test('#1362 removed, or with the session ended, the page lets go of the microphone', async () => {
    for (const end of ['kicked', 'sessionEnded']) {
        const page = roomPage([{ peerId: 'ana', displayName: 'Ana' }]);
        page.api.setMuted(false);
        await settled();
        Object.assign(page.room, { [end]: true, connectionStatus: 'ended' });
        page.changed();
        assert.deepEqual([page.api.microphone().state, page.log.closed], ['off', true], end);
    }
});

test('#367 nobody else in the room: an open microphone sends nothing', async () => {
    const page = roomPage();
    page.api.setMuted(false);
    await settled();
    for (let index = 0; index < 40; index++) { page.log.block(voiceBlock()); }
    assert.equal(page.frames().length, 0);
});

test('#367 the others sound one frame after another, at the volume this person chose, and are told while they speak', async () => {
    const page = roomPage([{ peerId: 'ana', displayName: 'Ana', microphone: 'on' }, { peerId: 'leo', displayName: 'Leo', microphone: 'prompt' }]);
    const encode = page.runtime.createVoiceEncoder();
    const say = (speaker, first) => page.arrives(speaker, encode(new Float32Array(960).fill(0.1), first));
    let changes = 0;
    const off = page.api.onChange(() => { changes++; });
    for (let index = 0; index < 5; index++) { say('ana', index === 0); }
    const at = page.played.map((frame) => frame.at);
    assert.ok(at[0] > 10.03 && at[0] < 10.1, `a short wait for the late ones (${at[0]})`);
    at.slice(1).forEach((time, index) => assert.ok(Math.abs(time - at[index] - 0.04) < 1e-9, 'no gap and no overlap'));
    const { speaking, muted, silenced, volume, prompting } = page.api.person('ana');
    assert.deepEqual([speaking, muted, silenced, volume, prompting], [true, false, false, 1, false]);
    assert.deepEqual([page.api.person('leo').prompting, page.api.person('leo').speaking], [true, false]);
    assert.equal(changes, 1, 'told once that Ana speaks, not once a frame');

    // The connection stalled: what comes late waits a little more, what comes too late at once is dropped.
    page.sound.currentTime = at[4] + 0.2;
    say('ana', false);
    assert.ok(page.played.at(-1).at - page.sound.currentTime > at[0] - 10, 'the buffer grew');
    const before = page.played.length;
    for (let index = 0; index < 40; index++) { say('ana', false); }
    assert.ok(page.played.length - before < 15, `it catches up instead of lagging for ever (${page.played.length - before} of 40)`);

    page.api.setVolume('ana', 1.5);
    say('leo', true);
    page.sound.currentTime += 5;
    say('ana', true);
    assert.equal(page.played.at(-1).volume, 1.5);
    page.api.setSilenced('ana', true);
    page.sound.currentTime += 5;
    say('ana', true);
    say('leo', true);
    assert.deepEqual(page.played.slice(-2).map((frame) => frame.volume), [0, 1], 'only Ana, only here');
    page.api.setVolume('ana', 9);
    assert.equal(page.api.person('ana').volume, 2);

    // She drops and comes back with another id: still silenced.
    page.room.participants = [{ peerId: 'me' }, { peerId: 'ana-2', displayName: 'Ana', microphone: 'on' }];
    page.changed();
    assert.equal(page.api.person('ana-2').silenced, true);
    assert.equal(page.api.person('ana').speaking, false);
    const last = page.played.length;
    say('ana', true);
    assert.equal(page.played.length, last, 'who is not in the room does not sound');
    off();
});

test('#1227 the light of the sign goes up and down in a third of a second, never at once', () => {
    const { nextSignLight } = voiceRuntime();
    let light = 0;
    for (let index = 0; index < 5; index++) { light = nextSignLight(light, 1, 16); }
    assert.ok(light > 0.2 && light < 0.3, String(light));
    assert.equal(nextSignLight(0.99, 1, 16), 1);
    assert.equal(nextSignLight(0.02, 0, 16), 0);
});

/** Somebody speaking, at 8 kHz: noise in the shape of syllables, never the same twice. */
function speech(seconds, seed) {
    let state = seed;
    const random = () => { state = (state * 16807) % 2147483647; return state / 2147483647 - 0.5; };
    const levels = speechLevels(Math.ceil(seconds * 8000 / 160), seed);
    let low = 0;
    return Float32Array.from({ length: seconds * 8000 }, (_, at) => { low += 0.5 * (random() - low); return low * 3 * levels[Math.floor(at / 160)] + random() * 0.002; });
}

/**
 * A person who speaks beside the loudspeakers of `near`, `far` being elsewhere: what each plays of them comes back
 * into their microphone a moment later, and is sent again, unless the two were put apart.
 */
function inOneRoom(runtime, { near = [], far = [], seconds = 20, gain = 0.9, repeats = 0 }) {
    const everybody = [...near, ...far];
    const page = { apart: [], found: [], cutAt: Infinity, apartEver: 0 };
    let now = 0;
    const room = runtime.createSameRoom({
        others: () => everybody,
        setApart: (ids) => { page.apart = plain(ids); page.apartEver += 1; page.cutAt = Math.min(page.cutAt, now); },
        onFound: (id) => page.found.push(id),
        now: () => now * 1000,
    });
    const said = speech(seconds, 77);
    const heard = new Float32Array(said.length);
    for (let from = 0; from + 160 <= said.length; from += 160) {
        now = from / 8000;
        let level = 0;
        for (let at = from; at < from + 160; at++) {
            let back = 0;
            near.forEach((id, index) => { if (!page.apart.includes(id)) { back += gain * (heard[at - 2400 - index * 500] || 0); } });
            heard[at] = Math.max(-1, Math.min(1, said[at] + back + (repeats ? repeats * (heard[at - 4000] || 0) : 0)));
            level += heard[at] ** 2;
        }
        room.hear(heard.slice(from, from + 160), Math.sqrt(level / 160) > 0.01);
    }
    return Object.assign(page, { room });
}

test('#1248 two devices in one real room are put apart before they howl, and nobody else is', () => {
    const runtime = voiceRuntime();
    const alone = inOneRoom(runtime, { far: ['ana', 'leo'] });
    assert.deepEqual([alone.found, alone.apartEver], [[], 0], 'everybody elsewhere: never put apart');
    const beside = inOneRoom(runtime, { near: ['ana'], gain: 1.3 });
    assert.deepEqual([beside.found, beside.apart], [['ana'], ['ana']]);
    assert.ok(beside.cutAt < 4, `in about two seconds of speech (${beside.cutAt})`);
    const several = inOneRoom(runtime, { near: ['leo'], far: ['ana', 'eva'], seconds: 30 });
    assert.deepEqual([several.found, several.apart], [['leo'], ['leo']], 'each is tried in turn');
    several.room.present(['ana', 'eva']);
    assert.deepEqual(several.apart, [], 'who leaves is forgotten');
    const music = inOneRoom(runtime, { far: ['ana'], repeats: 0.9 });
    assert.deepEqual([music.found, music.apart], [[], []], 'a sound that repeats itself with nobody sounding is not a device');
    assert.ok(music.apartEver >= 2, 'it was tried');
});

test('#1374 a sound that repeats and then silence: nobody is taken for being in this room', () => {
    const after = (then) => {
        const page = { apart: [], found: [] };
        const room = voiceRuntime().createSameRoom({ others: () => ['ana'], setApart: (ids) => { page.apart = plain(ids); page.tried ||= ids.length > 0; }, onFound: (id) => page.found.push(id), now: () => 0 });
        const heard = speech(12, 77);
        for (let at = 4000; at < heard.length; at++) { heard[at] += 0.9 * heard[at - 4000]; }
        for (let from = 0; from < heard.length && !page.tried; from += 160) { room.hear(heard.slice(from, from + 160), true); }
        assert.ok(page.tried);
        const said = speech(12, 5);
        for (let from = 0; from < said.length; from += 160) { room.hear(said.slice(from, from + 160).map((sample) => (then && from < 14400 ? sample : 0)), then && from < 14400); }
        return page;
    };
    assert.deepEqual([after(false).found, after(false).apart], [[], []]);
    assert.deepEqual(after(true).found, ['ana'], 'a short sentence that did not come back is enough');
});

test('#1248 people in one real room do not sound in each other, whichever of the two noticed', () => {
    const page = roomPage([{ peerId: 'ana', displayName: 'Ana', microphone: 'on' }]);
    const encode = page.runtime.createVoiceEncoder();
    const speak = () => { page.arrives('ana', encode(new Float32Array(960).fill(0.2), true)); page.sound.currentTime += 1; return page.played.at(-1).volume; };
    assert.equal(speak(), 1);
    page.room.participants[1].apart = ['me'];
    page.changed();
    assert.deepEqual([speak(), page.api.person('ana').sameRoom, page.api.person('ana').silenced], [0, true, false]);
    page.room.participants[1].apart = [];
    page.room.participants[0].apart = ['ana'];
    page.changed();
    assert.equal(speak(), 0);
    page.room.participants[0].apart = [];
    page.changed();
    assert.deepEqual([speak(), page.api.person('ana').sameRoom], [1, false]);
});

test('#1300 a call on the phone takes the sound of the page: the voices and the microphone come back with it', async () => {
    const page = roomPage([{ peerId: 'ana', displayName: 'Ana' }]);
    const encode = page.runtime.createVoiceEncoder();
    const speaks = () => page.arrives('ana', encode(new Float32Array(960).fill(0.2), false));
    page.changed();
    page.api.setMuted(false);
    await settled();
    speaks();
    assert.equal(page.played.length, 1);
    page.contexts.forEach((context) => { context.state = 'interrupted'; });
    speaks();
    assert.deepEqual([page.played.length, page.blocked], [1, [true]], 'nothing is kept for later, and the page says so');
    page.voice.back();
    await settled();
    assert.deepEqual(page.contexts.map((context) => context.state), ['running', 'running'], 'the microphone and the voices');
    speaks();
    assert.deepEqual([page.played.length, page.blocked], [2, [true, false]]);
    // The browser gives it back by itself: the hint goes away too.
    page.contexts.forEach((context) => { context.state = 'interrupted'; });
    speaks();
    page.contexts.forEach((context) => { context.state = 'running'; });
    speaks();
    assert.deepEqual(page.blocked, [true, false, true, false]);
});

test('#1300 a page that has played nothing opens no sound by being shown', () => {
    const page = roomPage([{ peerId: 'ana', displayName: 'Ana' }]);
    page.voice.back();
    assert.equal(page.contexts.length, 0);
});
