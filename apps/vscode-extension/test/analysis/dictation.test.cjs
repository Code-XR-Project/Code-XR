/**
 * #951 dictation: the client session (status, consent and download, live
 * partials, final insert, discard, timeouts, stale answers), the text
 * insertion and language rules, the WAV decoder and the recorded-audio source,
 * and the host routing through the scene's own speech handlers with a fake
 * transcriber, end to end: a recorded WAV through the session, the bridge,
 * prepareSpeechAudio and cleanTranscript.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const session = require(path.join(projectRoot, 'out', 'core', 'voice', 'dictationSession.js'));
const text = require(path.join(projectRoot, 'out', 'core', 'voice', 'dictationText.js'));
const capture = require(path.join(projectRoot, 'out', 'core', 'voice', 'dictationCapture.js'));
const host = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'dictationHost.js'));
const protocol = require(path.join(projectRoot, 'out', 'core', 'voice', 'speechProtocol.js'));
const bridge = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'voiceSpeechBridge.js'));

const MODEL = { label: 'Whisper small (multilingual)', megabytes: 250, source: 'huggingface.co/onnx-community/whisper-small' };

/** Timers run by hand. */
function manualTimers() {
    let next = 1;
    const pending = new Map();
    return {
        set(callback, ms) { const id = next++; pending.set(id, { callback, ms }); return id; },
        clear(id) { pending.delete(id); },
        fire(ms) {
            for (const [id, entry] of [...pending]) {
                if (entry.ms === ms) { pending.delete(id); entry.callback(); }
            }
        },
        count() { return pending.size; },
    };
}

function fakeTransport() {
    const sent = [];
    const listeners = new Set();
    return {
        sent,
        send(message) { sent.push(message); },
        onMessage(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        reply(type, payload) { [...listeners].forEach((listener) => listener({ type, payload })); },
        listeners,
        last(type) { return [...sent].reverse().find((message) => message.type === type); },
    };
}

function fakeAudio(samples = speech(1.5)) {
    const audio = {
        started: 0, aborted: 0, onPiece: null, fail: null,
        start(onPiece) { audio.started++; audio.onPiece = onPiece; return audio.fail ? Promise.reject(audio.fail) : Promise.resolve(); },
        stop() { return samples; },
        abort() { audio.aborted++; },
    };
    return audio;
}

/** A voiced signal (harmonics under a syllable envelope), 16 kHz. */
function speech(seconds, rate = 16000) {
    return Float32Array.from({ length: Math.round(seconds * rate) }, (_, index) => {
        const time = index / rate;
        const envelope = 0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * time);
        return 0.3 * envelope * (Math.sin(2 * Math.PI * 180 * time) + 0.5 * Math.sin(2 * Math.PI * 360 * time));
    });
}

function makeSession(overrides = {}) {
    const transport = overrides.transport ?? fakeTransport();
    const audio = overrides.audio ?? fakeAudio();
    const timers = overrides.timers ?? manualTimers();
    const changes = [];
    const texts = [];
    let id = 0;
    const dictation = session.createDictationSession({
        transport, audio, timers,
        lang: () => overrides.lang ?? 'es',
        onChange: (snapshot) => changes.push(snapshot),
        onText: (text) => texts.push(text),
        newId: (prefix) => `${prefix}-${++id}`,
    });
    return { dictation, transport, audio, timers, changes, texts };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('start asks the model status; ready records, pieces go out as live partial messages', async () => {
    const { dictation, transport, audio } = makeSession();
    dictation.start();
    assert.equal(dictation.snapshot.phase, 'checking');
    const status = transport.last(protocol.VOICE_SPEECH_MESSAGE);
    assert.deepEqual(status.payload, { requestId: 'ds-1', action: 'status' });
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'ready', model: MODEL });
    assert.equal(dictation.snapshot.phase, 'recording');
    assert.equal(audio.started, 1);
    await flush();
    audio.onPiece(speech(0.8));
    audio.onPiece(speech(0.8));
    const pieces = transport.sent.filter((message) => message.type === protocol.VOICE_TRANSCRIBE_PARTIAL_MESSAGE);
    assert.deepEqual(pieces.map((piece) => piece.payload.seq), [0, 1]);
    assert.equal(pieces[0].payload.lang, 'es');
    assert.ok(protocol.parsePartialPiece(pieces[0].payload), 'a piece the host protocol accepts');
});

