'use strict';

/**
 * Nothing outlives the chat (#1126, KX3): the MCP server exits when its
 * client closes stdin or hangs up, and `codexr stop` stops a scene another
 * codexr process serves; as a SessionEnd hook, only its own session's.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startMcp, KIT_BIN } = require('./helpers/mcpClient.cjs');
const { loadTs } = require('./helpers/loadTs.cjs');

const { projectPaths } = loadTs('host/kitPaths.ts');
const skip = fs.existsSync(KIT_BIN) ? false : 'dist/codexr.js is not built (npm run build)';
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const exitedWithin = (child, ms) => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
        resolve(true);
        return;
    }
    const timer = setTimeout(() => resolve(false), ms);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
});

async function initialized(client) {
    await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kit-test', version: '0' } });
}

test('codexr mcp exits when the client closes stdin', { skip }, async () => {
    const client = startMcp({ root: tmp('codexr-life-project-'), env: { CODEXR_HOME: tmp('codexr-life-home-') } });
    await initialized(client);
    client.child.stdin.end();
    assert.equal(await exitedWithin(client.child, 8000), true, 'the server is gone');
    assert.equal(client.child.exitCode, 0);
});

test('codexr mcp exits when the terminal hangs up (SIGHUP)', { skip: skip || (process.platform === 'win32' ? 'no SIGHUP on Windows' : false) }, async () => {
    const client = startMcp({ root: tmp('codexr-life-project-'), env: { CODEXR_HOME: tmp('codexr-life-home-') } });
    await initialized(client);
    client.child.kill('SIGHUP');
    assert.equal(await exitedWithin(client.child, 8000), true);
    assert.equal(client.child.exitCode, 0, 'a clean shutdown, not death by signal');
});

test('#1332 an answer nobody reads any more does not cut the closing short', { skip }, async () => {
    const client = startMcp({ root: tmp('codexr-life-project-'), env: { CODEXR_HOME: tmp('codexr-life-home-') } });
    await initialized(client);
    let stderr = '';
    client.child.stderr.on('data', (chunk) => { stderr += chunk; });
    // Claude Code closes while a call is open, as voice_listen always is.
    client.child.stdout.destroy();
    for (let id = 100; id < 105; id += 1) {
        client.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' })}\n`);
    }
    assert.equal(await exitedWithin(client.child, 8000), true);
    assert.equal(client.child.exitCode, 0, stderr);
});

test('stop_scene with no scene running says so, and is not a failure', { skip }, async () => {
    const client = startMcp({ root: tmp('codexr-life-project-'), env: { CODEXR_HOME: tmp('codexr-life-home-') } });
    try {
        await initialized(client);
        const result = await client.call('stop_scene', {});
        assert.equal(result.isError, undefined);
        assert.equal(result.structuredContent.stopped, false);
    } finally {
        await client.close();
    }
});

/** A stand-in for another codexr process serving the project's scene. */
async function fakeSceneServer(home, root, owner) {
    const server = spawn(process.execPath, ['-e', `
        process.on('SIGTERM', () => process.exit(0));
        const page = require('node:http').createServer().listen(0, '127.0.0.1', () => process.stdout.write(String(page.address().port)));
    `], { stdio: ['ignore', 'pipe', 'inherit'] });
    const url = `http://127.0.0.1:${await new Promise((resolve) => server.stdout.once('data', resolve))}`;
    const { sceneFile } = projectPaths(home, root);
    fs.mkdirSync(path.dirname(sceneFile), { recursive: true });
    fs.writeFileSync(sceneFile, JSON.stringify({ url, pid: server.pid, owner }));
    return { server, sceneFile, url };
}

/** Runs codexr asynchronously: a blocking spawnSync would leave the fake server unreaped (a zombie still "alive"). */
const codexr = (args, env, input) => new Promise((resolve) => {
    const child = spawn(process.execPath, [KIT_BIN, ...args], { env: { ...process.env, CODEXR_NO_BROWSER: '1', ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input ?? '');
});

test('codexr stop stops the scene another codexr process serves for the project', { skip }, async () => {
    const home = tmp('codexr-life-home-');
    const root = tmp('codexr-life-project-');
    const { server, sceneFile, url } = await fakeSceneServer(home, root, { sessionId: null, ancestors: [] });
    try {
        const run = await codexr(['stop', '--root', root], { CODEXR_HOME: home });
        assert.equal(run.status, 0, run.stderr);
        assert.ok(run.stdout.includes(`Stopped the Code-XR scene ${url} (process ${server.pid})`), run.stdout);
        assert.equal(await exitedWithin(server, 5000), true);
        assert.equal(fs.existsSync(sceneFile), false);
        assert.match((await codexr(['stop', '--root', root], { CODEXR_HOME: home })).stdout, /No Code-XR scene is running/);
    } finally {
        server.kill('SIGKILL');
    }
});

test('codexr stop --hook stops only the ending session\'s scene', { skip }, async () => {
    const home = tmp('codexr-life-home-');
    const root = tmp('codexr-life-project-');
    const { server, sceneFile } = await fakeSceneServer(home, root, { sessionId: 'session-a', ancestors: [] });
    try {
        const env = { CODEXR_HOME: home, CLAUDE_PROJECT_DIR: root };
        const other = await codexr(['stop', '--hook'], env, JSON.stringify({ session_id: 'session-b', hook_event_name: 'SessionEnd', cwd: root }));
        assert.equal(other.status, 0, other.stderr);
        assert.equal(await exitedWithin(server, 500), false, 'another session\'s scene keeps running');
        assert.equal(fs.existsSync(sceneFile), true);
        const own = await codexr(['stop', '--hook'], env, JSON.stringify({ session_id: 'session-a', hook_event_name: 'SessionEnd', cwd: root }));
        assert.equal(own.status, 0, own.stderr);
        assert.equal(own.stdout, '', 'a hook prints nothing on stdout');
        assert.equal(await exitedWithin(server, 5000), true, 'its own scene is stopped');
    } finally {
        server.kill('SIGKILL');
    }
});

test('#1261: a second window that opens and closes leaves the live state of the open scene alone; with none, it says so', { skip }, async () => {
    const home = tmp('codexr-life-home-');
    const root = tmp('codexr-life-project-');
    const { server, sceneFile } = await fakeSceneServer(home, root, { sessionId: 'session-a', ancestors: [] });
    const { stateFile } = projectPaths(home, root);
    const open = JSON.stringify({ analysisDir: '/the/open/one', targetRoot: root, revision: 1 });
    fs.writeFileSync(stateFile, open);
    const visit = async () => {
        const second = startMcp({ root, env: { CODEXR_HOME: home } });
        await initialized(second);
        // Answered once it has started completely.
        await second.call('focus_file', { path: 'a.py' });
        const during = fs.readFileSync(stateFile, 'utf8');
        await second.close();
        return [during, fs.readFileSync(stateFile, 'utf8')];
    };
    try {
        assert.deepEqual(await visit(), [open, open]);
    } finally {
        server.kill('SIGKILL');
    }
    await exitedWithin(server, 5000);
    assert.equal(fs.existsSync(sceneFile), true, 'killed: its record stays behind');
    assert.deepEqual((await visit()).map((text) => JSON.parse(text).analysisDir), [null, null]);
});
