'use strict';

/**
 * One scene per project with several windows at the same time (#1262,
 * #1263): two that ask for it at once, one that waits for the scene another
 * is making, and what happens when that one fails, is killed or is suspended.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadTs } = require('./helpers/loadTs.cjs');
const { startWindow } = require('./helpers/sceneWindow.cjs');

/** Two windows of a project; `making` says the first one is already making the scene. */
async function twoWindows(t, { making = true, renameMs = 0 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-windows-'));
    const sceneFile = path.join(dir, 'scene.json');
    const windows = await Promise.all(['A', 'B'].map((name) => startWindow(sceneFile, name, name === 'B' ? renameMs : 0)));
    t.after(async () => {
        await Promise.all(windows.map(({ child }) => {
            const gone = child.exitCode ?? child.signalCode ?? once(child, 'exit');
            child.kill('SIGKILL');
            return gone;
        }));
        fs.rmSync(dir, { recursive: true, force: true });
    });
    if (making) {
        assert.equal(await windows[0].run('takePlace'), true);
    }
    return [...windows, sceneFile];
}

const settled = (promise, ms) => Promise.race([promise.then(() => true), new Promise((resolve) => { setTimeout(resolve, ms, false); })]);

for (const renameMs of [0, 300]) {test(`two windows that ask for the scene at once: one makes it, the other one uses it${renameMs ? ', also where writing a file is slow' : ''}`, async (t) => {
    const [a, b] = await twoWindows(t, { making: false, renameMs });
    const places = await Promise.all([a.run('takePlace'), b.run('takePlace')]);
    assert.deepEqual([...places].sort(), [false, true]);
    const [first, second] = places[0] ? [a, b] : [b, a];
    const asked = second.ask('');
    assert.equal(await settled(asked, 300), false, 'it waits for the scene');
    await first.serve();
    assert.equal(await asked, first === a ? 'A: ' : 'B: ');
});}

test('while a scene is made, what does not need it is not kept waiting', async (t) => {
    const [a, b] = await twoWindows(t);
    for (const [typed, tool] of [['status'], ['config palette'], [undefined, 'plugin_event']]) {
        assert.equal(await settled(b.ask(typed, tool), 2000), true, typed ?? tool);
    }
    const stop = b.ask('stop');
    assert.equal(await settled(stop, 300), false, 'stop does: it stops that scene');
    await a.serve();
    assert.equal(await stop, 'A: stop');
});

test('a scene that is not made in the end leaves its place to who waited', async (t) => {
    const [a, b, sceneFile] = await twoWindows(t);
    assert.equal(await b.run('takePlace'), false);
    const asked = b.ask('');
    assert.equal(await settled(asked, 200), false);
    await a.run('write', null, null);
    assert.equal(await asked, null);
    assert.equal(fs.existsSync(sceneFile), false);
    assert.equal(await b.run('takePlace'), true);
    // And a window that closes takes nobody else's record away.
    await a.run('write', null, null);
    assert.equal(JSON.parse(fs.readFileSync(sceneFile, 'utf8')).pid, b.pid);
});

test('a window killed while it makes the scene leaves its place too', async (t) => {
    const [a, b] = await twoWindows(t);
    const asked = b.ask('');
    assert.equal(await settled(asked, 200), false);
    a.child.kill('SIGKILL');
    assert.equal(await asked, null);
    assert.equal(await b.run('takePlace'), true);
});

test('#1263: a suspended window is asked for a moment only, loses the place and is not closed', { skip: process.platform === 'win32' && 'no Ctrl+Z on Windows' }, async (t) => {
    const [a, b, sceneFile] = await twoWindows(t);
    await a.serve();
    a.child.kill('SIGSTOP');
    assert.equal(await settled(b.ask(''), 5000), true, 'it does not wait for ever');
    assert.equal(await settled(b.ask('', 'plugin_event'), 1000), true, 'nor does the next Tab');
    const place = b.run('takePlace');
    assert.equal(await settled(place, 2000), true);
    assert.equal(await place, true);
    assert.equal(JSON.parse(fs.readFileSync(sceneFile, 'utf8')).pid, b.pid);
    await b.serve();
    a.child.kill('SIGCONT');
    // Awake again it has its own scene, and does not take the place back when it closes it.
    await a.run('write', null, null);
    assert.equal(await a.ask('status'), 'B: status');
});

test('#1263: an answer that takes long is waited for', async (t) => {
    const [a, b] = await twoWindows(t);
    await a.serve();
    assert.equal(await b.ask('slow'), 'A: slow');
});

test('the claim of a window that is gone, or that never says it makes a scene, does not stop the next one', async (t) => {
    const [a, b, sceneFile] = await twoWindows(t);
    assert.equal(fs.readFileSync(`${sceneFile}.claim`, 'utf8'), String(a.pid));
    await a.serve();
    assert.equal(fs.existsSync(`${sceneFile}.claim`), false, 'the scene is there: the claim is over');
    a.child.kill('SIGKILL');
    await once(a.child, 'exit');
    fs.writeFileSync(`${sceneFile}.claim`, String(a.pid));
    assert.equal(await b.run('takePlace'), true);
});

test('#1334 a scene file that cannot be written leaves the place to the next window, and to this one later', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-refused-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sceneFile = path.join(dir, 'scene.json');
    const { ProjectScene } = loadTs('runtime/projectScene.ts');
    const scene = new ProjectScene(sceneFile, () => false);
    // As on Windows while an antivirus holds the file.
    const refused = t.mock.method(fs.promises, 'rename', async () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }); });
    await assert.rejects(scene.takePlace(), /operation not permitted/);
    refused.mock.restore();
    assert.deepEqual([scene.isMaking, fs.existsSync(`${sceneFile}.claim`)], [false, false]);
    assert.equal(await scene.takePlace(), true);
});
