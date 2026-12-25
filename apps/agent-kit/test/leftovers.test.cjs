'use strict';

/** #1268, #1278: what a scene leaves behind on disk and in memory once it is closed. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createRuntime, core } = require('./helpers/runtimeHarness.cjs');
const { loadTs } = require('./helpers/loadTs.cjs');

const { Leftovers, appendToLog } = loadTs('runtime/leftovers.ts');

function storage(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-leftovers-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const hoursAgo = (file, hours) => {
        const date = new Date(Date.now() - hours * 3600 * 1000);
        fs.utimesSync(file, date, date);
        return file;
    };
    const analysis = (name, hours) => {
        const folder = path.join(dir, 'directoryAnalysis', name);
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, 'data.json'), '[]');
        return hoursAgo(folder, hours);
    };
    return { dir, analysis, hoursAgo, sceneFile: path.join(dir, 'scene.json') };
}

test('a closed scene takes its folder with it, and nothing that is not an analysis of the storage', async (t) => {
    const { dir, analysis, sceneFile } = storage(t);
    const [closed, other] = [analysis('closed', 0), analysis('other', 0)];
    const leftovers = new Leftovers(dir, sceneFile);
    const graphs = path.join(dir, 'dependency-graphs');
    fs.mkdirSync(path.join(graphs, 'session-1'), { recursive: true });
    await leftovers.remove({ analysisDir: closed, sessionId: 'session-1' });
    for (const analysisDir of [dir, path.join(dir, 'directoryAnalysis'), path.join(other, 'inside'), os.tmpdir(), null]) {
        for (const sessionId of ['..', '', '../directoryAnalysis', null]) {
            await leftovers.remove({ analysisDir, sessionId });
        }
    }
    assert.deepEqual([fs.existsSync(closed), fs.existsSync(other), fs.readdirSync(graphs)], [false, true, []]);
});

test('what killed processes left goes a day later, never the open scene or a recent one', async (t) => {
    const { dir, analysis, hoursAgo, sceneFile } = storage(t);
    analysis('abandoned', 30);
    analysis('recent', 3);
    fs.writeFileSync(sceneFile, JSON.stringify({ url: 'http://127.0.0.1:1', pid: process.pid, analysisDir: analysis('open', 500) }));
    const names = [1, 2, 3].map((n) => path.join(os.tmpdir(), `codexr-${String(process.pid).padStart(15, '0')}${n}.sock`));
    const skip = process.platform === 'win32';
    const attended = net.createServer();
    if (!skip) {
        attended.listen(names[0]);
        await once(attended, 'listening');
        fs.writeFileSync(names[1], '');
        fs.writeFileSync(names[2], '');
        hoursAgo(names[0], 5);
        hoursAgo(names[1], 5);
    }
    t.after(() => { attended.close(); names.forEach((name) => fs.rmSync(name, { force: true })); });
    await new Leftovers(dir, sceneFile).sweep();
    assert.deepEqual(fs.readdirSync(path.join(dir, 'directoryAnalysis')).sort(), ['open', 'recent']);
    if (!skip) {
        assert.deepEqual(names.map((name) => fs.existsSync(name)), [true, false, true], 'one attended, one abandoned, one new');
    }
});

test('the log starts again when it is long, and a log that cannot be written breaks nothing', (t) => {
    const { dir } = storage(t);
    const file = path.join(dir, 'codexr.log');
    fs.writeFileSync(file, 'x'.repeat(6 * 1024 * 1024));
    appendToLog(file)('new');
    assert.equal(fs.readFileSync(file, 'utf8'), 'new\n');
    assert.equal(fs.statSync(`${file}.old`).size, 6 * 1024 * 1024);
    appendToLog(path.join(dir, 'nowhere', 'codexr.log'))('lost');
});

test('#1278 a closed scene stops watching its folder, when another takes its place and on stop', async () => {
    const kit = await createRuntime();
    try {
        const { SessionWatcherManager } = core('analysis/watchers/sessionWatcherManager.ts');
        const { UnifiedSessionRegistry } = core('analysis/session/sessionRegistry.ts');
        const registry = UnifiedSessionRegistry.getInstance(null);
        registry.getSession = (id) => registry.getAllSessions().find((session) => session.id === id);
        const stopped = [];
        SessionWatcherManager.stopSession = async (id) => { stopped.push(id); return true; };
        await kit.analyze();
        await kit.analyze();
        assert.deepEqual(stopped, ['session-4100']);
        await kit.runtime.stopScene();
        assert.deepEqual(stopped, ['session-4100', 'session-4101']);
        assert.deepEqual(kit.servers.map((server) => server.calls.filter(([name]) => name === 'stop').length), [1, 1]);
    } finally {
        await kit.close();
    }
});