test('partials show while recording, only for this recording; stop inserts the final text', async () => {
    const { dictation, transport, texts } = makeSession();
    dictation.start();
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'ready', model: MODEL });
    transport.reply(protocol.VOICE_TRANSCRIBE_PARTIAL_RESULT_MESSAGE, { requestId: 'dp-2', text: 'Añade un test' });
    assert.equal(dictation.snapshot.partial, 'Añade un test');
    transport.reply(protocol.VOICE_TRANSCRIBE_PARTIAL_RESULT_MESSAGE, { requestId: 'other', text: 'otra cosa' });
    assert.equal(dictation.snapshot.partial, 'Añade un test');
    dictation.toggle();
    assert.equal(dictation.snapshot.phase, 'transcribing');
    const chunks = transport.sent.filter((message) => message.type === protocol.VOICE_TRANSCRIBE_MESSAGE);
    assert.equal(chunks.length, 1);
    assert.ok(protocol.parseTranscribeChunk(chunks[0].payload));
    // A partial after release is ignored.
    transport.reply(protocol.VOICE_TRANSCRIBE_PARTIAL_RESULT_MESSAGE, { requestId: 'dp-2', text: 'tarde' });
    assert.equal(dictation.snapshot.partial, 'Añade un test');
    transport.reply(protocol.VOICE_TRANSCRIBE_RESULT_MESSAGE, { requestId: chunks[0].payload.requestId, ok: true, text: 'Añade un test para el parser.' });
    assert.deepEqual(texts, ['Añade un test para el parser.']);
    assert.equal(dictation.snapshot.phase, 'idle');
    assert.equal(dictation.snapshot.problem, null);
});

test('Esc discards: the recording is dropped and a late answer inserts nothing', async () => {
    const { dictation, transport, audio, texts } = makeSession();
    dictation.start();
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'ready', model: MODEL });
    dictation.discard();
    assert.equal(audio.aborted, 1);
    assert.equal(dictation.snapshot.phase, 'idle');
    assert.equal(transport.sent.filter((message) => message.type === protocol.VOICE_TRANSCRIBE_MESSAGE).length, 0);

    dictation.start();
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-3', state: 'ready', model: MODEL });
    dictation.stop();
    const requestId = transport.last(protocol.VOICE_TRANSCRIBE_MESSAGE).payload.requestId;
    dictation.discard();
    transport.reply(protocol.VOICE_TRANSCRIBE_RESULT_MESSAGE, { requestId, ok: true, text: 'no' });
    assert.deepEqual(texts, []);
});

test('model missing: needs-model with the model card; accepting downloads with progress, then the next start records', () => {
    const { dictation, transport } = makeSession();
    dictation.start();
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'absent', model: MODEL });
    assert.equal(dictation.snapshot.phase, 'needs-model');
    assert.deepEqual(dictation.snapshot.model, MODEL);
    assert.equal(transport.sent.filter((message) => message.payload.action === 'download').length, 0, 'nothing is downloaded before consent');
    dictation.acceptDownload();
    assert.deepEqual(transport.last(protocol.VOICE_SPEECH_MESSAGE).payload, { requestId: 'dd-2', action: 'download' });
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'dd-2', state: 'downloading', received: 50e6, total: 250e6, model: MODEL });
    assert.deepEqual(dictation.snapshot.download, { received: 50e6, total: 250e6 });
    dictation.discard();
    assert.equal(dictation.snapshot.phase, 'downloading', 'Esc does not cancel a download');
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'dd-2', state: 'ready', model: MODEL });
    assert.equal(dictation.snapshot.phase, 'idle');
    assert.equal(dictation.snapshot.modelJustReady, true);
});

test('a failed download goes back to the card with the reason; Esc closes the card', () => {
    const { dictation, transport } = makeSession();
    dictation.start();
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'absent', model: MODEL });
    dictation.acceptDownload();
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'dd-2', state: 'failed', detail: 'HTTP 403', model: MODEL });
    assert.equal(dictation.snapshot.phase, 'needs-model');
    assert.equal(dictation.snapshot.problem, 'download-failed');
    assert.equal(dictation.snapshot.detail, 'HTTP 403');
    dictation.discard();
    assert.equal(dictation.snapshot.phase, 'idle');
});

test('errors: no host answer, engine unavailable, microphone refused, too short, empty, timeout', async () => {
    let run = makeSession();
    run.dictation.start();
    run.timers.fire(session.DICTATION_STATUS_TIMEOUT_MS);
    assert.equal(run.dictation.snapshot.problem, 'no-connection');

    run = makeSession();
    run.dictation.start();
    run.transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'unavailable', detail: 'no engine' });
    assert.equal(run.dictation.snapshot.problem, 'unavailable');

    const refused = fakeAudio();
    refused.fail = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    run = makeSession({ audio: refused });
    run.dictation.start();
    run.transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'ready' });
    await flush();
    assert.equal(run.dictation.snapshot.problem, 'not-allowed');
    assert.equal(run.dictation.snapshot.phase, 'idle');

    run = makeSession({ audio: fakeAudio(speech(0.1)) });
    run.dictation.start();
    run.transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'ready' });
    run.dictation.stop();
    assert.equal(run.dictation.snapshot.problem, 'no-speech');

    run = makeSession();
    run.dictation.start();
    run.transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'ready' });
    run.dictation.stop();
    run.transport.reply(protocol.VOICE_TRANSCRIBE_RESULT_MESSAGE, { requestId: run.transport.last(protocol.VOICE_TRANSCRIBE_MESSAGE).payload.requestId, ok: false, reason: 'empty' });
    assert.equal(run.dictation.snapshot.problem, 'no-speech');

    run = makeSession();
    run.dictation.start();
    run.transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'ready' });
    run.dictation.stop();
    run.timers.fire(session.DICTATION_RESULT_TIMEOUT_MS);
    assert.equal(run.dictation.snapshot.problem, 'timeout');
});

