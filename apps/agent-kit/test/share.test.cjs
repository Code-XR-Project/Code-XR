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
const LOCAL = { url: 'https://192.168.1.20:3000/k7m2qxab', others: [], named: [], certificate: 'generated' };
const SHARE = { url: LINK, advice: null, chat: false, guests: [], waiting: [] };

function launcher({ share = null, download = null, scene = { url: 'http://127.0.0.1:3000', target: '/work/shop', files: 1, pid: 1, startedAt: '2026-12-22T10:00:00.000Z' }, servedHere = true, network = true } = {}) {
    const calls = [];
    const state = { share, settings: { ...DEFAULT_KIT_SETTINGS, network } };
    const runtime = {
        keepTurns: () => {},
        status: async () => ({ pythonReady: true, scene, servedHere, viewers: 1, agentFlow: null, headset: state.settings.network && servedHere ? LOCAL : null, share: state.share }),
        takeStoredSettings: () => [], currentSettings: () => state.settings,
        made: async () => {},
        applySettings: async (given) => { calls.push(`network ${given.network}`); state.settings = given; },
        openForHeadset: async () => LOCAL,
        shareDownload: async () => download,
        share: async () => { calls.push('share'); state.share = SHARE; return SHARE; },
        shareChat: (chat) => { calls.push(`chat ${chat}`); state.share = { ...state.share, chat }; },
        removeGuest: (name) => { calls.push(`kick ${name}`); return name === 'ana' ? { removed: ['Ana'] } : { candidates: ['Ana', 'Luis'] }; },
        stopSharing: async () => { calls.push('stop'); const was = state.share !== null; state.share = null; return was; },
    };
    const run = createLauncher({ root: '/work/shop', runtime });
    return { calls, run: (args, confirmed = false) => run({ args, sessionId: 'chat-1', confirmed }) };
}

test('share opens nothing before the yes, and the question says who enters, what they see and what is downloaded', async () => {
    const { run, calls } = launcher({ download: { version: '2026.5.2', size: '51.61 MiB' } });
    const ask = await run('share internet on');
    assert.equal(ask.confirm.destructive, true, 'Cancel comes first in the dialog');
    assert.equal(ask.confirm.yes, 'Download and share');
    for (const said of [/temporary public link/, /a code that only you see/, /files and functions with their paths/, /commit messages and authors/, /do not see: the code, the text of this chat, the commands/, /cannot talk to Claude/, /They hear Claude: .+Each can mute it/, /downloads cloudflared 2026\.5\.2.+51\.61 MiB.+SHA-256/, /ends with \/code-xr share internet off/]) {
        assert.match(ask.confirm.question, said);
    }
    assert.deepEqual(calls, []);
    const open = await run('share internet on', true);
    assert.deepEqual(calls, ['share']);
    assert.ok(open.text.includes(LINK) && /█/.test(open.text), 'the link and its QR code');
    assert.equal(open.shared, true);
    const early = await launcher({ share: { ...SHARE, advice: 'Do not open or send it yet.' } }).run('share internet on');
    assert.ok(early.text.includes(LINK) && early.text.includes('Do not open or send it yet.') && early.text.indexOf('WARNING') < early.text.indexOf('█'), 'the warning, then the QR code (#1180)');
    assert.ok(/The link is active/.test(open.text) && !/WARNING/.test(open.text));
    assert.equal(open.note, undefined, 'nothing for Claude');
    const again = await run('share internet on');
    assert.equal(again.confirm, undefined);
    assert.deepEqual(calls, ['share'], 'asked again, the same link');
    assert.match((await run('status')).text, /Shared on the internet: https:\/\/some-words/);
    assert.equal((await launcher().run('share internet on')).confirm.yes, 'Share it');
    for (const typed of ['share internet on confirm', 'share INTERNET On Confirm']) {
        assert.equal((await launcher().run(typed)).shared, true, 'typed, where there is no dialog');
    }
});

