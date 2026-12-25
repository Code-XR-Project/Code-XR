'use strict';

/**
 * Stopping a scene served by another codexr process (#1126, KX3): SIGTERM,
 * wait, kill only when it hangs; and the SessionEnd hook's ownership rule.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { loadTs } = require('./helpers/loadTs.cjs');

const { stopSceneProcess, ownedBySession, processAncestors, parentPid, readRawSceneRecord, writeSceneRecord, SYSTEM_PROCESS_OPS } = loadTs('runtime/sceneStop.ts');
const { findScene } = loadTs('runtime/projectScene.ts');

const sceneFile = (record) => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-stop-')), 'scene.json');
    if (record) {
        fs.writeFileSync(file, JSON.stringify(record));
    }
    return file;
};

/** A fake process table: SIGTERM ends a process unless it is stubborn. */
function fakeOps({ stubborn = false } = {}) {
    const alive = new Set([4242]);
    const signals = [];
    return {
        signals,
        ops: {
            alive: (pid) => alive.has(pid),
            signal: (pid, signal) => { signals.push(signal); if (signal === 'SIGKILL' || !stubborn) { alive.delete(pid); } },
            sleep: async () => undefined,
            answers: async () => true,
        },
    };
}

test('no record, or a record of this very process: nothing is signalled', async () => {
    const { ops, signals } = fakeOps();
    assert.equal((await stopSceneProcess(sceneFile(null), { ops })).stopped, false);
    assert.equal((await stopSceneProcess(sceneFile({ url: 'u', pid: 4242 }), { ops, selfPid: 4242 })).stopped, false);
    assert.deepEqual(signals, []);
});

test('a record whose process is gone is removed', async () => {
    const file = sceneFile({ url: 'u', pid: 999999 });
    const result = await stopSceneProcess(file, { ops: { alive: () => false, signal: () => assert.fail('no signal'), sleep: async () => undefined } });
    assert.equal(result.stopped, false);
    assert.equal(fs.existsSync(file), false);
});

test('#1260: the number of a killed process, now another program\'s: it is never signalled, and the record goes', async () => {
    const stranger = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const taken = net.createServer().listen(0, '127.0.0.1');
    await Promise.all([once(stranger, 'spawn'), once(taken, 'listening')]);
    const busy = `http://127.0.0.1:${taken.address().port}`;
    try {
        for (const record of [
            { url: 'http://127.0.0.1:1', pid: stranger.pid },
            { url: 'not an address', pid: stranger.pid },
            // Its port may be another program's by now too; its link's address never is.
            { url: busy, pid: stranger.pid, link: { path: process.platform === 'win32' ? '\\\\.\\pipe\\codexr-gone' : '/nowhere/codexr-gone.sock', token: 'x' } },
        ]) {
            const file = sceneFile(record);
            assert.equal(await findScene(file), null, record.url);
            assert.equal((await stopSceneProcess(file, { timeoutMs: 300 })).stopped, false, record.url);
            assert.equal(fs.existsSync(file), false);
        }
        assert.equal(stranger.exitCode ?? stranger.signalCode, null);
        assert.equal((await findScene(sceneFile({ url: busy, pid: stranger.pid }))).url, busy, 'one that answers is there');
    } finally {
        stranger.kill('SIGKILL');
        taken.close();
    }
});

test('AI-24: who reads the scene record while it is written again finds the old one or the new one', async () => {
    const file = sceneFile({ url: 'old', pid: 1 });
    let reads = 0;
    for (let round = 0; round < 50; round += 1) {
        let written = false;
        const writing = writeSceneRecord(file, { url: `round-${round}`, pid: 1, padding: 'x'.repeat(400) }).finally(() => { written = true; });
        while (!written) {
            assert.notEqual(readRawSceneRecord(file), null, `round ${round}`);
            reads += 1;
            await new Promise(setImmediate);
        }
        await writing;
        assert.equal(readRawSceneRecord(file).url, `round-${round}`);
    }
    assert.ok(reads > 50);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['scene.json'], 'nothing is left beside it');
});

test('AI-24: a record that names no process signals nobody: 0 is this process\' own group', async () => {
    for (const pid of [0, -1, 1.5]) {
        const signals = [];
        const ops = { ...SYSTEM_PROCESS_OPS, signal: (...signal) => { signals.push(signal); } };
        const file = sceneFile({ url: 'u', pid });
        assert.equal((await stopSceneProcess(file, { ops, timeoutMs: 100, force: false })).stopped, false, String(pid));
        assert.deepEqual(signals, []);
        assert.equal(fs.existsSync(file), false);
    }
});