test('the 30-second limit stops the recording by itself; dispose unsubscribes', async () => {
    const { dictation, transport, timers } = makeSession();
    dictation.start();
    transport.reply(protocol.VOICE_SPEECH_STATUS_MESSAGE, { requestId: 'ds-1', state: 'ready' });
    await flush();
    timers.fire(protocol.SPEECH_MAX_SECONDS * 1000);
    assert.equal(dictation.snapshot.phase, 'transcribing');
    dictation.dispose();
    assert.equal(transport.listeners.size, 0);
});

test('insertDictatedText: at the caret or over the selection, with spaces only where words would touch', () => {
    assert.deepEqual(text.insertDictatedText('', 0, 0, ' Hola. '), { value: 'Hola.', caret: 5 });
    assert.deepEqual(text.insertDictatedText('Fix the bug', 11, 11, 'in the parser.'), { value: 'Fix the bug in the parser.', caret: 26 });
    assert.deepEqual(text.insertDictatedText('Fix  now', 4, 4, 'it'), { value: 'Fix it now', caret: 6 });
    assert.deepEqual(text.insertDictatedText('Fix X.', 4, 5, 'the parser'), { value: 'Fix the parser.', caret: 14 });
    assert.deepEqual(text.insertDictatedText('a\n', 2, 2, 'b'), { value: 'a\nb', caret: 3 });
    assert.deepEqual(text.insertDictatedText('abc', 1, 1, '   '), { value: 'abc', caret: 1 });
});

test('dictationLanguage: the setting, else the interface language', () => {
    assert.equal(text.dictationLanguage('auto', 'es-ES'), 'es');
    assert.equal(text.dictationLanguage('auto', 'en'), 'en');
    assert.equal(text.dictationLanguage(undefined, 'es'), 'es');
    assert.equal(text.dictationLanguage('en', 'es'), 'en');
    assert.equal(text.dictationLanguage('es', 'en-GB'), 'es');
});

test('bytesToBase64 matches Node for every tail length; pcmChunks cuts three-second chunks', () => {
    for (let length = 0; length < 8; length++) {
        const bytes = Uint8Array.from({ length }, (_, index) => (index * 97 + 13) & 255);
        assert.equal(text.bytesToBase64(bytes), Buffer.from(bytes).toString('base64'));
    }
    const chunks = text.pcmChunks(new Float32Array(16000 * 7));
    assert.equal(chunks.length, 3);
    chunks.forEach((chunk) => assert.ok(chunk.length <= Math.ceil(protocol.SPEECH_CHUNK_BYTES / 3) * 4));
});

function wav({ rate = 44100, channels = 2, bits = 16, format = 1, samples }) {
    const width = bits / 8;
    const data = Buffer.alloc(samples.length * channels * width);
    samples.forEach((value, frame) => {
        for (let channel = 0; channel < channels; channel++) {
            const at = (frame * channels + channel) * width;
            if (format === 3) { data.writeFloatLE(value, at); } else if (bits === 16) { data.writeInt16LE(Math.round(value * 32767), at); } else if (bits === 8) { data.writeUInt8(Math.round(value * 127 + 128), at); }
        }
    });
    const header = Buffer.alloc(44);
    header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
    header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(format, 20); header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * channels * width, 28); header.writeUInt16LE(channels * width, 32); header.writeUInt16LE(bits, 34);
    header.write('data', 36); header.writeUInt32LE(data.length, 40);
    return new Uint8Array(Buffer.concat([header, data]));
}

test('decodeWav: 16-bit stereo, 8-bit, float, and junk refused', () => {
    const samples = [0, 0.5, -0.5, 0.25];
    const decoded = capture.decodeWav(wav({ samples }));
    assert.equal(decoded.rate, 44100);
    assert.equal(decoded.samples.length, 4);
    decoded.samples.forEach((value, index) => assert.ok(Math.abs(value - samples[index]) < 1e-3));
    assert.ok(Math.abs(capture.decodeWav(wav({ samples, bits: 8, channels: 1 })).samples[1] - 0.5) < 0.01);
    assert.ok(Math.abs(capture.decodeWav(wav({ samples, bits: 32, format: 3, channels: 1 })).samples[2] + 0.5) < 1e-6);
    assert.equal(capture.decodeWav(new Uint8Array([1, 2, 3])), null);
    assert.equal(capture.decodeWav(wav({ samples, bits: 12 })), null);
});

