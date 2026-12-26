/**
 * #1164 Code-XR's own voice: the protocol (requests, PCM at 22.05 kHz in
 * room-sized pieces), the host service (the voice downloaded only when asked,
 * pinned to a commit, synthesized through the engine bundle one sentence at a
 * time) with a fake fetch and a fake engine, and the room handler's rules
 * (only a peer on this computer).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const protocol = require(path.join(projectRoot, 'out', 'core', 'voice', 'voiceOutputProtocol.js'));
const localVoice = require(path.join(projectRoot, 'out', 'core', 'voice', 'localVoice.js'));
const { VOICE_ENGINE_FILE } = localVoice;
const bridge = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'voiceOutputBridge.js'));

function tempDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-voice-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function fakeFetch(calls, { failOn } = {}) {
    return async (url) => {
        calls.push(url);
        if (failOn && url.endsWith(failOn)) {
            return new Response('nope', { status: 404 });
        }
        return new Response(url.endsWith('.json') ? JSON.stringify({ file: path.basename(url) }) : 'x'.repeat(4000), { status: 200 });
    };
}

function engineDir(t) {
    const dir = tempDir(t);
    fs.writeFileSync(path.join(dir, VOICE_ENGINE_FILE), '// fake engine');
    return dir;
}

test('protocol: requests are validated and the text cleaned to one line of speech, no markup', () => {
    assert.deepEqual(protocol.parseVoiceRequest({ requestId: 'vt-1', action: 'status' }), { requestId: 'vt-1', action: 'status' });
    assert.deepEqual(protocol.parseVoiceRequest({ requestId: 'vt-2', action: 'speak', text: ' Hola\n<en>mundo</en> ', lang: 'es' }), { requestId: 'vt-2', action: 'speak', text: 'Hola en mundo /en', lang: 'es', stream: null });
    assert.equal(protocol.parseVoiceRequest({ requestId: 'vt-3', action: 'speak', text: '   ' }), null);
    assert.equal(protocol.parseVoiceRequest({ requestId: 'bad id', action: 'status' }), null);
    assert.equal(protocol.parseVoiceRequest({ requestId: 'vt-4', action: 'speak', text: 'x'.repeat(5000), lang: 'fr' }).text.length, protocol.VOICE_TEXT_MAX_CHARS);
    assert.equal(protocol.parseVoiceRequest({ requestId: 'vt-4', action: 'speak', text: 'hi', lang: 'fr' }).lang, 'en');
    assert.equal(protocol.parseVoiceRequest({ requestId: 'vt-5', action: 'speak', text: 'hi', stream: 'page-1' }).stream, 'page-1');
    assert.equal(protocol.parseVoiceRequest({ requestId: 'vt-5', action: 'speak', text: 'hi', stream: '<b>' }).stream, null);
    assert.deepEqual(protocol.parseVoiceRequest({ requestId: 'vt-6', action: 'hush', stream: 'page-1' }), { requestId: 'vt-6', action: 'hush', stream: 'page-1' });
    assert.equal(protocol.parseVoiceRequest({ requestId: 'vt-6', action: 'hush' }), null);
});

test('protocol: 44.1 kHz from the model becomes 22.05 kHz 16-bit PCM, in pieces under the room limit', () => {
    const second = Float32Array.from({ length: 44100 }, (_, index) => 0.5 * Math.sin((2 * Math.PI * 220 * index) / 44100));
    const pcm = protocol.toVoicePcm(second, 44100);
    assert.equal(pcm.length, 22050 * 2);
    assert.ok(Math.abs(pcm.readInt16LE(2 * 25)) > 1000, 'the signal is kept');
    const ten = protocol.toVoicePcm(new Float32Array(44100 * 10), 44100);
    const chunks = protocol.voicePcmChunks(ten);
    assert.equal(chunks.length, 4);
    assert.ok(chunks.every((chunk) => chunk.length < 200_000), 'each piece well under the 256 KB room limit');
    assert.equal(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk, 'base64'))).length, ten.length);
});

test('the host service: unavailable without the engine, absent until asked, a consented download pinned to a commit', async (t) => {
    const calls = [];
    const modelRoot = tempDir(t);
    assert.equal(localVoice.createLocalVoiceService({ engineDir: tempDir(t), modelRoot, fetchImpl: fakeFetch(calls) }).status().state, 'unavailable');
    const service = localVoice.createLocalVoiceService({ engineDir: engineDir(t), modelRoot, fetchImpl: fakeFetch(calls) });
    const absent = service.status();
    assert.equal(absent.state, 'absent');
    assert.deepEqual(absent.model, { label: 'Supertonic 2', megabytes: 264, source: 'huggingface.co/onnx-community/Supertonic-TTS-2-ONNX', licence: 'OpenRAIL-M' });
    assert.equal(calls.length, 0, 'asking for the status touches no network');
    const progress = [];
    const done = await service.download((status) => progress.push(status.state));
    assert.equal(done.state, 'ready');
    assert.equal(calls.length, protocol.VOICE_MODEL.files.length);
    assert.ok(calls.every((url) => url.startsWith(`https://huggingface.co/onnx-community/Supertonic-TTS-2-ONNX/resolve/${protocol.VOICE_MODEL.revision}/`)), 'pinned: a new upload cannot change what was consented to');
    assert.match(protocol.VOICE_MODEL.revision, /^[0-9a-f]{40}$/);
    for (const file of protocol.VOICE_MODEL.files) {
        assert.ok(fs.existsSync(path.join(localVoice.voiceModelDir(modelRoot), file)), file);
    }
    assert.ok(progress.every((state) => state === 'downloading'));
    assert.equal((await service.download()).state, 'ready', 'a second download is a no-op');
    assert.equal(calls.length, protocol.VOICE_MODEL.files.length);
});

test('a failed download says why and leaves nothing half-written', async (t) => {
    const modelRoot = tempDir(t);
    const service = localVoice.createLocalVoiceService({ engineDir: engineDir(t), modelRoot, fetchImpl: fakeFetch([], { failOn: 'voice_decoder.onnx_data' }) });
    const failed = await service.download();
    assert.equal(failed.state, 'failed');
    assert.match(failed.detail, /HTTP 404/);
    assert.ok(!fs.existsSync(`${localVoice.voiceModelDir(modelRoot)}.partial`));
    assert.ok(!fs.existsSync(localVoice.voiceModelDir(modelRoot)));
});

test('synthesis: only with the voice, through the engine bundle, one sentence at a time', async (t) => {
    const modelRoot = tempDir(t);
    const created = [];
    let running = 0;
    let overlap = false;
    const service = localVoice.createLocalVoiceService({
        engineDir: engineDir(t),
        modelRoot,
        fetchImpl: fakeFetch([]),
        loadEngine: () => ({
            createSynthesizer: async (options) => {
                created.push(options);
                return {
                    synthesize: async (text, lang) => {
                        running += 1;
                        overlap ||= running > 1;
                        await new Promise((resolve) => setTimeout(resolve, 5));
                        running -= 1;
                        return { audio: new Float32Array(441), sampleRate: 44100, text, lang };
                    },
                };
            },
        }),
    });
    await assert.rejects(service.synthesize('Hola.', 'es'), /the voice is absent/);
    await service.download();
    const [a, b] = await Promise.all([service.synthesize('Hola.', 'es'), service.synthesize('Hello.', 'en')]);
    assert.equal(a.audio.length, 441);
    assert.equal(b.sampleRate, 44100);
    assert.equal(overlap, false, 'one at a time');
    assert.equal(created.length, 1, 'the engine loads once');
    assert.equal(created[0].modelId, 'onnx-community/Supertonic-TTS-2-ONNX');
    assert.equal(created[0].voiceFile, path.join(localVoice.voiceModelDir(modelRoot), 'voices', 'F1.bin'));
});

function sender(local = true) {
    const sent = [];
    const others = [];
    return { sent, others, value: { peerId: 'peer-1', local, send: (message) => sent.push(message), broadcastToOthers: (message) => others.push(message) } };
}

function fakeService(state = 'ready') {
    let current = state;
    const said = [];
    return {
        said,
        warms: 0,
        status: () => ({ state: current, model: protocol.voiceModelSummary() }),
        download: async (onProgress) => { onProgress?.({ state: 'downloading', received: 1, total: 2 }); current = 'ready'; return { state: 'ready', model: protocol.voiceModelSummary() }; },
        synthesize: async (text, lang) => { said.push({ text, lang }); return { audio: new Float32Array(44100 * 6), sampleRate: 44100 }; },
        warm() { this.warms += 1; },
    };
}

test('room handler: a guest is refused; status, download and the audio of a sentence go to the asking peer', async () => {
    const service = fakeService('absent');
    const guest = sender(false);
    await bridge.handleVoiceOutputMessage(guest.value, { requestId: 'vt-1', action: 'speak', text: 'hola', lang: 'es' }, () => service);
    assert.deepEqual(guest.sent, [{ type: 'voice-tts-status', payload: { requestId: 'vt-1', state: 'refused' } }]);
    assert.equal(service.said.length, 0);

    const local = sender();
    await bridge.handleVoiceOutputMessage(local.value, { requestId: 'vt-2', action: 'status' }, () => service);
    assert.equal(local.sent.at(-1).payload.state, 'absent');
    assert.equal(local.sent.at(-1).payload.model.licence, 'OpenRAIL-M');
    assert.equal(service.warms, 1);
    await bridge.handleVoiceOutputMessage(local.value, { requestId: 'vt-3', action: 'speak', text: 'hola', lang: 'es' }, () => service);
    assert.deepEqual(local.sent.at(-1).payload, { requestId: 'vt-3', ok: false, reason: 'model-missing', state: 'absent' });
    await bridge.handleVoiceOutputMessage(local.value, { requestId: 'vt-4', action: 'download' }, () => service);
    assert.equal(local.sent.at(-1).payload.state, 'ready');
    local.sent.length = 0;
    await bridge.handleVoiceOutputMessage(local.value, { requestId: 'vt-5', action: 'speak', text: 'Ya está.', lang: 'es' }, () => service);
    assert.deepEqual(service.said, [{ text: 'Ya está.', lang: 'es' }]);
    assert.ok(local.sent.every((message) => message.type === 'voice-tts-audio' && message.payload.ok && message.payload.sampleRate === 22050));
    assert.deepEqual(local.sent.map((message) => [message.payload.index, message.payload.total]), [[0, 3], [1, 3], [2, 3]], 'six seconds in three pieces');
});

test('#1191 room handler: a sentence for the room reaches the others as audio only, and only the computer of the chat speaks or stops it', async () => {
    const service = fakeService();
    const local = sender();
    await bridge.handleVoiceOutputMessage(local.value, { requestId: 'vt-1', action: 'speak', text: 'Solo para mí.', lang: 'es' }, () => service);
    assert.deepEqual(local.others, [], 'no stream: nobody else gets it');
    await bridge.handleVoiceOutputMessage(local.value, { requestId: 'vt-2', action: 'speak', text: 'He leído el parser.', lang: 'es', stream: 'page-1' }, () => service);
    assert.deepEqual(local.others.map((message) => [message.type, message.payload.stream, message.payload.index, message.payload.total]),
        [0, 1, 2].map((index) => ['agent-voice-heard', 'page-1', index, 3]));
    assert.deepEqual(Object.keys(local.others[0].payload).sort(), ['index', 'pcm', 'sampleRate', 'stream', 'total']);
    assert.doesNotMatch(JSON.stringify(local.others), /parser/, 'never the words');
    assert.deepEqual(local.others.map((message) => message.payload.pcm), local.sent.slice(-3).map((message) => message.payload.pcm), 'the same audio');
    await bridge.handleVoiceOutputMessage(local.value, { requestId: 'vt-3', action: 'hush', stream: 'page-1' }, () => service);
    assert.deepEqual(local.others.at(-1), { type: 'agent-voice-hushed', payload: { stream: 'page-1' } });

    const guest = sender(false);
    await bridge.handleVoiceOutputMessage(guest.value, { requestId: 'vt-4', action: 'speak', text: 'hola', lang: 'es', stream: 'x' }, () => service);
    await bridge.handleVoiceOutputMessage(guest.value, { requestId: 'vt-5', action: 'hush', stream: 'page-1' }, () => service);
    assert.deepEqual(guest.others, []);
    assert.ok(guest.sent.every((message) => message.payload.state === 'refused'));
});

test('#1302 a full disk ends the download with its reason: the process goes on', { skip: process.platform !== 'linux' && 'needs /dev/full' }, async () => {
    const { downloadFile } = require('../../out/core/voice/localModelService.js');
    const uncaught = [];
    const note = (error) => uncaught.push(error.code);
    process.on('uncaughtException', note);
    try {
        let pieces = 0;
        const body = () => new ReadableStream({ pull(controller) { pieces += 1; if (pieces > 5) { controller.close(); } else { controller.enqueue(new Uint8Array(1 << 20)); } } });
        const outcome = await Promise.race([
            downloadFile(async () => new Response(body()), 'https://example.test/model', '/dev/full', () => undefined).then(() => 'done', (error) => error.code),
            new Promise((resolve) => setTimeout(resolve, 1000, 'still waiting')),
        ]);
        assert.deepEqual([outcome, uncaught], ['ENOSPC', []]);
    } finally {
        process.off('uncaughtException', note);
    }
});
