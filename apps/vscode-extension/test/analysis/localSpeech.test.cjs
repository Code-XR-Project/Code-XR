/**
 * #687 local speech-to-text: the audio encoding (scene and host agree on
 * 16 kHz mono 16-bit PCM in 3-second chunks), the protocol's validation, the
 * host service (model download only when asked, progress, cache, offline
 * transcription through the engine bundle) with a fake fetch and a fake
 * engine, the room handlers' rules, and the scene's local listener with a fake
 * microphone and a fake host.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const protocol = require(path.join(projectRoot, 'out', 'core', 'voice', 'speechProtocol.js'));
const localSpeech = require(path.join(projectRoot, 'out', 'core', 'voice', 'localSpeech.js'));
const bridge = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'voiceSpeechBridge.js'));
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

function browserRuntime(globals = {}) {
    const sandbox = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, btoa: (text) => Buffer.from(text, 'binary').toString('base64'), ...globals };
    sandbox.window = sandbox;
    vm.runInNewContext(readAssembledRuntime('voice', 'codexrVoiceRuntime.js'), sandbox);
    sandbox.CodeXRVoiceRuntime.sandbox = sandbox;
    return sandbox.CodeXRVoiceRuntime;
}

function tempDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-speech-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function tone(length, rate = 48000) {
    return Float32Array.from({ length }, (_, index) => 0.5 * Math.sin((2 * Math.PI * 440 * index) / rate));
}

test('PCM: 16-bit little-endian round trip, clamped, and an odd byte count refused', () => {
    const samples = Float32Array.from([0, 0.5, -0.5, 1, -1, 2, -2]);
    const bytes = protocol.float32ToPcm16(samples);
    assert.equal(bytes.length, 14);
    assert.deepEqual(Array.from(bytes.slice(0, 4)), [0, 0, 0x00, 0x40]);
    const back = protocol.pcm16ToFloat32(bytes);
    assert.ok(Math.abs(back[1] - 0.5) < 1e-4 && Math.abs(back[2] + 0.5) < 1e-4);
    assert.ok(back[5] <= 1 && back[6] === -1, 'out-of-range samples are clamped');
    assert.equal(protocol.pcm16ToFloat32(new Uint8Array(3)), null);
});

function amplitude(samples, from = 200, to = samples.length - 200) {
    let peak = 0;
    for (let at = from; at < to; at++) { peak = Math.max(peak, Math.abs(samples[at])); }
    return peak;
}

function sine(frequency, length, rate, gain = 0.5) {
    return Float32Array.from({ length }, (_, index) => gain * Math.sin((2 * Math.PI * frequency * index) / rate));
}

test('downsampling to 16 kHz: length, speech kept, the band above 8 kHz filtered out, and the scene does exactly what the host does', () => {
    const input = tone(48000);
    const host = protocol.downsampleTo16k(input, 48000);
    assert.equal(host.length, 16000);
    assert.ok(Math.abs(amplitude(host) - 0.5) < 0.02, `a 440 Hz tone keeps its level (${amplitude(host)})`);
    // #692: what the box filter folded back over the speech band.
    assert.ok(amplitude(protocol.downsampleTo16k(sine(12000, 48000, 48000), 48000)) < 0.02, '12 kHz is gone at 48 kHz');
    assert.ok(amplitude(protocol.downsampleTo16k(sine(10000, 44100, 44100), 44100)) < 0.03, '10 kHz is gone at 44.1 kHz');
    assert.ok(amplitude(protocol.downsampleTo16k(sine(3000, 48000, 48000), 48000)) > 0.45, '3 kHz (consonants) is kept');
    assert.equal(protocol.downsampleTo16k(Float32Array.from([1, 2]), 16000).length, 2, '16 kHz input is kept');
    const odd = protocol.downsampleTo16k(tone(44100, 44100), 44100);
    assert.equal(odd.length, 16000);

    const runtime = browserRuntime();
    const scene = runtime.__testing.downsampleTo16k(input, 48000);
    assert.deepEqual(Array.from(scene), Array.from(host));
    assert.deepEqual(Array.from(runtime.__testing.downsampleTo16k(tone(44100, 44100), 44100)), Array.from(odd));
    assert.deepEqual(Array.from(runtime.__testing.encodePcm16(host)), Array.from(protocol.float32ToPcm16(host)));
});

test('#692 speech preparation: silence cut with a margin, quiet speech raised, noise not blown up, no speech is null', () => {
    const rate = protocol.SPEECH_SAMPLE_RATE;
    const noise = (length, gain) => Float32Array.from({ length }, (_, index) => gain * Math.sin(index * 12.9898) * Math.sin(index * 0.37));
    // One second of near silence, 1.5 s of quiet speech-like tone, two seconds of near silence.
    const quiet = sine(300, rate * 1.5, rate, 0.1);
    const clip = new Float32Array(rate * 4.5);
    clip.set(noise(clip.length, 0.001));
    for (let at = 0; at < quiet.length; at++) { clip[rate + at] += quiet[at]; }
    const prepared = protocol.prepareSpeechAudio(clip);
    assert.ok(prepared, 'speech is found');
    const seconds = prepared.length / rate;
    assert.ok(seconds > 1.9 && seconds < 2.3, `1.5 s of speech plus the margins, not 4.5 s (${seconds})`);
    assert.ok(Math.abs(amplitude(prepared, 0, prepared.length) - 0.9) < 0.01, 'the peak is brought to 0.9');

    assert.equal(protocol.prepareSpeechAudio(new Float32Array(rate * 2)), null, 'digital silence');
    assert.equal(protocol.prepareSpeechAudio(noise(rate * 2, 0.002)), null, 'room hiss');
    assert.equal(protocol.prepareSpeechAudio(new Float32Array(100)), null, 'shorter than a frame');
    const click = new Float32Array(rate);
    click.set(sine(1000, 800, rate, 0.8), 4000);
    assert.equal(protocol.prepareSpeechAudio(click), null, 'a 50 ms click is not speech');

    // Very quiet speech is raised at most 12x.
    const faint = protocol.prepareSpeechAudio(sine(300, rate, rate, 0.01));
    assert.ok(faint && Math.abs(amplitude(faint, 0, faint.length) - 0.12) < 0.01);
    assert.equal(protocol.maxTranscriptTokens(rate * 2), 40);
    assert.equal(protocol.maxTranscriptTokens(rate * 30), 224);
});

test('#692 transcript cleaning: Whisper\'s sign-offs over silence, decoding loops and noise-only answers', () => {
    const cases = [
        ['  [Música]  Muestra el grafo\nde dependencias. ', 'Muestra el grafo de dependencias.'],
        ['Subtítulos realizados por la comunidad de Amara.org', ''],
        ['Muestra el grafo. Subtítulos realizados por la comunidad de Amara.org', 'Muestra el grafo.'],
        ['¡Gracias por ver el video!', ''],
        ['Gracias.', ''],
        [' you', ''],
        ['Thank you for watching.', ''],
        ['...', ''],
        ['\u266A \u266A \u266A', ''],
        ['pon pon pon pon pon el mapa de calor', 'pon el mapa de calor'],
        ['Abre el análisis de agentes de agentes de agentes de agentes.', 'Abre el análisis de agentes.'],
        ['Pon la velocidad a dos, por favor.', 'Pon la velocidad a dos, por favor.'],
        ['muy muy bien', 'muy muy bien'],
    ];
    for (const [raw, clean] of cases) {
        assert.equal(protocol.cleanTranscript(raw), clean, raw);
    }
});

test('the scene chunks 30 seconds into ten room messages the host accepts, each under the room limit', () => {
    const runtime = browserRuntime();
    const bytes = runtime.__testing.encodePcm16(new Float32Array(protocol.SPEECH_SAMPLE_RATE * 30));
    const chunks = Array.from(runtime.__testing.chunkPcm(bytes));
    assert.equal(chunks.length, protocol.SPEECH_MAX_CHUNKS);
    for (const [index, pcm] of chunks.entries()) {
        const parsed = protocol.parseTranscribeChunk({ requestId: 'vt-1', lang: 'es', index, total: chunks.length, pcm });
        assert.ok(parsed, `chunk ${index} is valid`);
        assert.ok(JSON.stringify({ type: 'voice-transcribe', payload: parsed }).length < 256 * 1024);
    }
});

test('protocol validation: ids, languages, indexes, base64 and size', () => {
    const pcm = Buffer.from([1, 2, 3, 4]).toString('base64');
    const good = { requestId: 'vt-1', lang: 'en', index: 0, total: 1, pcm };
    assert.ok(protocol.parseTranscribeChunk(good));
    for (const bad of [
        null, [], { ...good, requestId: 'a b' }, { ...good, requestId: 'x'.repeat(65) }, { ...good, lang: 'fr' },
        { ...good, index: 1 }, { ...good, index: -1 }, { ...good, total: 11 }, { ...good, index: 0.5 },
        { ...good, pcm: '' }, { ...good, pcm: 'not base64!' }, { ...good, pcm: 'A'.repeat(128004) },
    ]) {
        assert.equal(protocol.parseTranscribeChunk(bad), null, JSON.stringify(bad)?.slice(0, 80));
    }
    assert.deepEqual(protocol.parseSpeechRequest({ requestId: 'vs-1', action: 'download' }), { requestId: 'vs-1', action: 'download', model: 'fast' });
    // #1164: the accurate model is named; anything else is the fast one (a scene from before the choice).
    assert.deepEqual(protocol.parseSpeechRequest({ requestId: 'vs-2', action: 'status', model: 'accurate' }), { requestId: 'vs-2', action: 'status', model: 'accurate' });
    assert.equal(protocol.parseSpeechRequest({ requestId: 'vs-3', action: 'status', model: 'huge' }).model, 'fast');
    assert.equal(protocol.parseSpeechRequest({ requestId: 'vs-1', action: 'delete' }), null);
    assert.equal(protocol.cleanTranscript(42), '');
    assert.match(protocol.speechModelUrl('onnx/encoder_model_quantized.onnx'), /^https:\/\/huggingface\.co\/onnx-community\/whisper-small\/resolve\/main\/onnx\/encoder_model_quantized\.onnx$/);
});

function fakeFetch(calls, { failOn } = {}) {
    return async (url) => {
        calls.push(url);
        if (failOn && url.endsWith(failOn)) {
            return new Response('nope', { status: 404 });
        }
        const body = url.endsWith('.json') ? JSON.stringify({ file: path.basename(url) }) : 'x'.repeat(5000);
        return new Response(body, { status: 200 });
    };
}

function withEngineDir(t) {
    const engineDir = tempDir(t);
    fs.writeFileSync(path.join(engineDir, localSpeech.SPEECH_ENGINE_FILE), '// fake engine');
    return engineDir;
}

test('the host service: unavailable without the engine, absent until asked, then a consented download with progress', async (t) => {
    const calls = [];
    const modelRoot = tempDir(t);
    const missing = localSpeech.createLocalSpeechService({ engineDir: tempDir(t), modelRoot, fetchImpl: fakeFetch(calls) });
    assert.equal(missing.status().state, 'unavailable');
    assert.equal((await missing.download()).state, 'unavailable', 'nothing to download for');

    const service = localSpeech.createLocalSpeechService({ engineDir: withEngineDir(t), modelRoot, fetchImpl: fakeFetch(calls) });
    const absent = service.status();
    assert.equal(absent.state, 'absent');
    assert.deepEqual(absent.model, { label: 'Whisper small (multilingual)', megabytes: 250, source: 'huggingface.co/onnx-community/whisper-small' });
    assert.equal(calls.length, 0, 'asking for the status touches no network');

    // #692: the whisper-base an earlier build downloaded is deleted once small is in place.
    const oldBase = path.join(modelRoot, 'onnx-community', 'whisper-base');
    fs.mkdirSync(path.join(oldBase, 'onnx'), { recursive: true });
    fs.writeFileSync(path.join(oldBase, 'onnx', 'encoder_model_quantized.onnx'), 'old');

    const progress = [];
    const first = service.download((status) => progress.push(status.state));
    const second = service.download();
    assert.equal(service.status().state, 'downloading');
    const done = await first;
    assert.equal(await second, done, 'one download at a time');
    assert.equal(done.state, 'ready');
    assert.equal(calls.length, protocol.SPEECH_MODEL.files.length);
    assert.ok(calls.every((url) => url.startsWith('https://huggingface.co/onnx-community/whisper-small/resolve/main/')));
    const dir = localSpeech.speechModelDir(modelRoot);
    for (const file of protocol.SPEECH_MODEL.files) {
        assert.ok(fs.existsSync(path.join(dir, file)), file);
    }
    assert.ok(!fs.existsSync(`${dir}.partial`));
    assert.ok(!fs.existsSync(oldBase), 'the superseded model is removed');
    assert.ok(progress.every((state) => state === 'downloading'));
    assert.equal((await service.download()).state, 'ready', 'a second download is a no-op');
    assert.equal(calls.length, protocol.SPEECH_MODEL.files.length);
});

test('a failed download says why, leaves nothing half-written and can be retried', async (t) => {
    const calls = [];
    const modelRoot = tempDir(t);
    const service = localSpeech.createLocalSpeechService({ engineDir: withEngineDir(t), modelRoot, fetchImpl: fakeFetch(calls, { failOn: 'tokenizer.json' }) });
    const failed = await service.download();
    assert.equal(failed.state, 'failed');
    assert.match(failed.detail, /HTTP 404/);
    assert.ok(!fs.existsSync(`${localSpeech.speechModelDir(modelRoot)}.partial`));
    assert.ok(!fs.existsSync(localSpeech.speechModelDir(modelRoot)));
});

test('transcription: only with the model, through the engine bundle, one at a time', async (t) => {
    const modelRoot = tempDir(t);
    const engineDir = withEngineDir(t);
    const seen = [];
    let created = 0;
    const loadEngine = (file) => {
        assert.equal(file, path.join(engineDir, 'whisperEngine.js'));
        return {
            async createTranscriber(options) {
                created++;
                assert.deepEqual(options, { modelRoot, modelId: 'onnx-community/whisper-small', dtype: 'q8', threads: Math.max(1, Math.min(4, (os.cpus().length || 2) - 1)) });
                return { async transcribe(audio, lang) { seen.push([audio.length, lang]); return lang === 'es' ? ' Muestra el grafo.' : 'show the graph'; } };
            },
        };
    };
    const service = localSpeech.createLocalSpeechService({ engineDir, modelRoot, fetchImpl: fakeFetch([]), loadEngine });
    await assert.rejects(service.transcribe(new Float32Array(10), 'es'), /absent/);
    await service.download();
    const results = await Promise.all([service.transcribe(new Float32Array(16000), 'es'), service.transcribe(new Float32Array(8000), 'en')]);
    assert.deepEqual(results, [' Muestra el grafo.', 'show the graph']);
    // #692: the download warms the engine with a second of silence before the first real transcription.
    assert.deepEqual(seen, [[16000, 'en'], [16000, 'es'], [8000, 'en']]);
    assert.equal(created, 1, 'the engine loads once');
    service.warm();
    await service.transcribe(new Float32Array(4000), 'es');
    assert.equal(seen.length, 4, 'warm is a no-op once warm');
});

test('#1164 two models: accurate (large-v3-turbo q4, pinned) and fast (small), each in its own folder, both kept', async (t) => {
    const accurate = protocol.SPEECH_MODELS.accurate;
    assert.equal(protocol.SPEECH_MODELS.fast, protocol.SPEECH_MODEL, 'small stays the fast one');
    assert.equal(accurate.id, 'onnx-community/whisper-large-v3-turbo');
    assert.match(accurate.revision, /^[0-9a-f]{40}$/, 'pinned to a commit');
    assert.equal(accurate.dtype, 'q4');
    assert.ok(accurate.files.includes('onnx/encoder_model_q4.onnx') && accurate.files.includes('onnx/decoder_model_merged_q4.onnx'));
    assert.equal(protocol.speechModelUrl('config.json', accurate), `https://huggingface.co/onnx-community/whisper-large-v3-turbo/resolve/${accurate.revision}/config.json`);

    const calls = [];
    const modelRoot = tempDir(t);
    const engineDir = withEngineDir(t);
    const fast = localSpeech.createLocalSpeechService({ engineDir, modelRoot, fetchImpl: fakeFetch(calls) });
    await fast.download();
    const options = [];
    const released = [];
    const loadEngine = () => ({
        async createTranscriber(given) {
            options.push(given);
            return { async transcribe() { return 'hola'; }, async release() { released.push(given.modelId); } };
        },
    });
    const precise = localSpeech.createLocalSpeechService({ engineDir, modelRoot, fetchImpl: fakeFetch(calls), loadEngine, model: accurate });
    assert.equal(precise.status().state, 'absent', 'small being there does not make the accurate one ready');
    assert.equal(precise.status().model.megabytes, 760);
    calls.length = 0;
    assert.equal((await precise.download()).state, 'ready');
    assert.ok(calls.every((url) => url.includes('/whisper-large-v3-turbo/resolve/')));
    assert.equal(fast.status().state, 'ready', 'downloading the accurate model keeps small');
    assert.ok(fs.existsSync(localSpeech.speechModelDir(modelRoot, accurate)));
    assert.equal(await precise.transcribe(new Float32Array(16000), 'es'), 'hola');
    assert.deepEqual(options.map((value) => [value.modelId, value.dtype]), [['onnx-community/whisper-large-v3-turbo', 'q4']]);
    precise.release();
    await precise.transcribe(new Float32Array(16000), 'es');
    assert.deepEqual(released, ['onnx-community/whisper-large-v3-turbo'], 'release frees the loaded sessions');
    assert.equal(options.length, 2, 'used again after a release, the engine loads again');
});

test('#1164 room handlers: the request names the model; status lists both; accurate gets no live transcript', async (t) => {
    t.after(() => bridge.resetVoiceSpeechBridgeForTests());
    const services = { accurate: fakeService('absent'), fast: fakeService('ready') };
    const asked = [];
    const pick = (model, forUse) => { asked.push([model, !!forUse]); return services[model]; };
    const local = sender();
    await bridge.handleVoiceSpeechMessage(local.value, { requestId: 'vs-1', action: 'status', model: 'accurate' }, pick);
    const status = local.sent.at(-1).payload;
    assert.equal(status.state, 'absent');
    assert.equal(status.key, 'accurate');
    assert.deepEqual(Object.keys(status.choices), ['accurate', 'fast']);
    assert.equal(status.choices.fast.state, 'ready');
    assert.equal(status.choices.accurate.megabytes, 760);
    await sendAudio(local.value, services.fast, 'vt-1', chunksOf(2));
    assert.equal(services.fast.audio.length, 1, 'no model named: the fast one (a scene from before the choice)');
    for (const [index, pcm] of chunksOf(2).entries()) {
        await bridge.handleVoiceTranscribeMessage(local.value, { requestId: 'vt-2', model: 'accurate', lang: 'es', index, total: 1, pcm }, pick);
    }
    assert.deepEqual(asked.at(-1), ['accurate', true], 'transcribing asks for the model in use (the other is released)');
    assert.equal(local.sent.at(-1).payload.reason, 'model-missing');
    const before = asked.length;
    await bridge.handleVoicePartialMessage(local.value, { requestId: 'vp-1', model: 'accurate', lang: 'es', seq: 0, pcm: chunksOf(1)[0] }, pick);
    assert.equal(asked.length, before, 'no live transcript with the accurate model');
});

function sender(local = true, peerId = 'peer-1') {
    const sent = [];
    return { sent, value: { peerId, local, send: (message) => sent.push(message) } };
}

function fakeService(state = 'ready', transcribe = async () => 'muestra el grafo') {
    let current = state;
    const audio = [];
    return {
        audio,
        status: () => ({ state: current, model: protocol.speechModelSummary() }),
        download: async (onProgress) => {
            current = 'downloading';
            onProgress?.({ state: 'downloading', received: 10, total: 100 });
            current = 'ready';
            return { state: 'ready', model: protocol.speechModelSummary() };
        },
        transcribe: async (samples, lang) => { audio.push([samples.length, lang]); return transcribe(samples, lang); },
        warms: 0,
        warm() { this.warms++; },
    };
}

function chunksOf(seconds) {
    const bytes = protocol.float32ToPcm16(tone(protocol.SPEECH_SAMPLE_RATE * seconds, 16000));
    const chunks = [];
    for (let at = 0; at < bytes.length; at += protocol.SPEECH_CHUNK_BYTES) {
        chunks.push(Buffer.from(bytes.subarray(at, at + protocol.SPEECH_CHUNK_BYTES)).toString('base64'));
    }
    return chunks;
}

async function sendAudio(target, service, requestId, chunks, lang = 'es') {
    for (const [index, pcm] of chunks.entries()) {
        await bridge.handleVoiceTranscribeMessage(target, { requestId, lang, index, total: chunks.length, pcm }, () => service);
    }
}

test('room handlers: guests are refused, status and download answer the asking peer with progress', async (t) => {
    t.after(() => bridge.resetVoiceSpeechBridgeForTests());
    const service = fakeService('absent');
    const guest = sender(false);
    await bridge.handleVoiceSpeechMessage(guest.value, { requestId: 'vs-1', action: 'download' }, () => service);
    assert.deepEqual(guest.sent, [{ type: 'voice-speech-status', payload: { requestId: 'vs-1', state: 'refused' } }]);
    await bridge.handleVoiceTranscribeMessage(guest.value, { requestId: 'vt-1', lang: 'es', index: 0, total: 1, pcm: 'AAAA' }, () => service);
    assert.deepEqual(guest.sent.at(-1), { type: 'voice-transcribe-result', payload: { requestId: 'vt-1', ok: false, reason: 'refused' } });
    assert.equal(service.audio.length, 0);

    const local = sender();
    await bridge.handleVoiceSpeechMessage(local.value, { requestId: 'vs-2', action: 'status' }, () => service);
    assert.equal(local.sent.at(-1).payload.state, 'absent');
    assert.equal(local.sent.at(-1).payload.model.megabytes, 250);
    assert.equal(service.warms, 1, '#692: the status request (first press) warms the engine');
    await bridge.handleVoiceSpeechMessage(local.value, { requestId: 'vs-3', action: 'download' }, () => service);
    const states = local.sent.slice(1).map((message) => message.payload.state);
    assert.ok(states.includes('downloading'));
    assert.equal(states.at(-1), 'ready');
    assert.ok(local.sent.every((message) => message.type === 'voice-speech-status'));
    await bridge.handleVoiceSpeechMessage(local.value, { requestId: 'bad id', action: 'status' }, () => service);
    assert.equal(local.sent.at(-1).payload.state, 'failed');
});

test('room handlers: chunks are reassembled per peer and transcribed once; errors are named', async (t) => {
    t.after(() => bridge.resetVoiceSpeechBridgeForTests());
    const service = fakeService('ready');
    const local = sender();
    const chunks = chunksOf(5);
    assert.equal(chunks.length, 2);
    await sendAudio(local.value, service, 'vt-2', chunks);
    assert.deepEqual(service.audio, [[80000, 'es']]);
    assert.deepEqual(local.sent, [{ type: 'voice-transcribe-result', payload: { requestId: 'vt-2', ok: true, text: 'muestra el grafo' } }]);

    const outOfOrder = sender(true, 'peer-2');
    await bridge.handleVoiceTranscribeMessage(outOfOrder.value, { requestId: 'vt-3', lang: 'es', index: 1, total: 2, pcm: chunks[1] }, () => service);
    assert.equal(outOfOrder.sent.at(-1).payload.reason, 'failed');

    const missing = sender(true, 'peer-3');
    await sendAudio(missing.value, fakeService('absent'), 'vt-4', chunksOf(1));
    assert.equal(missing.sent.at(-1).payload.reason, 'model-missing');

    const unavailable = sender(true, 'peer-4');
    await sendAudio(unavailable.value, fakeService('unavailable'), 'vt-5', chunksOf(1));
    assert.equal(unavailable.sent.at(-1).payload.reason, 'unavailable');

    const silent = sender(true, 'peer-5');
    await sendAudio(silent.value, fakeService('ready', async () => ' [BLANK_AUDIO] '), 'vt-6', chunksOf(1));
    assert.equal(silent.sent.at(-1).payload.reason, 'empty');

    // #692: silence never reaches the model.
    const hush = sender(true, 'peer-8');
    const quietService = fakeService('ready');
    const zeros = Buffer.from(new Uint8Array(protocol.SPEECH_SAMPLE_RATE * 2)).toString('base64');
    await sendAudio(hush.value, quietService, 'vt-8', [zeros]);
    assert.equal(hush.sent.at(-1).payload.reason, 'empty');
    assert.equal(quietService.audio.length, 0);

    const broken = sender(true, 'peer-6');
    await sendAudio(broken.value, fakeService('ready', async () => { throw new Error('engine crashed'); }), 'vt-7', chunksOf(1));
    assert.deepEqual(broken.sent.at(-1).payload, { requestId: 'vt-7', ok: false, reason: 'failed', detail: 'engine crashed' });
});

function fakeMicrophone(log) {
    class FakeContext {
        constructor() { this.sampleRate = 48000; this.destination = {}; }
        createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
        createScriptProcessor() {
            const processor = { connect() {}, disconnect() {}, onaudioprocess: null };
            log.processor = processor;
            return processor;
        }
        resume() {}
        close() { log.closed = true; }
    }
    return {
        AudioContext: FakeContext,
        navigator: { mediaDevices: { getUserMedia: async (constraints) => { log.constraints = constraints; return { getTracks: () => [{ stop() { log.stopped = true; } }] }; } } },
    };
}

function waitFor(check, label) {
    return new Promise((resolve, reject) => {
        const started = Date.now();
        (function poll() {
            if (check()) { resolve(); return; }
            if (Date.now() - started > 2000) { reject(new Error(`timed out: ${label}`)); return; }
            setTimeout(poll, 5);
        })();
    });
}

test('the scene\'s local listener: model check, recording, 16 kHz chunks to the host, the text back to the pipeline', async () => {
    const log = {};
    const runtime = browserRuntime(fakeMicrophone(log));
    const events = [];
    let modelState = 'absent';
    const requests = [];
    const transport = {
        status: async () => ({ state: modelState, model: { megabytes: 80 } }),
        download: async () => ({ state: 'ready' }),
        transcribe: async (request) => { requests.push(request); return { ok: true, text: ' muestra el grafo de dependencias ' }; },
    };
    const listener = runtime.__testing.createLocalSpeechListener(runtime.sandbox, {
        onStart: () => events.push('start'),
        onTranscribing: () => events.push('transcribing'),
        onFinal: (alternatives) => events.push(['final', Array.from(alternatives)]),
        onError: (code) => events.push(['error', code]),
        onModel: (status) => events.push(['model', status.state]),
        onEnd: (delivered) => events.push(['end', delivered]),
    }, () => transport);
    assert.equal(listener.supported, true);
    assert.equal(listener.local, true);

    assert.equal(listener.start('es'), true);
    await waitFor(() => events.length, 'model check');
    assert.deepEqual(JSON.parse(JSON.stringify(events)), [['model', 'absent']], 'no recording before the model is there');
    assert.equal(log.constraints, undefined, 'the microphone is not opened');

    modelState = 'ready';
    events.length = 0;
    assert.equal(listener.start('es'), true);
    await waitFor(() => events.includes('start'), 'recording');
    assert.equal(listener.isListening(), true);
    log.processor.onaudioprocess({ inputBuffer: { getChannelData: () => tone(48000) } });
    listener.stop();
    await waitFor(() => events.some((event) => Array.isArray(event) && event[0] === 'end'), 'transcription');
    assert.deepEqual(JSON.parse(JSON.stringify(events)), ['start', 'transcribing', ['final', ['muestra el grafo de dependencias']], ['end', true]]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].lang, 'es');
    assert.equal(requests[0].chunks.length, 1);
    assert.equal(Buffer.from(requests[0].chunks[0], 'base64').length, 32000, 'one second at 16 kHz, 16-bit');
    assert.ok(log.stopped && log.closed, 'the microphone and the audio context are released');

    // #1164: each way of getting nothing is told apart, and none is sent to the host.
    const press = async (blocks, label) => {
        events.length = 0;
        listener.start('en');
        await waitFor(() => events.includes('start'), `${label}: recording`);
        blocks.forEach((block) => log.processor.onaudioprocess({ inputBuffer: { getChannelData: () => block } }));
        listener.stop();
        await waitFor(() => events.some((event) => Array.isArray(event) && event[0] === 'end'), label);
        return JSON.parse(JSON.stringify(events));
    };
    assert.deepEqual(await press([tone(4096)], 'too short'), ['start', ['error', 'no-speech'], ['end', false]]);
    assert.deepEqual(await press([], 'no audio'), ['start', ['error', 'local-no-audio'], ['end', false]], 'the browser ran no audio (a suspended context)');
    assert.equal(listener.lastCapture().blocks, 0);
    assert.deepEqual(await press([new Float32Array(48000)], 'zeros'), ['start', ['error', 'local-silent'], ['end', false]], 'the microphone gave only silence');
    assert.equal(listener.lastCapture().peak, 0);
    assert.equal(listener.lastCapture().seconds, 1);
    runtime.sandbox.navigator.brave = { isBrave: async () => true };
    assert.deepEqual(await press([], 'brave no audio'), ['start', ['error', 'local-no-audio-brave'], ['end', false]]);
    assert.deepEqual(await press([new Float32Array(48000)], 'brave zeros'), ['start', ['error', 'local-silent-brave'], ['end', false]]);
    assert.equal(listener.lastCapture().brave, true);
    delete runtime.sandbox.navigator.brave;
    assert.equal(requests.length, 1, 'silence is not sent');
});

test('the scene\'s local errors are worded in both languages', () => {
    const runtime = browserRuntime();
    const describe = runtime.__testing.describeRecognitionError;
    assert.match(describe('local-unavailable', 'es'), /no tiene el motor de voz\. Actualiza Code-XR \(make update\)/, '#1164: says what to do');
    assert.match(describe('local-too-long', 'en'), /30 seconds/);
    assert.match(describe('local-silent-brave', 'es'), /desactiva los escudos para este sitio/, '#1164: Brave says which setting');
    assert.match(describe('local-no-audio-brave', 'en'), /brave:\/\/settings\/content\/autoplay/);
    assert.match(describe('local-silent', 'en'), /not muted/);
    assert.match(describe('local-failed', 'en', 'engine crashed'), /failed: engine crashed$/);
    assert.match(describe('network', 'es'), /no responde/);
});

// ---- #697: live transcript while the key is held ---------------------------

test('#697 partial pieces: validation', () => {
    const pcm = Buffer.from([1, 2, 3, 4]).toString('base64');
    const good = { requestId: 'vp-1', lang: 'es', seq: 0, pcm };
    assert.deepEqual(protocol.parsePartialPiece(good), { ...good, model: 'fast' });
    for (const bad of [null, { ...good, seq: -1 }, { ...good, seq: 0.5 }, { ...good, seq: protocol.SPEECH_MAX_PARTIAL_PIECES }, { ...good, lang: 'fr' }, { ...good, requestId: 'a b' }, { ...good, pcm: 'A'.repeat(128004) }, { ...good, pcm: '' }]) {
        assert.equal(protocol.parsePartialPiece(bad), null, JSON.stringify(bad)?.slice(0, 60));
    }
});

function piecesOf(seconds, pieceSeconds = 1) {
    const bytes = protocol.float32ToPcm16(tone(protocol.SPEECH_SAMPLE_RATE * seconds, 16000));
    const size = protocol.SPEECH_SAMPLE_RATE * 2 * pieceSeconds;
    const pieces = [];
    for (let at = 0; at < bytes.length; at += size) { pieces.push(Buffer.from(bytes.subarray(at, at + size)).toString('base64')); }
    return pieces;
}

test('#697 room handler: pieces in order, one live transcription per peer, a newer piece waits, the final ends it', async (t) => {
    t.after(() => bridge.resetVoiceSpeechBridgeForTests());
    const releases = [];
    const service = fakeService('ready', (samples) => new Promise((resolve) => releases.push(() => resolve(`texto ${samples.length}`))));
    const local = sender();
    const pieces = piecesOf(3);
    const partial = (seq, requestId = 'vp-1') => bridge.handleVoicePartialMessage(local.value, { requestId, lang: 'es', seq, pcm: pieces[seq] }, () => service);

    const first = partial(0);
    await waitFor(() => releases.length === 1, 'first live transcription');
    await partial(1);
    await partial(2);
    assert.equal(service.audio.length, 1, 'pieces that land while one runs do not start another');
    releases.shift()();
    await waitFor(() => releases.length === 1, 'the dirty stream is transcribed again');
    assert.ok(service.audio[1][0] > service.audio[0][0], 'with all the audio so far');
    releases.shift()();
    await first;
    const texts = local.sent.map((message) => [message.type, message.payload.requestId, message.payload.text]);
    assert.equal(texts.length, 2);
    assert.ok(texts.every(([type, id]) => type === 'voice-transcribe-partial-result' && id === 'vp-1'));

    // Out of order: the stream is dropped, nothing more is transcribed.
    await partial(2, 'vp-2');
    assert.equal(service.audio.length, 2);

    // A guest gets nothing; silence makes no partial.
    const guest = sender(false, 'guest');
    await bridge.handleVoicePartialMessage(guest.value, { requestId: 'vp-3', lang: 'es', seq: 0, pcm: pieces[0] }, () => service);
    assert.equal(guest.sent.length, 0);
    const zeros = Buffer.from(new Uint8Array(protocol.SPEECH_SAMPLE_RATE * 2)).toString('base64');
    await bridge.handleVoicePartialMessage(local.value, { requestId: 'vp-4', lang: 'es', seq: 0, pcm: zeros }, () => service);
    assert.equal(service.audio.length, 2, 'silence never reaches the model');

    // The final audio ends the live stream: a late partial result is not sent.
    const late = sender(true, 'peer-late');
    const lateService = fakeService('ready', (samples) => new Promise((resolve) => releases.push(() => resolve('tarde'))));
    const running = bridge.handleVoicePartialMessage(late.value, { requestId: 'vp-5', lang: 'es', seq: 0, pcm: pieces[0] }, () => lateService);
    await waitFor(() => releases.length === 1, 'late live transcription');
    const final = sendAudio(late.value, lateService, 'vt-9', chunksOf(1));
    releases.shift()();
    await running;
    await waitFor(() => releases.length === 1, 'final transcription');
    releases.shift()();
    await final;
    assert.deepEqual(late.sent.map((message) => message.type), ['voice-transcribe-result']);
});

test('#697 the scene streams pieces while recording, shows the live text, and ignores it after release', async () => {
    const log = {};
    const runtime = browserRuntime(fakeMicrophone(log));
    const events = [];
    const pieces = [];
    let deliver = null;
    let unsubscribed = 0;
    const transport = {
        status: async () => ({ state: 'ready' }),
        download: async () => ({ state: 'ready' }),
        transcribe: async () => ({ ok: true, text: 'abre el agent flow' }),
        partial: (piece, onText) => { pieces.push(piece); deliver = onText; return piece.seq === 0 ? () => { unsubscribed++; } : null; },
    };
    const listener = runtime.__testing.createLocalSpeechListener(runtime.sandbox, {
        onStart: () => events.push('start'),
        onPartial: (text) => events.push(['partial', text]),
        onTranscribing: () => events.push('transcribing'),
        onFinal: (alternatives) => events.push(['final', Array.from(alternatives)]),
        onEnd: (delivered) => events.push(['end', delivered]),
    }, () => transport);
    listener.start('es');
    await waitFor(() => events.includes('start'), 'recording');
    const block = () => log.processor.onaudioprocess({ inputBuffer: { getChannelData: () => tone(4096) } });
    for (let index = 0; index < 10; index++) { block(); }
    assert.equal(pieces.length, 1, 'one piece after 0.8 s (ten 4096-sample blocks at 48 kHz)');
    assert.equal(pieces[0].seq, 0);
    assert.equal(pieces[0].lang, 'es');
    assert.equal(Buffer.from(pieces[0].pcm, 'base64').length, Math.floor((10 * 4096) / 3) * 2, 'downsampled to 16 kHz');
    deliver('abre el');
    for (let index = 0; index < 10; index++) { block(); }
    assert.equal(pieces[1].seq, 1);
    assert.equal(pieces[1].requestId, pieces[0].requestId);
    listener.stop();
    deliver('abre el agen');
    await waitFor(() => events.some((event) => Array.isArray(event) && event[0] === 'end'), 'final');
    assert.deepEqual(JSON.parse(JSON.stringify(events)), ['start', ['partial', 'abre el'], 'transcribing', ['final', ['abre el agent flow']], ['end', true]]);
    assert.equal(unsubscribed, 1, 'the live results are unsubscribed on release');
});
