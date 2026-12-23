/**
 * #687, #1175 local speech-to-text: the audio encoding (scene and host agree on 16 kHz mono 16-bit PCM pieces of
 * at most three seconds), the protocol's validation, the one pinned model, the host service (download only when
 * asked, progress, SHA-256 check, the old Whisper models removed, transcription through the engine bundle) with a
 * fake fetch and a fake engine, the live transcript (text while speaking, long presses cut at pauses), the room
 * handlers' rules, and the scene's listener with a fake microphone and a fake host.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const protocol = require(path.join(projectRoot, 'out', 'core', 'voice', 'speechProtocol.js'));
const localSpeech = require(path.join(projectRoot, 'out', 'core', 'voice', 'localSpeech.js'));
const { LiveTranscript } = require(path.join(projectRoot, 'out', 'core', 'voice', 'liveTranscript.js'));
const bridge = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'voiceSpeechBridge.js'));
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const RATE = 16000;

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

function amplitude(samples, from = 200, to = samples.length - 200) {
    let peak = 0;
    for (let at = from; at < to; at++) { peak = Math.max(peak, Math.abs(samples[at])); }
    return peak;
}

function sine(frequency, length, rate, gain = 0.5) {
    return Float32Array.from({ length }, (_, index) => gain * Math.sin((2 * Math.PI * frequency * index) / rate));
}

function waitFor(check, label, ms = 2000) {
    return new Promise((resolve, reject) => {
        const started = Date.now();
        (function poll() {
            if (check()) { resolve(); return; }
            if (Date.now() - started > ms) { reject(new Error(`timed out: ${label}`)); return; }
            setTimeout(poll, 5);
        })();
    });
}

// ---- Audio and protocol ------------------------------------------------------------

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

test('#1175 the scene resamples piece by piece with no seam: any split gives the samples of the whole clip', () => {
    const runtime = browserRuntime();
    for (const rate of [48000, 44100]) {
        const clip = Float32Array.from({ length: rate * 2 }, (_, index) => 0.4 * Math.sin(index * 0.031) + 0.2 * Math.sin(index * 0.77));
        const whole = protocol.downsampleTo16k(clip, rate);
        const resampler = runtime.__testing.createResampler(rate);
        const parts = [];
        // Uneven blocks, as a ScriptProcessor and a timer would give.
        const sizes = [4096, 1000, 12001, 333, 4096, 20000];
        let at = 0;
        for (let index = 0; at < clip.length; index++) {
            const size = sizes[index % sizes.length];
            const last = at + size >= clip.length;
            parts.push(...resampler.push(clip.subarray(at, at + size), last));
            at += size;
        }
        assert.equal(parts.length, whole.length, `${rate}: same length`);
        let worst = 0;
        for (let index = 0; index < whole.length; index++) { worst = Math.max(worst, Math.abs(parts[index] - whole[index])); }
        assert.ok(worst < 1e-6, `${rate}: same samples (worst difference ${worst})`);
    }
});

test('#692 speech preparation: silence cut with a margin, quiet speech raised, noise not blown up, no speech is null', () => {
    const noise = (length, gain) => Float32Array.from({ length }, (_, index) => gain * Math.sin(index * 12.9898) * Math.sin(index * 0.37));
    const quiet = sine(300, RATE * 1.5, RATE, 0.1);
    const clip = new Float32Array(RATE * 4.5);
    clip.set(noise(clip.length, 0.001));
    for (let at = 0; at < quiet.length; at++) { clip[RATE + at] += quiet[at]; }
    const prepared = protocol.prepareSpeechAudio(clip);
    assert.ok(prepared, 'speech is found');
    const seconds = prepared.length / RATE;
    assert.ok(seconds > 1.9 && seconds < 2.3, `1.5 s of speech plus the margins, not 4.5 s (${seconds})`);
    assert.ok(Math.abs(amplitude(prepared, 0, prepared.length) - 0.9) < 0.01, 'the peak is brought to 0.9');
    assert.equal(protocol.prepareSpeechAudio(new Float32Array(RATE * 2)), null, 'digital silence');
    assert.equal(protocol.prepareSpeechAudio(noise(RATE * 2, 0.002)), null, 'room hiss');
    assert.equal(protocol.prepareSpeechAudio(new Float32Array(100)), null, 'shorter than a frame');
    const click = new Float32Array(RATE);
    click.set(sine(1000, 800, RATE, 0.8), 4000);
    assert.equal(protocol.prepareSpeechAudio(click), null, 'a 50 ms click is not speech');
    const faint = protocol.prepareSpeechAudio(sine(300, RATE, RATE, 0.01));
    assert.ok(faint && Math.abs(amplitude(faint, 0, faint.length) - 0.12) < 0.01, 'very quiet speech is raised at most 12x');
});

test('#1175 a long press is cut in the pause between words', () => {
    // Speech, 0.4 s of silence at 6.0-6.4 s, speech.
    const clip = sine(300, RATE * 10, RATE, 0.3);
    clip.fill(0, RATE * 6, RATE * 6.4);
    const cut = protocol.quietestCut(clip, RATE * 4, RATE * 9.5);
    assert.ok(cut >= RATE * 6 && cut <= RATE * 6.4, `inside the pause (${cut / RATE} s)`);
    assert.equal(protocol.quietestCut(clip, 0, RATE * 0.2), null, 'shorter than the window');
});

test('#1175 transcript cleaning: one line, no tags, no loops, no lone filler; a word like "gracias" is kept', () => {
    assert.equal(protocol.cleanTranscript(' [BLANK_AUDIO] '), '');
    assert.equal(protocol.cleanTranscript('Ya he terminado. (risas) Las pruebas pasan todas.'), 'Ya he terminado. Las pruebas pasan todas.');
    assert.equal(protocol.cleanTranscript('abre abre abre abre el grafo'), 'abre el grafo');
    assert.equal(protocol.cleanTranscript('Hmm.'), '');
    assert.equal(protocol.cleanTranscript('Gracias.'), 'Gracias.', 'said to the chat on purpose');
    assert.equal(protocol.cleanTranscript('line\none'), 'line one');
    assert.equal(protocol.cleanTranscript(42), '');
    assert.equal(protocol.joinTranscripts('Primera frase.', ' segunda '), 'Primera frase. segunda');
    assert.equal(protocol.joinTranscripts('', 'sola'), 'sola');
});

test('#1175 protocol validation: status requests and stream pieces (ids, languages, order numbers, base64, size, the end piece)', () => {
    assert.deepEqual(protocol.parseSpeechRequest({ requestId: 'vs-1', action: 'status', model: 'accurate' }), { requestId: 'vs-1', action: 'status' }, 'a model named by an older scene is ignored');
    assert.equal(protocol.parseSpeechRequest({ requestId: 'vs 1', action: 'status' }), null);
    assert.equal(protocol.parseSpeechRequest({ requestId: 'vs-1', action: 'delete' }), null);

    const pcm = Buffer.from([1, 2, 3, 4, 5, 6]).toString('base64');
    const good = { requestId: 'vp-1', lang: 'es', seq: 0, pcm };
    assert.deepEqual(protocol.parseStreamPiece(good), { ...good, end: false });
    assert.deepEqual(protocol.parseStreamPiece({ ...good, seq: 7, pcm: '', end: true }), { ...good, seq: 7, pcm: '', end: true }, 'the end may carry no audio');
    for (const bad of [null, [], { ...good, seq: -1 }, { ...good, seq: 0.5 }, { ...good, seq: protocol.SPEECH_MAX_PIECES }, { ...good, lang: 'fr' }, { ...good, requestId: 'a b' }, { ...good, pcm: 'A'.repeat(128004) }, { ...good, pcm: '' }, { ...good, pcm: 'abc' }]) {
        assert.equal(protocol.parseStreamPiece(bad), null, JSON.stringify(bad)?.slice(0, 60));
    }
    // Three seconds, the longest piece, stays far under the room's 256 KB.
    const longest = Buffer.from(new Uint8Array(protocol.SPEECH_PIECE_MAX_BYTES)).toString('base64');
    assert.ok(protocol.parseStreamPiece({ ...good, pcm: longest }));
    assert.ok(JSON.stringify({ type: 'voice-stream', payload: { ...good, pcm: longest } }).length < 256 * 1024);
    assert.equal(protocol.SPEECH_MAX_SECONDS, 120);
});

test('#1175 one model for Spanish and English: Parakeet TDT 0.6B v3, pinned to a commit, every file with its size and SHA-256', () => {
    const model = protocol.SPEECH_MODEL;
    assert.equal(model.id, 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8');
    assert.match(model.revision, /^[0-9a-f]{40}$/);
    assert.equal(model.licence, 'CC-BY-4.0');
    assert.deepEqual(model.files.map((file) => file.name), ['tokens.txt', 'decoder.int8.onnx', 'joiner.int8.onnx', 'encoder.int8.onnx']);
    assert.ok(model.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256) && file.bytes > 0));
    const total = model.files.reduce((sum, file) => sum + file.bytes, 0);
    assert.equal(Math.round(total / 1e6), model.approxMegabytes, 'the card states the real size');
    assert.equal(protocol.speechModelUrl('tokens.txt'), `https://huggingface.co/${model.id}/resolve/${model.revision}/tokens.txt`);
    assert.deepEqual(protocol.speechModelSummary(), { label: model.label, megabytes: model.approxMegabytes, source: model.source, licence: 'CC-BY-4.0' });
    assert.deepEqual([...protocol.SUPERSEDED_SPEECH_MODELS], ['onnx-community/whisper-base', 'onnx-community/whisper-small', 'onnx-community/whisper-large-v3-turbo']);
});

// ---- The host service ------------------------------------------------------------

function bodyOf(name) {
    return `content of ${name} `.repeat(200);
}

/** A small model with the real one's shape: the fake fetch serves files whose size and SHA-256 match. */
function testModel(overrides = {}) {
    const files = ['tokens.txt', 'decoder.int8.onnx', 'joiner.int8.onnx', 'encoder.int8.onnx'].map((name) => {
        const body = Buffer.from(bodyOf(name));
        return { name, bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') };
    });
    return { ...protocol.SPEECH_MODEL, files, ...overrides };
}

function fakeFetch(calls, { failOn, corrupt } = {}) {
    return async (url) => {
        calls.push(url);
        const name = path.basename(url);
        if (failOn && name === failOn) { return new Response('nope', { status: 404 }); }
        return new Response(corrupt && name === corrupt ? bodyOf(name).replace('content', 'CONTENT') : bodyOf(name), { status: 200 });
    };
}

function withEngineDir(t) {
    const engineDir = tempDir(t);
    fs.writeFileSync(path.join(engineDir, localSpeech.SPEECH_ENGINE_FILE), '// fake engine');
    return engineDir;
}

test('the host service: unavailable without the engine, absent until asked, then a consented, verified download that removes the old Whisper models', async (t) => {
    assert.equal(localSpeech.SPEECH_ENGINE_FILE, 'recognizerEngine.js');
    const calls = [];
    const modelRoot = tempDir(t);
    const model = testModel();
    const missing = localSpeech.createLocalSpeechService({ engineDir: tempDir(t), modelRoot, fetchImpl: fakeFetch(calls), model });
    assert.equal(missing.status().state, 'unavailable');
    assert.equal((await missing.download()).state, 'unavailable', 'nothing to download for');

    const service = localSpeech.createLocalSpeechService({ engineDir: withEngineDir(t), modelRoot, fetchImpl: fakeFetch(calls), model });
    const absent = service.status();
    assert.equal(absent.state, 'absent');
    assert.deepEqual(absent.model, protocol.speechModelSummary(model));
    assert.equal(calls.length, 0, 'asking for the status touches no network');

    // What earlier builds downloaded; Supertonic (Code-XR's voice) shares the owner folder and stays.
    for (const id of protocol.SUPERSEDED_SPEECH_MODELS) {
        fs.mkdirSync(path.join(modelRoot, ...id.split('/'), 'onnx'), { recursive: true });
        fs.writeFileSync(path.join(modelRoot, ...id.split('/'), 'onnx', 'model.onnx'), 'old');
    }
    fs.mkdirSync(path.join(modelRoot, 'onnx-community', 'Supertonic-TTS-2-ONNX'), { recursive: true });

    const progress = [];
    const first = service.download((status) => progress.push(status.state));
    const second = service.download();
    assert.equal(service.status().state, 'downloading');
    const done = await first;
    assert.equal(await second, done, 'one download at a time');
    assert.equal(done.state, 'ready');
    assert.equal(calls.length, 4);
    assert.ok(calls.every((url) => url.startsWith(`https://huggingface.co/${model.id}/resolve/${model.revision}/`)), 'from the pinned commit');
    const dir = localSpeech.speechModelDir(modelRoot, model);
    for (const file of model.files) { assert.ok(fs.existsSync(path.join(dir, file.name)), file.name); }
    assert.ok(!fs.existsSync(`${dir}.partial`));
    for (const id of protocol.SUPERSEDED_SPEECH_MODELS) {
        assert.ok(!fs.existsSync(path.join(modelRoot, ...id.split('/'))), `${id} is removed`);
    }
    assert.ok(fs.existsSync(path.join(modelRoot, 'onnx-community', 'Supertonic-TTS-2-ONNX')), 'the voice stays');
    assert.ok(progress.every((state) => state === 'downloading'));
    assert.equal((await service.download()).state, 'ready', 'a second download is a no-op');
    assert.equal(calls.length, 4);
});

test('a failed or altered download says why, leaves nothing half-written and can be retried', async (t) => {
    const modelRoot = tempDir(t);
    const model = testModel();
    const engineDir = withEngineDir(t);
    const missing = localSpeech.createLocalSpeechService({ engineDir, modelRoot, fetchImpl: fakeFetch([], { failOn: 'joiner.int8.onnx' }), model });
    const failed = await missing.download();
    assert.equal(failed.state, 'failed');
    assert.match(failed.detail, /HTTP 404/);
    assert.ok(!fs.existsSync(`${localSpeech.speechModelDir(modelRoot, model)}.partial`));
    assert.ok(!fs.existsSync(localSpeech.speechModelDir(modelRoot, model)));

    const altered = localSpeech.createLocalSpeechService({ engineDir, modelRoot, fetchImpl: fakeFetch([], { corrupt: 'encoder.int8.onnx' }), model });
    const refused = await altered.download();
    assert.equal(refused.state, 'failed');
    assert.match(refused.detail, /encoder\.int8\.onnx does not match the expected file/);
    assert.ok(!fs.existsSync(localSpeech.speechModelDir(modelRoot, model)), 'an altered model is never put in place');

    const retry = localSpeech.createLocalSpeechService({ engineDir, modelRoot, fetchImpl: fakeFetch([]), model });
    assert.equal((await retry.download()).state, 'ready');
});

test('transcription: only with the model, through the engine bundle in its model folder, one at a time', async (t) => {
    const modelRoot = tempDir(t);
    const engineDir = withEngineDir(t);
    const model = testModel();
    const seen = [];
    let created = 0;
    const loadEngine = (file) => {
        assert.equal(file, path.join(engineDir, 'recognizerEngine.js'));
        return {
            async createTranscriber(options) {
                created++;
                assert.deepEqual(options, { modelDir: localSpeech.speechModelDir(modelRoot, model) });
                return { async transcribe(audio, lang) { seen.push([audio.length, lang]); return lang === 'es' ? 'Muestra el grafo.' : 'Show the graph.'; } };
            },
        };
    };
    const service = localSpeech.createLocalSpeechService({ engineDir, modelRoot, fetchImpl: fakeFetch([]), loadEngine, model });
    await assert.rejects(service.transcribe(new Float32Array(10), 'es'), /absent/);
    await service.download();
    const results = await Promise.all([service.transcribe(new Float32Array(16000), 'es'), service.transcribe(new Float32Array(8000), 'en')]);
    assert.deepEqual(results, ['Muestra el grafo.', 'Show the graph.']);
    // #692: the download warms the engine with a second of silence before the first real transcription.
    assert.deepEqual(seen, [[16000, 'en'], [16000, 'es'], [8000, 'en']]);
    assert.equal(created, 1, 'the engine loads once');
    service.warm();
    await service.transcribe(new Float32Array(4000), 'es');
    assert.equal(seen.length, 4, 'warm is a no-op once warm');
});

// ---- The live transcript ----------------------------------------------------------------

/** A transcriber that names what it heard: "w<seconds>" for each second of tone, after `delay` ms. */
function namingTranscriber(log, delay = 0) {
    return async (audio) => {
        log.push(audio.length);
        await new Promise((resolve) => setTimeout(resolve, delay));
        return `heard ${(audio.length / RATE).toFixed(1)}`;
    };
}

test('#1175 live transcript: text after each piece, one run at a time, the final waits for the run in flight and covers the rest', async () => {
    const runs = [];
    const texts = [];
    let release = null;
    const live = new LiveTranscript({
        transcribe: (audio) => { runs.push(audio.length); return new Promise((resolve) => { release = () => resolve(`texto ${runs.length}`); }); },
        onText: (text) => texts.push(text),
    });
    const piece = sine(300, RATE * 0.25, RATE, 0.3);
    live.push(piece);
    live.push(piece);
    live.push(piece);
    assert.equal(runs.length, 0, 'no text before a second of audio: the model would guess at half a syllable');
    live.push(piece);
    await waitFor(() => runs.length === 1, 'the first run');
    live.push(piece);
    live.push(piece);
    assert.equal(runs.length, 1, 'pieces that land during a run do not start another');
    release();
    await waitFor(() => runs.length === 2, 'the stale text is transcribed again, with all the audio so far');
    assert.deepEqual(texts, ['texto 1']);
    live.push(piece);
    const final = live.finish();
    release();
    await waitFor(() => runs.length === 3, 'the audio after the run in flight');
    release();
    assert.equal(await final, 'texto 3');
    assert.deepEqual(texts, ['texto 1', 'texto 2', 'texto 3']);
    live.push(piece);
    assert.equal(runs.length, 3, 'nothing after the end');
    assert.equal(live.seconds, 1.75);
});

test('#1175 live transcript: a release after the last word gives the final text at once, without another run', async () => {
    const runs = [];
    const live = new LiveTranscript({ transcribe: async (audio) => { runs.push(audio.length); return 'ya está'; } });
    live.push(sine(300, RATE * 1.5, RATE, 0.3));
    await waitFor(() => runs.length === 1, 'the run of the words');
    live.push(new Float32Array(RATE * 0.25));
    live.push(new Float32Array(RATE * 0.25));
    await new Promise((resolve) => setImmediate(resolve));
    const before = runs.length;
    assert.equal(await live.finish(), 'ya está');
    assert.equal(runs.length, before, 'the silence after the last run is not transcribed again');
});

test('#1175 live transcript: a long press is cut at its pauses, so a run never costs more than one segment', async () => {
    const lengths = [];
    const live = new LiveTranscript({ transcribe: namingTranscriber(lengths) });
    // 25 s of speech with a 0.4 s pause every 5 s, pushed in quarter seconds.
    const speech = sine(300, RATE * 25, RATE, 0.3);
    for (let pause = 5; pause < 25; pause += 5) { speech.fill(0, RATE * (pause - 0.4), RATE * pause); }
    for (let at = 0; at < speech.length; at += RATE / 4) {
        live.push(speech.subarray(at, at + RATE / 4));
        await new Promise((resolve) => setImmediate(resolve));
    }
    const text = await live.finish();
    assert.ok(Math.max(...lengths) <= RATE * 10.5, `no run past one segment (${Math.max(...lengths) / RATE} s)`);
    const words = text.split('heard').length - 1;
    assert.ok(words >= 3, `the press is several segments (${text})`);
});

test('#1175 live transcript: silence never reaches the model, a failure reaches the final', async () => {
    const lengths = [];
    const quiet = new LiveTranscript({ transcribe: namingTranscriber(lengths) });
    quiet.push(new Float32Array(RATE * 2));
    assert.equal(await quiet.finish(), '');
    assert.equal(lengths.length, 0);

    const broken = new LiveTranscript({ transcribe: async () => { throw new Error('engine crashed'); } });
    broken.push(sine(300, RATE, RATE, 0.3));
    await assert.rejects(broken.finish(), /engine crashed/);
});

// ---- The room handlers --------------------------------------------------------------------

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

function piecesOf(seconds, pieceSeconds = 0.5) {
    const bytes = protocol.float32ToPcm16(sine(300, RATE * seconds, RATE, 0.3));
    const size = RATE * 2 * pieceSeconds;
    const pieces = [];
    for (let at = 0; at < bytes.length; at += size) { pieces.push(Buffer.from(bytes.subarray(at, at + size)).toString('base64')); }
    return pieces;
}

async function stream(target, service, requestId, pieces, lang = 'es') {
    for (const [seq, pcm] of pieces.entries()) {
        await bridge.handleVoiceStreamMessage(target, { requestId, lang, seq, pcm, ...(seq === pieces.length - 1 ? { end: true } : {}) }, () => service);
    }
}

const finals = (target) => target.sent.filter((message) => message.payload.final === true).map((message) => message.payload);

test('room handlers: guests are refused, status and download answer the asking peer with progress', async (t) => {
    t.after(() => bridge.resetVoiceSpeechBridgeForTests());
    const service = fakeService('absent');
    const guest = sender(false);
    await bridge.handleVoiceSpeechMessage(guest.value, { requestId: 'vs-1', action: 'download' }, () => service);
    assert.deepEqual(guest.sent, [{ type: 'voice-speech-status', payload: { requestId: 'vs-1', state: 'refused' } }]);
    await bridge.handleVoiceStreamMessage(guest.value, { requestId: 'vp-1', lang: 'es', seq: 0, pcm: 'AAAA', end: true }, () => service);
    assert.deepEqual(guest.sent.at(-1), { type: 'voice-stream-text', payload: { requestId: 'vp-1', final: true, ok: false, text: '', reason: 'refused' } });
    assert.equal(service.audio.length, 0);

    const local = sender();
    await bridge.handleVoiceSpeechMessage(local.value, { requestId: 'vs-2', action: 'status' }, () => service);
    assert.equal(local.sent.at(-1).payload.state, 'absent');
    assert.equal(local.sent.at(-1).payload.model.licence, 'CC-BY-4.0');
    assert.equal(service.warms, 1, '#692: the status request warms the engine');
    await bridge.handleVoiceSpeechMessage(local.value, { requestId: 'vs-3', action: 'download' }, () => service);
    const states = local.sent.slice(1).map((message) => message.payload.state);
    assert.ok(states.includes('downloading'));
    assert.equal(states.at(-1), 'ready');
    assert.ok(local.sent.every((message) => message.type === 'voice-speech-status'));
    await bridge.handleVoiceSpeechMessage(local.value, { requestId: 'bad id', action: 'status' }, () => service);
    assert.equal(local.sent.at(-1).payload.state, 'failed');
});

test('#1175 room handlers: the text so far after the pieces, then one final text; errors are named', async (t) => {
    t.after(() => bridge.resetVoiceSpeechBridgeForTests());
    const service = fakeService('ready', async (samples) => `texto de ${Math.round(samples.length / RATE)} s`);
    const local = sender();
    await stream(local.value, service, 'vp-2', piecesOf(3));
    const partials = local.sent.filter((message) => message.payload.final === false);
    assert.ok(partials.length >= 1, 'live text while the pieces arrive');
    assert.ok(local.sent.every((message) => message.type === 'voice-stream-text' && message.payload.requestId === 'vp-2'));
    assert.equal(finals(local).length, 1);
    assert.equal(finals(local)[0].ok, true);
    assert.match(finals(local)[0].text, /^texto de \d s$/);
    assert.ok(service.audio.every(([, lang]) => lang === 'es'));

    const outOfOrder = sender(true, 'peer-2');
    await bridge.handleVoiceStreamMessage(outOfOrder.value, { requestId: 'vp-3', lang: 'es', seq: 1, pcm: piecesOf(1)[0], end: true }, () => service);
    assert.deepEqual(finals(outOfOrder), [{ requestId: 'vp-3', final: true, ok: false, text: '', reason: 'failed', detail: 'out-of-order' }]);

    const missing = sender(true, 'peer-3');
    await stream(missing.value, fakeService('absent'), 'vp-4', piecesOf(1));
    assert.equal(finals(missing)[0].reason, 'model-missing');
    assert.equal(finals(missing).length, 1, 'answered once');

    const unavailable = sender(true, 'peer-4');
    await stream(unavailable.value, fakeService('unavailable'), 'vp-5', piecesOf(1));
    assert.equal(finals(unavailable)[0].reason, 'unavailable');

    const blank = sender(true, 'peer-5');
    await stream(blank.value, fakeService('ready', async () => ' [BLANK_AUDIO] '), 'vp-6', piecesOf(1));
    assert.equal(finals(blank)[0].reason, 'empty');

    // #692: silence never reaches the model.
    const hush = sender(true, 'peer-8');
    const quietService = fakeService('ready');
    const zeros = Buffer.from(new Uint8Array(RATE * 2)).toString('base64');
    await stream(hush.value, quietService, 'vp-8', [zeros, '']);
    assert.equal(finals(hush)[0].reason, 'empty');
    assert.equal(quietService.audio.length, 0);

    const broken = sender(true, 'peer-6');
    await stream(broken.value, fakeService('ready', async () => { throw new Error('engine crashed'); }), 'vp-7', piecesOf(1));
    assert.deepEqual(finals(broken)[0], { requestId: 'vp-7', final: true, ok: false, text: '', reason: 'failed', detail: 'engine crashed' });

    const malformed = sender(true, 'peer-9');
    await bridge.handleVoiceStreamMessage(malformed.value, { requestId: 'vp-9', lang: 'fr', seq: 0, pcm: 'AAAA' }, () => service);
    assert.equal(finals(malformed)[0].detail, 'malformed audio');
});

test('#1175 room handlers: a new press drops the one before it; no live text is sent after the final', async (t) => {
    t.after(() => bridge.resetVoiceSpeechBridgeForTests());
    const releases = [];
    const service = fakeService('ready', () => new Promise((resolve) => releases.push(() => resolve('tarde'))));
    const local = sender();
    const pieces = piecesOf(2, 1);
    await bridge.handleVoiceStreamMessage(local.value, { requestId: 'vp-a', lang: 'es', seq: 0, pcm: pieces[0] }, () => service);
    await waitFor(() => releases.length === 1, 'a run of the first press');
    // The key was pressed again (the first release was lost with a socket): the first press is forgotten.
    await bridge.handleVoiceStreamMessage(local.value, { requestId: 'vp-b', lang: 'es', seq: 0, pcm: pieces[0] }, () => service);
    await bridge.handleVoiceStreamMessage(local.value, { requestId: 'vp-a', lang: 'es', seq: 1, pcm: pieces[1], end: true }, () => service);
    assert.deepEqual(finals(local).map((payload) => [payload.requestId, payload.detail]), [['vp-a', 'out-of-order']]);
    const ending = bridge.handleVoiceStreamMessage(local.value, { requestId: 'vp-b', lang: 'es', seq: 1, pcm: pieces[1], end: true }, () => service);
    while (releases.length) { releases.shift()(); await new Promise((resolve) => setImmediate(resolve)); }
    await waitFor(() => finals(local).length === 2 || releases.length, 'the final of the second press');
    while (releases.length) { releases.shift()(); await new Promise((resolve) => setImmediate(resolve)); }
    await ending;
    const last = local.sent.findIndex((message) => message.payload.requestId === 'vp-b' && message.payload.final === true);
    assert.ok(last >= 0);
    assert.ok(local.sent.slice(last + 1).every((message) => message.payload.requestId !== 'vp-b'), 'nothing for the press after its final');
});

test('#1175 room handlers: more than two minutes is refused with the text so far', async (t) => {
    t.after(() => bridge.resetVoiceSpeechBridgeForTests());
    const service = fakeService('ready', async () => 'mucho texto');
    const local = sender();
    const three = piecesOf(3, 3)[0];
    let seq = 0;
    for (; seq < 40; seq++) {
        await bridge.handleVoiceStreamMessage(local.value, { requestId: 'vp-long', lang: 'es', seq, pcm: three }, () => service);
    }
    assert.equal(finals(local).length, 0, 'two minutes fit');
    await bridge.handleVoiceStreamMessage(local.value, { requestId: 'vp-long', lang: 'es', seq, pcm: three }, () => service);
    assert.equal(finals(local)[0].reason, 'too-long');
});

// ---- The scene's listener ------------------------------------------------------------------

function fakeMicrophone(log) {
    class FakeContext {
        constructor() { this.sampleRate = 48000; this.destination = {}; this.state = 'running'; }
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

/** A fake host: records the pieces and answers what `answer(piece)` returns (an array of payloads). */
function fakeTransport(options = {}) {
    const listeners = {};
    const transport = {
        pieces: [],
        modelState: options.modelState || 'ready',
        status: async () => ({ state: transport.modelState, model: { megabytes: 672 } }),
        download: async () => ({ state: 'ready' }),
        stream: (piece) => {
            transport.pieces.push(piece);
            for (const payload of (options.answer ? options.answer(piece) : [])) { listeners[piece.requestId]?.(payload); }
            return true;
        },
        onText: (requestId, listener) => { listeners[requestId] = listener; return () => { delete listeners[requestId]; transport.unsubscribed = (transport.unsubscribed || 0) + 1; }; },
        say: (requestId, payload) => listeners[requestId]?.(payload),
    };
    return transport;
}

function listenerWith(runtime, transport, events) {
    return runtime.__testing.createLocalSpeechListener(runtime.sandbox, {
        onStart: () => events.push('start'),
        onPartial: (text) => events.push(['partial', text]),
        onTranscribing: () => events.push('transcribing'),
        onFinal: (alternatives) => events.push(['final', Array.from(alternatives)]),
        onError: (code) => events.push(['error', code]),
        onModel: (status) => events.push(['model', status.state]),
        onEnd: (delivered) => events.push(['end', delivered]),
    }, () => transport);
}

const ended = (events) => events.some((event) => Array.isArray(event) && event[0] === 'end');

test('#1175 the scene\'s listener: model check, quarter-second pieces while recording, the live text, the final text to the chat', async () => {
    const log = {};
    const runtime = browserRuntime(fakeMicrophone(log));
    const events = [];
    const transport = fakeTransport({
        modelState: 'absent',
        answer: (piece) => (piece.end ? [{ requestId: piece.requestId, final: true, ok: true, text: ' abre el agent flow ' }] : []),
    });
    const listener = listenerWith(runtime, transport, events);
    assert.equal(listener.supported, true);

    assert.equal(listener.start('es'), true);
    await waitFor(() => events.length, 'model check');
    assert.deepEqual(JSON.parse(JSON.stringify(events)), [['model', 'absent']], 'no recording before the model is there');
    assert.equal(log.constraints, undefined, 'the microphone is not opened');

    transport.modelState = 'ready';
    events.length = 0;
    listener.start('es');
    await waitFor(() => events.includes('start'), 'recording');
    const block = () => log.processor.onaudioprocess({ inputBuffer: { getChannelData: () => tone(4096) } });
    for (let index = 0; index < 3; index++) { block(); }
    assert.equal(transport.pieces.length, 1, 'a piece once a quarter of a second is in (three 4096-sample blocks at 48 kHz)');
    const [first] = transport.pieces;
    assert.equal(first.seq, 0);
    assert.equal(first.lang, 'es');
    assert.equal(first.end, undefined);
    transport.say(first.requestId, { requestId: first.requestId, final: false, text: 'abre el' });
    for (let index = 0; index < 3; index++) { block(); }
    assert.equal(transport.pieces[1].seq, 1);
    assert.equal(transport.pieces[1].requestId, first.requestId);
    listener.stop();
    await waitFor(() => ended(events), 'final');
    assert.deepEqual(JSON.parse(JSON.stringify(events)), ['start', ['partial', 'abre el'], 'transcribing', ['final', ['abre el agent flow']], ['end', true]]);
    const last = transport.pieces.at(-1);
    assert.equal(last.end, true, 'the release ends the press');
    const samples = transport.pieces.reduce((sum, piece) => sum + Buffer.from(piece.pcm, 'base64').length / 2, 0);
    assert.equal(samples, Math.floor((6 * 4096) / 3), 'every sample went out once, at 16 kHz');
    assert.equal(transport.unsubscribed, 1);
    assert.ok(log.stopped && log.closed, 'the microphone and the audio context are released');
    assert.deepEqual(JSON.parse(JSON.stringify(listener.lastCapture().live)), { sent: 2, heard: 1 });
    assert.equal(listener.lastCapture().result, 'ok');
});

test('#1175 the scene\'s listener: an answer that never comes, a host error, and each way of recording nothing', async () => {
    const log = {};
    const runtime = browserRuntime({ ...fakeMicrophone(log) });
    const events = [];
    const transport = fakeTransport({ answer: (piece) => (piece.end && transport.reply ? [{ requestId: piece.requestId, final: true, ...transport.reply }] : []) });
    const listener = listenerWith(runtime, transport, events);
    const press = async (blocks, label) => {
        events.length = 0;
        listener.start('en');
        await waitFor(() => events.includes('start'), `${label}: recording`);
        blocks.forEach((block) => log.processor.onaudioprocess({ inputBuffer: { getChannelData: () => block } }));
        listener.stop();
        await waitFor(() => ended(events), label);
        return JSON.parse(JSON.stringify(events));
    };
    transport.reply = { ok: false, reason: 'empty', text: '' };
    assert.deepEqual(await press([tone(48000)], 'nothing said'), ['start', 'transcribing', ['error', 'no-speech'], ['end', false]]);
    transport.reply = { ok: false, reason: 'failed', detail: 'engine crashed', text: '' };
    assert.deepEqual(await press([tone(48000)], 'engine'), ['start', 'transcribing', ['error', 'local-failed'], ['end', false]]);
    assert.deepEqual(await press([tone(4096)], 'too short'), ['start', ['error', 'no-speech'], ['end', false]]);
    assert.equal(transport.pieces.at(-1).end, true, 'the host still hears the end of a press that is dropped');
    assert.deepEqual(await press([], 'no audio'), ['start', ['error', 'local-no-audio'], ['end', false]], 'the browser ran no audio (a suspended context)');
    assert.equal(listener.lastCapture().blocks, 0);
    assert.deepEqual(await press([new Float32Array(48000)], 'zeros'), ['start', ['error', 'local-silent'], ['end', false]], 'the microphone gave only silence');
    assert.equal(listener.lastCapture().peak, 0);
    assert.equal(listener.lastCapture().seconds, 1);
    runtime.sandbox.navigator.brave = { isBrave: async () => true };
    assert.deepEqual(await press([], 'brave no audio'), ['start', ['error', 'local-no-audio-brave'], ['end', false]]);
    assert.deepEqual(await press([new Float32Array(48000)], 'brave zeros'), ['start', ['error', 'local-silent-brave'], ['end', false]]);
    assert.equal(listener.lastCapture().brave, true);
});

test('the scene\'s local errors are worded in both languages', () => {
    const runtime = browserRuntime();
    const describe = runtime.__testing.describeRecognitionError;
    assert.match(describe('local-unavailable', 'es'), /no tiene el motor de voz\. Actualiza Code-XR \(make update\)/, '#1164: says what to do');
    assert.match(describe('local-too-long', 'en'), /two minutes/);
    assert.match(describe('local-silent-brave', 'es'), /desactiva los escudos para este sitio/, '#1164: Brave says which setting');
    assert.match(describe('local-no-audio-brave', 'en'), /brave:\/\/settings\/content\/autoplay/);
    assert.match(describe('local-silent', 'en'), /not muted/);
    assert.match(describe('local-failed', 'en', 'engine crashed'), /failed: engine crashed$/);
    assert.match(describe('local-disconnected', 'es', 'code 1006'), /se cortó mientras se transcribía \(code 1006\)/);
});

test('#1175 the speech engine bundle: Parakeet through sherpa-onnx\'s WebAssembly build, no Whisper left', () => {
    const engine = fs.readFileSync(path.join(projectRoot, 'src', 'core', 'voice', 'recognizerEngine.ts'), 'utf8');
    assert.match(engine, /modelType: 'nemo_transducer'/);
    assert.match(engine, /sherpa-onnx-wasm-nodejs\.js/);
    const voice = fs.readFileSync(path.join(projectRoot, 'src', 'core', 'voice', 'voiceEngine.ts'), 'utf8');
    assert.doesNotMatch(voice, /createTranscriber|automatic-speech-recognition/, 'the voice engine only speaks');
    const webpack = fs.readFileSync(path.join(projectRoot, 'webpack.config.js'), 'utf8');
    assert.match(webpack, /'speech\/recognizerEngine'/);
    assert.match(webpack, /to: 'speech\/sherpa-onnx\/\[name\]\[ext\]'/);
});