test('createRecordedAudio plays pieces in real time and stop returns what was heard', async () => {
    const timers = manualTimers();
    let clock = 0;
    const audio = capture.createRecordedAudio(speech(2), timers, () => clock);
    const pieces = [];
    await audio.start((piece) => pieces.push(piece.length));
    clock = 800; timers.fire(800);
    clock = 1600; timers.fire(800);
    assert.deepEqual(pieces, [12800, 12800]);
    clock = 1700;
    assert.equal(audio.stop().length, 27200);
    assert.equal(timers.count(), 0);
});

test('createMicrophoneAudio: getUserMedia, 48 kHz blocks downsampled to 16 kHz, a piece every 0.8 s, tracks stopped', async () => {
    let processor = null;
    let stopped = 0;
    class FakeContext {
        constructor() { this.sampleRate = 48000; this.destination = {}; }
        createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
        createScriptProcessor() { processor = { onaudioprocess: null, connect() {}, disconnect() {} }; return processor; }
        resume() {}
        close() {}
    }
    const page = { navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { stopped++; } }] }) } }, AudioContext: FakeContext };
    assert.equal(capture.canRecordAudio(page), true);
    assert.equal(capture.canRecordAudio({ navigator: {} }), false);
    const audio = capture.createMicrophoneAudio(page);
    const pieces = [];
    await audio.start((piece) => pieces.push(piece.length));
    const block = new Float32Array(4096).fill(0.1);
    for (let index = 0; index < 10; index++) { processor.onaudioprocess({ inputBuffer: { getChannelData: () => block } }); }
    assert.equal(pieces.length, 1, '40,960 samples at 48 kHz is one 0.8 s piece');
    const all = audio.stop();
    assert.equal(all.length, Math.floor(40960 / 3));
    assert.equal(stopped, 1);
});

test('the host routes dictation to the scene speech handlers: end to end with a recorded WAV and a fake transcriber', async () => {
    bridge.resetVoiceSpeechBridgeForTests();
    const heard = [];
    const service = {
        status: () => ({ state: 'ready', model: MODEL }),
        download: async () => ({ state: 'ready', model: MODEL }),
        warm() { heard.push('warm'); },
        transcribe: async (samples, lang) => {
            heard.push({ seconds: samples.length / 16000, lang, peak: Math.max(...samples.map(Math.abs)) });
            return ' (música) Añade un test para el parser. Subtítulos realizados por la comunidad de Amara.org';
        },
    };
    const toPage = new Set();
    const page = { id: 'window-1', send: (message) => toPage.forEach((listener) => listener(message)) };
    const transport = {
        send: (message) => { void host.handleDictationMessage(page, message, () => service); },
        onMessage: (listener) => { toPage.add(listener); return () => toPage.delete(listener); },
    };
    // A 44.1 kHz stereo WAV, decoded and downsampled as the IDE's acceptance feed does.
    const file = capture.decodeWav(wav({ samples: Array.from(speech(2, 44100)), rate: 44100 }));
    const samples = protocol.downsampleTo16k(file.samples, file.rate);
    const texts = [];
    const changes = [];
    const dictation = session.createDictationSession({
        transport,
        audio: { start: async (onPiece) => { onPiece(samples.slice(0, 12800)); }, stop: () => samples, abort() {} },
        lang: () => 'es',
        onChange: (snapshot) => changes.push(snapshot),
        onText: (text) => texts.push(text),
    });
    dictation.start();
    await flush();
    assert.equal(dictation.snapshot.phase, 'recording');
    await flush();
    assert.equal(dictation.snapshot.partial, 'Añade un test para el parser.', 'the live partial is cleaned like the final');
    dictation.stop();
    for (let index = 0; index < 5 && texts.length === 0; index++) { await flush(); }
    assert.deepEqual(texts, ['Añade un test para el parser.']);
    assert.ok(heard.includes('warm'), 'the status request warms the engine');
    const final = heard.filter((entry) => typeof entry === 'object').at(-1);
    assert.equal(final.lang, 'es');
    assert.ok(final.peak > 0.85, 'prepareSpeechAudio normalised the audio');
    assert.equal(await host.handleDictationMessage(page, { type: 'voice-interpret', payload: {} }, () => service), false);
    assert.equal(await host.handleDictationMessage(page, null, () => service), false);
    dictation.dispose();
});