test('SIGTERM stops a well-behaved server; a hanging one is killed, unless force is false', async () => {
    let fake = fakeOps();
    const file = sceneFile({ url: 'http://127.0.0.1:3000', pid: 4242 });
    assert.deepEqual(await stopSceneProcess(file, { ops: fake.ops, timeoutMs: 300 }), { stopped: true, url: 'http://127.0.0.1:3000', pid: 4242, forced: false });
    assert.deepEqual(fake.signals, ['SIGTERM']);
    assert.equal(fs.existsSync(file), false);
    fake = fakeOps({ stubborn: true });
    const forced = await stopSceneProcess(sceneFile({ url: 'u', pid: 4242 }), { ops: fake.ops, timeoutMs: 300 });
    assert.equal(forced.forced, true);
    assert.deepEqual(fake.signals, ['SIGTERM', 'SIGKILL']);
    fake = fakeOps({ stubborn: true });
    const gentle = await stopSceneProcess(sceneFile({ url: 'u', pid: 4242 }), { ops: fake.ops, timeoutMs: 300, force: false });
    assert.deepEqual([gentle.stopped, gentle.forced, fake.signals], [true, false, ['SIGTERM']]);
});

test('accept refuses a scene of another session', async () => {
    const fake = fakeOps();
    const result = await stopSceneProcess(sceneFile({ url: 'u', pid: 4242, owner: { sessionId: 'a', ancestors: [] } }), { ops: fake.ops, accept: (record) => ownedBySession(record.owner, 'b', []) });
    assert.equal(result.stopped, false);
    assert.deepEqual(fake.signals, []);
});

test('ownership: same session id; else the agent process shared at the top of both trees', () => {
    assert.equal(ownedBySession(undefined, 's', [10]), false, 'an old record without an owner is never stopped by a hook');
    assert.equal(ownedBySession({ sessionId: 's', ancestors: [] }, 's', []), true);
    assert.equal(ownedBySession({ sessionId: 's', ancestors: [10] }, 'other', [10]), false, 'a known other session wins over the tree');
    // MCP server: its parent is Claude Code (pid 10), the hook's grandparent is too.
    assert.equal(ownedBySession({ sessionId: null, ancestors: [10, 5, 1] }, 's', [20, 10, 5]), true);
    // codexr analyze in Claude's Bash: parent the shell (30), grandparent Claude (10).
    assert.equal(ownedBySession({ sessionId: null, ancestors: [30, 10, 5] }, 's', [20, 10, 5]), true);
    // Another Claude Code (11) in another terminal (6): only the login shell (5) is shared, three levels up.
    assert.equal(ownedBySession({ sessionId: null, ancestors: [11, 6, 5] }, 's', [20, 10, 5]), false);
});

test('process ancestry: this process\' parent, a fake chain, and the real chain of a child', async () => {
    assert.equal(parentPid(process.pid), process.ppid);
    const chain = { 50: 40, 40: 30, 30: 1 };
    assert.deepEqual(processAncestors(50, 6, (pid) => chain[pid] ?? null), [40, 30]);
    assert.deepEqual(processAncestors(50, 1, (pid) => chain[pid] ?? null), [40]);
    if (process.platform !== 'win32') {
        const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)']);
        try {
            await new Promise((resolve) => child.once('spawn', resolve));
            assert.equal(processAncestors(child.pid, 1)[0], process.pid);
        } finally {
            child.kill();
        }
    }
});

test('readRawSceneRecord ignores what is not a scene record', () => {
    assert.equal(readRawSceneRecord(sceneFile({ url: 1, pid: 'x' })), null);
    assert.equal(readRawSceneRecord(path.join(os.tmpdir(), 'nope', 'scene.json')), null);
});

test('#1261: a scene is not taken for gone because the process that asks was busy', async (t) => {
    const { linkIsAttended } = loadTs('runtime/sceneStop.ts');
    const { SceneLink } = loadTs('runtime/sceneLink.ts');
    const link = await SceneLink.open(async () => null);
    t.after(() => link.close());
    const attended = [];
    for (let round = 0; round < 5; round++) {
        const asked = linkIsAttended(link.address);
        for (const end = Date.now() + 450; Date.now() < end;) { /* a long analysis step */ }
        attended.push(await asked);
    }
    assert.deepEqual(attended, [true, true, true, true, true]);
});
