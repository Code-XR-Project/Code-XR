'use strict';

/**
 * What a runtime leaves on disk about its scene (`scene.json` for `codexr
 * status` and the project's other chats, #1126, #1188; the live state the MCP
 * read tools follow), and how it treats the scene of another process.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { createRuntime, core } = require('./helpers/runtimeHarness.cjs');
const { loadTs } = require('./helpers/loadTs.cjs');

const { askSceneLink, SceneLink } = loadTs('runtime/sceneLink.ts');

let kit;
const children = [];
test.before(async () => { kit = await createRuntime({ followContext: () => ({ clientName: 'claude-code', envSessionId: 'chat-env' }) }); });
test.after(async () => {
    children.forEach((child) => child.kill('SIGKILL'));
    await kit.close();
});

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const record = () => read(kit.paths.sceneFile);
const state = () => read(kit.paths.stateFile);

/** Another program: it serves a page, or only lives (`serves: false`), for `ms`. */
async function otherProcess({ serves = true, ms = 60_000 } = {}) {
    const child = spawn(process.execPath, ['-e', `
        const say = (port) => process.stdout.write(String(port) + '\\n');
        ${serves ? "const s = require('node:http').createServer((q, r) => r.end()).listen(0, '127.0.0.1', () => say(s.address().port));" : 'say(1);'}
        setTimeout(() => process.exit(0), ${ms});
    `], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(child);
    const [port] = await once(child.stdout, 'data');
    return { child, url: `http://127.0.0.1:${String(port).trim()}` };
}

function writeRecordOf(other, extra = {}) {
    fs.mkdirSync(path.dirname(kit.paths.sceneFile), { recursive: true });
    fs.writeFileSync(kit.paths.sceneFile, JSON.stringify({ url: other.url, pid: other.child.pid, target: kit.root, ...extra }));
}

test('with no scene: an empty live state and no record', () => {
    assert.equal(state().analysisDir, null);
    assert.equal(fs.existsSync(kit.paths.sceneFile), false);
});

test('a scene of another process is told, asked and left alone', async () => {
    const other = await otherProcess();
    const asked = [];
    const link = await SceneLink.open(async (request) => { asked.push(request); return 'from the other'; });
    writeRecordOf(other, { link: link.address });
    const status = await kit.runtime.status();
    assert.deepEqual([status.scene.url, status.servedHere, status.viewers], [other.url, false, null]);
    assert.equal(await kit.runtime.askOwner({ tool: 'run_command', args: { args: 'share' } }), 'from the other');
    assert.deepEqual(asked, [{ tool: 'run_command', args: { args: 'share' } }]);
    link.close();
    assert.equal(await kit.runtime.askOwner({ tool: 'run_command', args: {} }), null, 'it does not answer');
    writeRecordOf(other);
    assert.equal(await kit.runtime.askOwner({ tool: 'run_command', args: {} }), null, 'one from before the link');
    assert.equal(other.child.exitCode ?? other.child.signalCode, null);
});

test('before a new scene, the one of a process that serves and does not answer is stopped', async () => {
    const other = await otherProcess();
    writeRecordOf(other);
    const gone = once(other.child, 'exit');
    await kit.runtime.takePlace();
    // Windows has no signals: the process is ended, with code 1.
    assert.deepEqual(await gone, process.platform === 'win32' ? [1, null] : [null, 'SIGTERM']);
});

test('one that is closing gets its time, and a program that serves nothing is not touched', async () => {
    const closing = await otherProcess({ ms: 400 });
    writeRecordOf(closing, { link: { path: '/nowhere', token: 'x' } });
    const gone = once(closing.child, 'exit');
    await kit.runtime.takePlace();
    assert.deepEqual(await gone, [0, null], 'it ended by itself');
    const stranger = await otherProcess({ serves: false });
    writeRecordOf(stranger);
    await kit.runtime.takePlace();
    assert.equal(stranger.child.exitCode ?? stranger.child.signalCode, null);
    fs.rmSync(kit.paths.sceneFile);
});

test('its own scene: the record, with who opened it and where to ask, and the live state', async () => {
    kit.runtime.setAnswerOthers(async ({ args }) => `answer to ${args.args}`);
    const scene = await kit.analyze();
    const { startedAt, owner, link, ...written } = record();
    assert.deepEqual(written, {
        url: 'http://127.0.0.1:4100', serverId: kit.servers[0].id, target: kit.root, analysisDir: kit.servers[0].analysisDir,
        depth: 'normal', files: 2, pid: process.pid,
    }, 'and nothing of how it was made');
    assert.equal(scene.url, written.url);
    assert.ok(Date.parse(startedAt) <= Date.now());
    assert.equal(owner.sessionId, 'chat-env');
    assert.ok(owner.ancestors.length > 0 && owner.ancestors.length <= 3);
    assert.equal(await askSceneLink(link, { tool: 'run_command', args: { args: 'status' } }), 'answer to status');
    assert.equal(await kit.runtime.askOwner({ tool: 'run_command', args: {} }), null, 'it is the one to ask');
    const { revision, ...live } = state();
    assert.deepEqual([live.analysisDir, live.targetRoot, live.refreshState, live.following], [kit.servers[0].analysisDir, kit.root, 'settled', true]);
    await kit.analyze();
    assert.ok(state().revision > revision);
    assert.deepEqual(record().link, link, 'the same address for its next scene');
});

test('#1395: status counts the files the watcher has measured since, in this window and in the others', async () => {
    const data = path.join(state().analysisDir, 'data.json');
    const before = fs.readFileSync(data, 'utf8');
    fs.writeFileSync(data, JSON.stringify([{ filePath: 'a.py' }]));
    assert.equal((await kit.runtime.status()).scene.files, 1);
    const mine = record();
    const other = await otherProcess();
    writeRecordOf(other, { analysisDir: state().analysisDir, files: 2 });
    const { scene } = kit.runtime;
    kit.runtime.scene = null;
    assert.equal((await kit.runtime.status()).scene.files, 1, 'seen from another window');
    fs.writeFileSync(data, '[{"filePath": "a');
    assert.equal((await kit.runtime.status()).scene.files, 2, 'half written: the number noted at launch');
    kit.runtime.scene = scene;
    fs.writeFileSync(data, before);
    fs.writeFileSync(kit.paths.sceneFile, JSON.stringify(mine));
});

test('stopped, the record goes and who asks is told there is no scene; never the record of another process', async () => {
    const { link } = record();
    assert.deepEqual(await kit.runtime.stopScene(), { stopped: true, url: 'http://127.0.0.1:4101', servedBy: 'this' });
    assert.equal(fs.existsSync(kit.paths.sceneFile), false);
    assert.equal(state().analysisDir, null);
    assert.equal(await askSceneLink(link, { tool: 'run_command', args: {} }), null);

    await kit.analyze();
    const other = await otherProcess();
    writeRecordOf(other);
    await kit.runtime.stopScene();
    assert.equal(record().pid, other.child.pid);
    assert.deepEqual(await kit.runtime.stopScene(), { stopped: true, url: other.url, servedBy: other.child.pid });
});

test('#1280: the same settings, which every Tab brings, do not wait for the analysis in progress; new ones do', async () => {
    const { AnalysisOrchestrator } = core('analysis/analysisOrchestrator.ts');
    const { orchestrateAnalysis } = AnalysisOrchestrator;
    let finish;
    AnalysisOrchestrator.orchestrateAnalysis = async (...args) => {
        await new Promise((resolve) => { finish = resolve; });
        return orchestrateAnalysis(...args);
    };
    const done = [];
    const scene = kit.analyze().then(() => done.push('scene'));
    await kit.runtime.applySettings({ ...kit.settings }).then(() => done.push('same'));
    const made = kit.runtime.made().then(() => done.push('made'));
    const changed = kit.runtime.applySettings({ ...kit.settings, name: 'Ada' }).then(() => done.push('changed'));
    assert.equal(kit.runtime.currentSettings().name, 'Ada', 'the next change is made on top of this one');
    while (!finish) { await new Promise(setImmediate); }
    finish();
    await Promise.all([scene, made, changed]);
    AnalysisOrchestrator.orchestrateAnalysis = orchestrateAnalysis;
    assert.equal(done[0], 'same');
    assert.deepEqual([...done].sort(), ['changed', 'made', 'same', 'scene']);
    assert.equal(kit.runtime.currentSettings().name, 'Ada');
    await kit.runtime.stopScene();
});

test('#1262: while an analysis runs the record says who makes the scene, also when nobody typed /code-xr', async () => {
    const { AnalysisOrchestrator } = core('analysis/analysisOrchestrator.ts');
    const { orchestrateAnalysis } = AnalysisOrchestrator;
    let during;
    AnalysisOrchestrator.orchestrateAnalysis = async (...args) => { during = record(); return orchestrateAnalysis(...args); };
    await kit.analyze();
    AnalysisOrchestrator.orchestrateAnalysis = orchestrateAnalysis;
    assert.deepEqual([during.pid, during.url], [process.pid, undefined]);
    assert.ok(during.link);
});

test('#1263: a window that lost the place while it was suspended does not take it back with its next change', async () => {
    const other = await otherProcess();
    writeRecordOf(other);
    const before = state();
    await kit.runtime.publish();
    assert.equal(record().pid, other.child.pid);
    assert.deepEqual(state(), before);
    fs.rmSync(kit.paths.sceneFile);
    await kit.runtime.stopScene();
});

test('the question about the Python environment names the version the set-up accepts', async () => {
    const { NEEDED_PYTHON } = core('python-env/pythonPackageManifest.ts');
    const { pythonReady } = kit.runtime;
    kit.runtime.pythonReady = () => false;
    try {
        await assert.rejects(kit.analyze(), (error) => {
            assert.ok(error.message.includes(`needs ${NEEDED_PYTHON}`), error.message);
            return true;
        });
    } finally {
        kit.runtime.pythonReady = pythonReady;
    }
    const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    assert.doesNotMatch(cli, /Python 3\.\d/, 'the command line asks with the same constant');
});