test('#1194 the internet comes and goes over the local network, which stays as it was, and off closes both', async () => {
    const { run, calls } = launcher();
    assert.match((await run('share')).text, /192\.168\.1\.20:3000/);
    assert.equal((await run('share internet')).confirm.yes, 'Share it', 'alone it asks too');
    const open = await run('share internet on', true);
    assert.match(open.text, /shared on the internet[^]*Your local network opens it too, without a code:\nhttps:\/\/192\.168\.1\.20/);
    assert.deepEqual([(await run('share')).text, (await run('share')).shared], [open.text, true], 'the mode it is in now');
    const closed = await run('share internet off');
    assert.match(closed.text, /^The internet link is closed[^]*192\.168\.1\.20:3000\/k7m2qxab\n█/);
    assert.deepEqual([closed.set, calls], [undefined, ['share', 'stop']], 'the local network was not touched');
    assert.match((await run('share internet off')).text, /^The scene is not shared on the internet\./);

    const quiet = launcher({ network: false });
    assert.match((await quiet.run('share internet on', true)).text, /Your local network cannot open it: \/code-xr share on/);
    assert.match((await quiet.run('share internet off')).text, /^The internet link is closed[^]*\nOnly this computer can open it\./);
    assert.deepEqual(quiet.calls, ['share', 'stop']);

    // #1197: what share copy hands to the clipboard is the link of the mode it is in.
    assert.equal((await launcher({ share: SHARE }).run('share copy')).copy.value, LINK);
    assert.equal((await launcher().run('share copy')).copy.value, LOCAL.url);
    assert.match((await quiet.run('share copy')).text, /no link to copy/);

    const both = launcher({ share: SHARE });
    const off = await both.run('share off');
    assert.match(off.text, /^Only this computer can open the scene\. Who came in from your local network or the internet is out\./);
    assert.deepEqual([off.set, both.calls], [{ network: false }, ['stop', 'network false']]);
});

test('the chat is another question, and needs a share', async () => {
    assert.match((await launcher().run('share chat on confirm')).text, /is not shared on the internet/);
    const { run, calls } = launcher({ share: SHARE });
    assert.match((await run('share chat')).confirm.question, /your prompts, the commands Claude runs/);
    assert.deepEqual(calls, []);
    assert.match((await run('share chat', true)).text, /this chat in Agent Flow from its next step/);
    assert.deepEqual(calls, ['chat true']);
    assert.equal((await run('share chat on')).confirm, undefined);
    assert.match((await run('share')).text, /Guests can read this chat\. \/code-xr share chat off/);
    assert.match((await run('share chat off')).text, /^Guests cannot read this chat any more/);
    assert.match((await run('share chat off')).text, /could not read/, 'it was off');
    assert.deepEqual(calls, ['chat true', 'chat false']);
    assert.ok((await run('share chat on')).confirm, 'on again asks again');
    assert.match((await launcher().run('share chat off')).text, /is not shared on the internet/);
});

test('who waits, putting somebody out, stopping, and words it does not take', async () => {
    const { run, calls } = launcher({ share: { ...SHARE, guests: ['Ana'], waiting: [{ name: 'Luis', code: '123456' }, { name: 'Eva', code: null }] } });
    const { text } = await run('share');
    assert.match(text, /Inside: Ana\.\nWaiting: Luis, code 123456\nWaiting: Eva, who failed too many codes/);
    assert.deepEqual((await run('share copy code')).copy, { value: '123456', done: 'Copied the code of Luis: 123456' }, 'the last one with a code');
    assert.match((await launcher({ share: SHARE }).run('share copy code')).text, /nobody waits/);
    assert.match((await run('share kick ana')).text, /^Ana is out/);
    assert.match((await run('share kick bob')).text, /No single guest is called "bob"\. Inside: Ana, Luis\./);
    for (const typed of ['share now', 'share confirm', 'share stop', 'share on now', 'share off now', 'share internet now', 'share internet off now', 'share chat all', 'share chat confirm', 'share chat off now']) {
        assert.match((await run(typed)).text, /^How to use it/, typed);
    }
    assert.deepEqual(calls, ['kick ana', 'kick bob']);
    assert.match((await launcher({ servedHere: false }).run('share internet on')).text, /Open it with \/code-xr first/);
});

