/**
 * #1164 (Brave report): the speech engine runs in a worker thread of its own, so the analysis server keeps answering
 * its sockets while Whisper or Supertonic compute. A fake engine bundle stands in for dist/speech/whisperEngine.js.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { loadEngineInWorker, defaultEngineThreads } = require(path.join(projectRoot, 'out', 'core', 'voice', 'engineWorker.js'));

function fakeEngine(t, body) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-engine-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'whisperEngine.js');
    fs.writeFileSync(file, body);
    return file;
}

const ENGINE = `
const { threadId } = require('worker_threads');
function busy(ms) { const end = Date.now() + ms; while (Date.now() < end) { /* computing */ } }
exports.createTranscriber = async (options) => {
    if (options.modelId === 'broken') { throw new Error('no such model'); }
    return { async transcribe(audio, lang) { busy(300); if (lang === 'xx') { throw new Error('bad language'); } return lang + ':' + audio.length + ':' + options.modelId + ':' + (threadId > 0); } };
};
exports.createSynthesizer = async (options) => ({
    async synthesize(text, lang) { busy(50); return { audio: Float32Array.from(text, (c) => c.charCodeAt(0) / 1000), sampleRate: options.steps * 1000 }; },
});
`;

test('a transcription runs off the main thread, which keeps its timers', async (t) => {
    const engine = loadEngineInWorker(fakeEngine(t, ENGINE));
    const transcriber = await engine.createTranscriber({ modelRoot: '/m', modelId: 'small', dtype: 'q8', threads: 2 });
    t.after(() => transcriber.release());
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    const audio = new Float32Array(16000);
    const text = await transcriber.transcribe(audio, 'es');
    clearInterval(timer);
    assert.equal(text, 'es:16000:small:true', 'computed in a worker thread');
    assert.equal(audio.length, 16000, 'the caller keeps its samples (a copy is transferred)');
    assert.ok(ticks >= 8, `the main thread was free while it computed (${ticks} ticks in ~300 ms)`);
    await assert.rejects(transcriber.transcribe(new Float32Array(10), 'xx'), /bad language/);
    assert.equal(await transcriber.transcribe(new Float32Array(5), 'en'), 'en:5:small:true', 'an error does not end the worker');
});

test('a load failure, a synthesizer, and release', async (t) => {
    const engine = loadEngineInWorker(fakeEngine(t, ENGINE));
    await assert.rejects(engine.createTranscriber({ modelRoot: '/m', modelId: 'broken', dtype: 'q8', threads: 1 }), /no such model/);
    const voice = await engine.createSynthesizer({ modelRoot: '/m', modelId: 'tts', threads: 1, voiceFile: '/v', steps: 22, speed: 1 });
    const spoken = await voice.synthesize('hola', 'es');
    assert.equal(spoken.sampleRate, 22000);
    assert.equal(spoken.audio.length, 4);
    await voice.release();
    await assert.rejects(voice.synthesize('otra', 'es'), /stopped/);
});

test('up to eight engine threads, leaving one core free', () => {
    assert.deepEqual([1, 2, 4, 9, 24].map((count) => defaultEngineThreads(count)), [1, 1, 3, 8, 8]);
});
