'use strict';

/**
 * /code-xr share (#1166). What it says and asks before anything is opened;
 * the share itself, with the core's real server and tunnel manager over a
 * stand-in for cloudflared (guests are requests with the tunnel's headers);
 * and the hooks loop that tells the person who wants to enter.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const WebSocket = require('ws');
const { loadTs } = require('./helpers/loadTs.cjs');

const { createLauncher } = loadTs('mcp/launcherCommand.ts');
const { completionTable } = loadTs('mcp/launcherCompletion.ts');
const { DEFAULT_KIT_SETTINGS } = loadTs('settings/kitSettings.ts');

const LINK = 'https://some-words.trycloudflare.com/join?invite=abc';
const SHARE = { url: LINK, advice: null, chat: false, guests: [], waiting: [] };

function launcher({ share = null, download = null, scene = { url: 'http://127.0.0.1:3000', target: '/work/shop', files: 1, pid: 1, startedAt: '2026-12-22T10:00:00.000Z' }, servedHere = true } = {}) {
    const calls = [];
    const state = { share };
    const runtime = {
        keepTurns: () => {},
        status: async () => ({ pythonReady: true, scene, servedHere, viewers: 1, agentFlow: null, headset: null, share: state.share }),
        shareDownload: async () => download,
        share: async () => { calls.push('share'); state.share = SHARE; return SHARE; },
        shareChat: () => { calls.push('chat'); state.share = { ...state.share, chat: true }; },
        removeGuest: (name) => { calls.push(`kick ${name}`); return name === 'ana' ? { removed: ['Ana'] } : { candidates: ['Ana', 'Luis'] }; },
        stopSharing: async () => { calls.push('stop'); return state.share !== null; },
    };
    const run = createLauncher({ root: '/work/shop', runtime });
    return { calls, run: (args, confirmed = false) => run({ args, sessionId: 'chat-1', confirmed }) };
}

test('share opens nothing before the yes, and the question says who enters, what they see and what is downloaded', async () => {
    const { run, calls } = launcher({ download: { version: '2026.5.2', size: '51.61 MiB' } });
    const ask = await run('share');
    assert.equal(ask.confirm.destructive, true, 'Cancel comes first in the dialog');
    assert.equal(ask.confirm.yes, 'Download and share');
    for (const said of [/temporary public link/, /a code that only you see/, /files and functions with their paths/, /commit messages and authors/, /do not see: the code, the text of this chat, the commands/, /cannot talk to Claude/, /They hear Claude: .+Each can mute it/, /downloads cloudflared 2026\.5\.2.+51\.61 MiB.+SHA-256/, /ends with \/code-xr share off/]) {
        assert.match(ask.confirm.question, said);
    }
    assert.deepEqual(calls, []);
    const open = await run('share', true);
    assert.deepEqual(calls, ['share']);
    assert.ok(open.text.includes(LINK) && /█/.test(open.text), 'the link and its QR code');
    assert.equal(open.shared, true);
    const early = await launcher({ share: { ...SHARE, advice: 'Do not open or send it yet.' } }).run('share');
    assert.ok(early.text.includes(LINK) && early.text.includes('Do not open or send it yet.') && early.text.indexOf('WARNING') < early.text.indexOf('█'), 'the warning, then the QR code (#1180)');
    assert.ok(/The link is active/.test(open.text) && !/WARNING/.test(open.text));
    assert.equal(open.note, undefined, 'nothing for Claude');
    const again = await run('share');
    assert.equal(again.confirm, undefined);
    assert.deepEqual(calls, ['share'], 'asked again, the same link');
    assert.match((await run('status')).text, /Shared on the internet: https:\/\/some-words/);
    assert.equal((await launcher().run('share')).confirm.yes, 'Share it');
    for (const typed of ['share confirm', 'share on confirm', 'share ON CONFIRM']) {
        assert.equal((await launcher().run(typed)).shared, true, 'typed, where there is no dialog');
    }
});

test('#1180 on and off, whether it is shared or not', async () => {
    const off = launcher();
    assert.equal((await off.run('share on')).confirm.yes, 'Share it', 'on still asks');
    assert.match((await off.run('share off')).text, /was not shared/);
    assert.deepEqual(off.calls, ['stop']);
    const on = launcher({ share: SHARE });
    assert.deepEqual(await on.run('share on'), await on.run('share'), 'already on: the link and the QR code again');
    assert.deepEqual(on.calls, []);
    assert.match((await on.run('share off')).text, /^The link is closed/);
    assert.deepEqual(on.calls, ['stop']);
});

test('the chat is another question, and needs a share', async () => {
    assert.match((await launcher().run('share chat confirm')).text, /is not shared/);
    const { run, calls } = launcher({ share: SHARE });
    assert.match((await run('share chat')).confirm.question, /your prompts, the commands Claude runs/);
    assert.deepEqual(calls, []);
    assert.match((await run('share chat', true)).text, /can read this chat/);
    assert.deepEqual(calls, ['chat']);
    assert.equal((await run('share chat')).confirm, undefined);
});

test('who waits, putting somebody out, stopping, and words it does not take', async () => {
    const { run, calls } = launcher({ share: { ...SHARE, guests: ['Ana'], waiting: [{ name: 'Luis', code: '123456' }, { name: 'Eva', code: null }] } });
    const { text } = await run('share');
    assert.match(text, /Inside: Ana\.\nWaiting: Luis, code 123456\nWaiting: Eva, who failed too many codes/);
    assert.match((await run('share kick ana')).text, /^Ana is out/);
    assert.match((await run('share kick bob')).text, /No single guest is called "bob"\. Inside: Ana, Luis\./);
    assert.match((await run('share stop')).text, /^The link is closed/);
    for (const typed of ['share now', 'share confirm it', 'share stop it', 'share on now', 'share off now', 'share chat all']) {
        assert.match((await run(typed)).text, /^How to use it/, typed);
    }
    assert.deepEqual(calls, ['kick ana', 'kick bob', 'stop']);
    assert.match((await launcher({ servedHere: false }).run('share confirm')).text, /Open it with \/code-xr first/);
});

test('Tab: the words of share, and who is inside after kick', async () => {
    const { complete, dimText } = await import(pathToFileURL(path.resolve(__dirname, '..', 'plugin', 'hooks', 'completion.js')).href);
    const table = completionTable(DEFAULT_KIT_SETTINGS, [], ['Ana', 'Luke Skywalker']);
    const dim = (text) => dimText(complete(text, table));
    assert.equal(dim('/code-xr sha'), 're');
    assert.equal(dim('/code-xr share '), 'on   off | chat | kick');
    assert.equal(dim('/code-xr share k'), 'ick');
    assert.equal(dim('/code-xr share kick L'), 'uke');
    assert.equal(dim('/code-xr share chat '), '');
    assert.equal(dimText(complete('/code-xr share kick ', completionTable(DEFAULT_KIT_SETTINGS, []))), '<name>');
});

// ---- the share itself ----------------------------------------------------------

const core = (file) => loadTs(`../../vscode-extension/src/core/${file}`);
const TUNNEL = { host: 'some-words.trycloudflare.com', 'cf-connecting-ip': '203.0.113.7' };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function until(check, what) {
    for (let i = 0; i < 200; i += 1) {
        if (await check()) {
            return;
        }
        await new Promise((resolve) => { setTimeout(resolve, 25); });
    }
    assert.fail(`never: ${what}`);
}

const post = (port, url, body, headers = TUNNEL) => new Promise((resolve, reject) => {
    const sent = http.request({ host: '127.0.0.1', port, path: url, method: body ? 'POST' : 'GET', agent: false, headers: { ...headers, 'content-type': 'application/json' } }, (response) => {
        let text = '';
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, cookie: String(response.headers['set-cookie'] ?? '').split(';')[0], text }));
    }).once('error', reject);
    sent.end(body ? JSON.stringify(body) : undefined);
});

/** cloudflared, as far as the manager uses it: a version, an address, and staying up. */
function fakeCloudflared(folder) {
    const file = path.join(folder, 'cloudflared');
    fs.writeFileSync(file, `#!${process.execPath}\nif (process.argv[2] === '--version') { console.log('cloudflared version 0'); process.exit(0); }\nrequire('fs').writeFileSync(${JSON.stringify(path.join(folder, 'tunnel.json'))}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }));\nconst mute = ${JSON.stringify(path.join(folder, 'mute'))};\nif (require('fs').existsSync(mute)) { require('fs').rmSync(mute); console.error('INF Registered tunnel connection'); } else { console.error('INF |  https://some-words.trycloudflare.com  |'); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
    return () => JSON.parse(fs.readFileSync(path.join(folder, 'tunnel.json'), 'utf8'));
}

test('a share from the link to its end: codes, a wrong one, who is inside, out, and no tunnel left', { skip: process.platform === 'win32' && 'the stand-in is a script' }, async (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-share-'));
    const before = process.env.PATH;
    process.env.PATH = `${folder}${path.delimiter}${before}`;
    t.after(() => { process.env.PATH = before; fs.rmSync(folder, { recursive: true, force: true }); });
    const tunnel = fakeCloudflared(folder);
    const { HeadlessHost } = loadTs('host/headlessHost.ts');
    const { SceneShare } = loadTs('runtime/sceneShare.ts');
    const { RemoteAccessManager } = core('remote-access/remoteAccessManager.ts');
    const { ServerSettingsManager } = core('server/serverSettingsManager.ts');
    const { getActiveServerRegistry } = core('server/registry/activeServerRegistry.ts');
    const { HttpServer } = core('server/httpServer.ts');
    const log = [];
    const host = new HeadlessHost({ installRoot: folder, mode: 'production', storageDir: folder, workspaceStorageDir: folder, root: folder, log: (line) => log.push(line), interactive: false });
    core('host/hostRegistry.ts').initializeHost(host);
    const context = { extensionPath: folder, extensionMode: 1, globalStorageUri: { fsPath: folder }, storageUri: { fsPath: folder }, globalState: host.globalState, subscriptions: [] };
    const settings = ServerSettingsManager.getInstance(context);
    await settings.ensureInitialized();
    await settings.updateServerSettings({ remoteAccess: { ...settings.getServerSettings().remoteAccess, enabled: false } });
    const manager = RemoteAccessManager.initialize(context);
    // No link here is real (#1179): what the watch says is what the person is told.
    let say;
    manager.watchLink = async (_url, alive, tell) => { say = (advice) => alive() && tell({ advice, after: 1, lost: false }); };
    const port = await new Promise((resolve) => { const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); }); });
    const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: folder, extensionContext: context });
    await server.start();
    const registry = getActiveServerRegistry();
    const serverId = registry.registerServer({ filePath: folder, port, url: `http://127.0.0.1:${port}`, launchMode: 'browser', certMode: 'http', status: 'running', serverInstance: server });
    const id = typeof serverId === 'string' ? serverId : registry.getServerByPort(port).id;
    t.after(async () => { manager.dispose(); await server.stop(); });

    const share = new SceneShare();
    await assert.rejects(manager.startSharing(id), /Enable "Cross-network/, 'on its own it shares nothing');
    assert.equal((await share.news(0)).active, false);
    assert.equal(await share.missingDownload(), null, 'the one on PATH is used');
    const { url, advice } = await share.start(id);
    // The link comes at once, not to be opened yet; the person is told when it works, and when it stops.
    assert.match(advice, /Do not open or send it yet/);
    assert.match((await share.news(0)).status, /not open yet/);
    const opened = share.news(10_000);
    say(null);
    assert.match((await opened).notices[0], /The link is active/);
    assert.equal(share.status().advice, null);
    say('The link stopped working.');
    assert.deepEqual((await share.news(0)).notices, ['The link stopped working.']);
    say(null);
    assert.match((await share.news(0)).notices[0], /The link is active/);
    assert.equal(share.status().url, url);
    const { pid, args } = tunnel();
    assert.deepEqual(args.slice(0, 4), ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`]);
    const invitationToken = new URL(url).searchParams.get('invite');

    // Ana knocks while the hooks wait for news.
    const waiting = share.news(10_000);
    const { identityToken } = JSON.parse((await post(port, '/api/remote/identity', { invitationToken })).text);
    const { requestId } = JSON.parse((await post(port, '/api/remote/pair/request', { invitationToken, clientKind: 'browser', identityMode: 'custom', customName: 'Ana\u001b[31m', identityToken })).text);
    const knock = await waiting;
    const code = share.status().waiting[0].code;
    assert.doesNotMatch(knock.notices[0], /\u001b/, 'a name cannot write to the terminal');
    assert.match(knock.notices[0], new RegExp(`^Ana.* wants to enter.*${code}$`));
    assert.match(knock.status, new RegExp(code));
    assert.equal(log.some((line) => line.includes(code)), false, 'no code in the server\'s log');

    // A wrong code is burnt, and a new one comes on its own.
    assert.notEqual((await post(port, '/api/remote/pair/confirm', { requestId, code: code === '000000' ? '000001' : '000000' })).status, 200);
    await until(() => share.status().waiting[0]?.code !== code, 'a new code');
    assert.match((await share.news(5000)).notices[0], /typed a wrong code\. New code/);
    assert.notEqual((await post(port, '/api/remote/pair/confirm', { requestId, code })).status, 200, 'the old one is dead');
    await until(() => ![undefined, code].includes(share.status().waiting[0]?.code), 'another');
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    const paired = await post(port, '/api/remote/pair/confirm', { requestId, code: share.status().waiting[0].code });
    assert.equal(paired.status, 200, paired.text);
    const entry = new URL(JSON.parse(paired.text).browserUrl);
    const { cookie } = await post(port, entry.pathname + entry.search);
    const enter = async () => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/codexr-room`, { headers: { ...TUNNEL, cookie } });
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.closed = new Promise((resolve) => { socket.once('close', resolve); });
        socket.send(JSON.stringify({ type: 'room-join', roomId: `codexr-session:${id}`, payload: {} }));
        return socket;
    };
    const page = await enter();
    await until(() => share.status().guests.length === 1, 'Ana is inside');
    assert.deepEqual(share.status().waiting, []);
    assert.match((await share.news(0)).notices.join(' '), /is in the scene\./);

    // Out, and her cookie with her.
    assert.deepEqual(share.remove('nobody').candidates.length, 1);
    assert.equal(share.remove('ana').removed.length, 1);
    assert.equal(await page.closed, 4001);
    await until(() => share.status().guests.length === 0, 'nobody inside');
    assert.equal((await post(port, '/health', undefined, { ...TUNNEL, cookie })).status, 404);

    // A newer listener takes over; stopping ends the tunnel, the link and the news.
    const old = share.news(10_000).then((first) => (first.superseded ? first : share.news(10_000)));
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    const newest = share.news(10_000);
    assert.equal((await old).superseded, true);
    assert.equal(await share.stop(), true);
    assert.equal((await newest).active, false);
    assert.equal(await share.stop(), false);
    await until(() => !alive(pid), 'the tunnel is gone');
    assert.notEqual((await post(port, '/api/remote/identity', { invitationToken })).status, 200);

    // A tunnel that falls by itself is told, and another share is another link.
    const second = await share.start(id);
    assert.notEqual(second.url, url);
    process.kill(tunnel().pid);
    await until(() => share.status() === null, 'the fall is noticed');
    const fall = await share.news(0);
    assert.equal(fall.active, false);
    assert.match(fall.notices.at(-1), /not shared any more: cloudflared exited/);

    // A tunnel without an address, seen now and then, is replaced and nobody notices.
    fs.writeFileSync(path.join(folder, 'mute'), '');
    assert.match((await share.start(id)).url, /^https:\/\/some-words\.trycloudflare\.com\/join/);
    assert.deepEqual((await share.news(0)).notices, []);
    assert.ok(alive(tunnel().pid));
    await share.stop();

    // Closed before its link opened: nothing is told any more, and nothing stays up.
    await share.start(id);
    const last = tunnel().pid;
    await manager.stopSharing(id, false);
    say(null);
    assert.equal(share.status(), null);
    await until(() => !alive(last), 'no tunnel left');
});