test('Tab: the words of share, and who is inside after kick', async () => {
    const { complete, dimText } = await import(pathToFileURL(path.resolve(__dirname, '..', 'plugin', 'hooks', 'completion.js')).href);
    const table = completionTable(DEFAULT_KIT_SETTINGS, [], ['Ana', 'Luke Skywalker']);
    const dim = (text) => dimText(complete(text, table));
    assert.equal(dim('/code-xr sha'), 're');
    assert.equal(dim('/code-xr share '), 'on   off | internet | copy | chat | kick');
    assert.equal(dim('/code-xr share i'), 'nternet');
    assert.equal(dim('/code-xr share internet '), 'on   off');
    assert.equal(dim('/code-xr share k'), 'ick');
    assert.equal(dim('/code-xr share kick L'), 'uke');
    assert.equal(dim('/code-xr share chat '), 'on   off');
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

    const inScene = [];
    server.notifyLocalViews = (message) => inScene.push(message);
    const shown = [];
    const setRemoteChatVisible = server.setRemoteChatVisible.bind(server);
    server.setRemoteChatVisible = (visible) => { shown.push(visible); setRemoteChatVisible(visible); };
    const share = new SceneShare();
    share.showChat(true);
    assert.deepEqual(shown, [], 'with nothing shared, no chat to show');
    assert.equal((await share.news(0)).active, false, 'on its own it shares nothing');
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
    // The chat: never at first, and the same answer for everybody who asks, Active Servers included.
    assert.deepEqual([share.status().chat, shown.includes(true), shown.at(-1)], [false, false, false]);
    for (const visible of [true, false]) {
        share.showChat(visible);
        assert.deepEqual([share.status().chat, shown.at(-1)], [visible, visible]);
        assert.equal(registry.getServer(id).remoteAccess.guestsReadChat === true, visible);
    }
    assert.deepEqual((await share.news(0)).notices, [], 'the person did it: nothing to tell');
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
    assert.deepEqual(knock.waiting.map((guest) => guest.code), [code], 'for the row above the prompt (#1199)');
    assert.equal(log.some((line) => line.includes(code)), false, 'no code in the server\'s log');
    assert.match(inScene.at(-1), /^Ana.* wants to enter the scene\. Their code is in the People panel and in Claude Code\.$/);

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
    // #1211: every chat of the project hears of it, and a newer load of a chat's hooks takes its place.
    const others = [share.news(10_000, 'chat-b', 5), share.news(10_000, 'chat-c', 5)];
    const reloaded = share.news(10_000, 'chat-c', 6);
    assert.equal((await others[1]).superseded, true);
    assert.equal((await share.news(0, 'chat-c', 5)).superseded, true, 'the old one cannot take it back');
    assert.equal(inScene.some((message) => /\d{6}/.test(message)), false, 'nor in the scene (#1211)');
    const page = await enter();
    await until(() => share.status().guests.length === 1, 'Ana is inside');
    assert.deepEqual(share.status().waiting, []);
    assert.match((await share.news(0)).notices.join(' '), /is in the scene\./);
    assert.match((await others[0]).notices.join(' '), /is in the scene\./);
    assert.match((await reloaded).notices.join(' '), /is in the scene\./);

    // Out, and her cookie with her.
    assert.deepEqual(share.remove('nobody').candidates.length, 1);
    assert.equal(share.remove('ana').removed.length, 1);
    assert.equal(await page.closed, 4001);
    await until(() => share.status().guests.length === 0, 'nobody inside');
    assert.equal((await post(port, '/health', undefined, { ...TUNNEL, cookie })).status, 403);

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

    // #1279: `share off` in another chat, while the link is still being opened.
    fs.writeFileSync(path.join(folder, 'mute'), '');
    const opening = share.start(id);
    await until(() => !fs.existsSync(path.join(folder, 'mute')), 'cloudflared runs');
    assert.equal(await share.stop(), true, 'there was something to stop');
    await assert.rejects(opening, /it was stopped while it started/);
    assert.equal(share.status(), null);
    await until(() => !alive(tunnel().pid), 'its tunnel is gone');
});

// ---- the hooks loop ------------------------------------------------------------

test('the hooks loop shows each notice and the status, and ends with the share', async () => {
    const { watchShare } = await import(pathToFileURL(path.resolve(__dirname, '..', 'plugin', 'hooks', 'share.js')).href);
    const over = async (answers) => {
        const seen = [];
        const asked = [];
        await watchShare({
            clock: { sleep: async () => undefined, now: async () => 7 },
            session: { id: async () => 'chat-1' },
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
    assert.deepEqual([asked[0].session, asked[0].since], ['chat-1', 7]);
    const knock = await over([{ active: true, notices: ['Ana wants to enter. Give them this code: 123456'], status: 'Ana: 123456', waiting: [{ name: 'Ana', code: '123456' }] }, { active: false }]);
    assert.equal(knock.seen[0], 'Ana wants to enter. Give them this code: click it above the prompt.', 'a click on a notice copies nothing (#1211)');
    assert.deepEqual((await over([{ active: false, notices: [], status: '' }])).seen, [], 'nothing shared, nothing shown');
    assert.deepEqual((await over([{}])).seen, [], 'an older server');
    assert.deepEqual((await over([{ active: true, notices: [], status: 'shared' }, { active: false, superseded: true }])).seen, ['shared'], 'the newer module shows it now');
    assert.deepEqual((await over([{ active: true, notices: [], status: 'shared' }])).seen, ['shared', 'cleared'], 'a server that does not answer');
});