// ---- the hooks loop ------------------------------------------------------------

test('the hooks loop shows each notice and the status, and ends with the share', async () => {
    const { watchShare } = await import(pathToFileURL(path.resolve(__dirname, '..', 'plugin', 'hooks', 'share.js')).href);
    const over = async (answers) => {
        const seen = [];
        const asked = [];
        await watchShare({
            clock: { sleep: async () => undefined },
            // As Claude Code does: what it does not take is dropped, not shown.
            ui: { toast: async (text, options = {}) => { if (!options.key && !options.priority) { seen.push(text); } }, status: async (text) => { seen.push(text ?? 'cleared'); } },
            mcp: {
                connect: async () => ({ isConnected: true }),
                call: async (_server, tool, input) => {
                    assert.equal(tool, 'plugin_event');
                    asked.push(input);
                    const answer = answers.shift();
                    if (!answer) { throw new Error('gone'); }
                    return { content: [{ type: 'text', text: JSON.stringify(answer) }] };
                },
            },
        });
        return { seen, asked };
    };
    const { seen, asked } = await over([
        { active: true, notices: [], status: 'shared' }, { active: true, notices: ['Ana wants to enter'], status: 'Ana: 123456' }, { active: false, notices: ['ended'], status: '' },
    ]);
    assert.deepEqual(seen, ['shared', 'Ana wants to enter', 'Ana: 123456', 'ended', 'cleared']);
    assert.deepEqual(asked.map((input) => input.wait_ms), [0, 20000, 20000]);
    assert.deepEqual((await over([{ active: false, notices: [], status: '' }])).seen, [], 'nothing shared, nothing shown');
    assert.deepEqual((await over([{}])).seen, [], 'an older server');
    assert.deepEqual((await over([{ active: true, notices: [], status: 'shared' }, { active: false, superseded: true }])).seen, ['shared'], 'the newer module shows it now');
    assert.deepEqual((await over([{ active: true, notices: [], status: 'shared' }])).seen, ['shared', 'cleared'], 'a server that does not answer');
});
