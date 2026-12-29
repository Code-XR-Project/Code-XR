'use strict';

/**
 * #1166: what a guest from another network gets of a shared scene. A real
 * server; the tunnel is what the tunnel sends: its host name and
 * cf-connecting-ip. And the pure parts: the reduced Agent Flow, the paths.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const out = path.resolve(__dirname, '..', '..', 'out', 'core');
const { GuestView, guestRoot } = require(path.join(out, 'server', 'remote', 'guestView.js'));
const { guestDataset } = require(path.join(out, 'agent-flow', 'agentFlowGuestView.js'));

const SECRET = 'secret-of-the-chat';
/** A dataset with a secret in every text a chat fills. */
const DATASET = {
    schemaVersion: 1, revision: 3, generatedAt: '2026-12-22T10:00:00.000Z', rootName: 'shop',
    session: { id: `${SECRET}-id`, source: 'claude-code', agent: 'Claude Code', label: SECRET, startedAt: 1, updatedAt: 2, live: true },
    actors: [{ index: 0, id: 'main', label: SECRET, kind: 'main', parent: null, spawnStep: null, firstSeq: 0, lastSeq: 1, steps: 2 }, { index: 1, id: SECRET, label: SECRET, kind: 'subagent', parent: 0, spawnStep: 0, firstSeq: 1, lastSeq: 1, steps: 1 }],
    files: [{ index: 0, path: 'src/a.ts', name: 'a.ts', dir: 'src', loc: 5, x: 0, z: 0, w: 1, d: 1, h: 1, baseY: 0, touches: { reads: 1, writes: 0, searches: 0, executes: 0 }, firstStep: 0, lastStep: 0, turns: [0], created: false, deleted: false, delta: null, dependents: 0 }],
    districts: [], transitions: [], metrics: { turns: 1, steps: 2 }, blastRadius: [],
    turns: [{ index: 0, prompt: SECRET, startedAt: 1, endedAt: 2, stepStart: 0, stepEnd: 1, reads: 1, writes: 0, searches: 0, executes: 1, filesTouched: 1, delta: null, stopReason: SECRET, summary: { closed: true, created: [], edited: [], deleted: [], moved: [], files: [], floors: null, linesAdded: null, linesRemoved: null, tests: [{ seq: 1, command: SECRET, result: 'pass' }], testRuns: 1, testResult: 'pass', failures: 0, steps: 2, durationMs: 1 } }],
    steps: [
        { seq: 0, turn: 0, at: 1, kind: 'read', tool: 'Read', title: SECRET, status: 'done', files: [0], actor: 0 },
        { seq: 1, turn: 0, at: 2, kind: 'mcp', tool: `mcp__${SECRET}`, title: SECRET, status: 'done', files: [], actor: 1, command: SECRET, mcp: 0, mcpTool: SECRET },
    ],
    mcpServers: [{ index: 0, name: SECRET, label: SECRET, since: 0, calls: 1, tools: [SECRET] }],
    warnings: [SECRET], addedLater: SECRET, forecast: { message: SECRET },
};

test('Agent Flow without the chat keeps what the city needs and none of the chat\'s words', () => {
    const guest = guestDataset({ ...DATASET, dependencies: [[0, 1]] });
    assert.doesNotMatch(JSON.stringify(guest), new RegExp(SECRET));
    assert.deepEqual(guest.files, DATASET.files);
    assert.deepEqual(guest.dependencies, [[0, 1]], 'who uses whom is the project, not the chat (#1548)');
    assert.deepEqual(guest.steps.map((step) => [step.kind, step.tool, step.title, step.files, step.actor]), [['read', 'Read', 'Read', [0], 0], ['mcp', '', 'Call an MCP server', [], 1]]);
    assert.equal(guest.turns[0].summary.testResult, 'pass');
    assert.deepEqual(guest.actors.map((actor) => actor.label), ['Agent', 'Sub-agent 1']);
});

test('#1488 no document takes the signature of a function to a guest, and the rest of it arrives whole', () => {
    const rows = [
        { functionName: 'connect', qualifiedName: `connect(host="${SECRET}", path='C:\\\\x')`, lineCount: 3 },
        { functionName: 'note', treePath: 'a "qualifiedName":"b" c', qualifiedName: 'note()' },
    ];
    for (const text of [JSON.stringify(rows), JSON.stringify(rows, null, 2)]) {
        for (const view of [new GuestView(() => '/home/ana/shop'), new GuestView(() => null, true)]) {
            assert.deepEqual(JSON.parse(view.document(text, '/drilldown/drill-1.json')), rows.map((row) => ({ ...row, qualifiedName: '' })));
        }
    }
});

test('the conversation with the AI is for guests only once the host says so (#1202)', () => {
    const entity = { entityKind: 'agent-chat', entityId: 'main', agentName: SECRET, entries: [{ text: SECRET }] };
    const view = new GuestView(() => null);
    const both = () => view.message({ type: 'entity-updated', payload: entity }) + view.message({ type: 'room-snapshot', payload: { entities: [entity] } });
    assert.equal(view.chatVisible, false, 'in every host, Agent Flow without its words until the person allows it (#1219)');
    assert.equal(new GuestView(() => null, true).chatVisible, true, 'the local network reads it');
    assert.doesNotMatch(both(), new RegExp(SECRET));
    view.conversationVisible = true;
    assert.match(both(), new RegExp(SECRET));
});

test('the folders above the project lose their names, as many as they were, and come back from a guest\'s message', () => {
    assert.equal(guestRoot('/home/ana/work/shop'), '/-/-/-/shop');
    assert.equal(guestRoot('C:\\Users\\Ana\\shop'), 'C:\\-\\-\\shop');
    assert.equal(guestRoot('/shop'), '/shop');
    for (const [root, inside] of [['C:\\Users\\Ana Lopez\\shop', 'C:\\Users\\Ana Lopez\\shop\\src\\a.ts'], ['C:\\Users\\Ana\\shop', 'c:/users/ana/shop/src/a.ts'], ['/home/ana/shop', '/home/ana/shop/src/a.ts']]) {
        const view = new GuestView(() => root);
        const sent = view.message({ payload: { filePath: inside } });
        assert.doesNotMatch(sent, /ana/i, root);
        const back = JSON.parse(view.received(sent)).payload.filePath;
        assert.equal(back.toLowerCase(), inside.toLowerCase());
    }
    // As a scene on Windows gets some paths: no drive letter. The root and what is in it still go together.
    const windows = new GuestView(() => 'C:\\Users\\Ana\\shop');
    assert.equal(windows.message({ rootPath: '/Users/Ana/shop', filePath: 'C:/Users/Ana/shop/a.ts' }), '{"rootPath":"/-/-/shop","filePath":"C:/-/-/shop/a.ts"}');
    // The repository above the project.
    assert.equal(windows.message({ repositoryRoot: 'C:\\Users\\Ana' }), '{"repositoryRoot":"C:\\\\-\\\\-"}');
    const view = new GuestView(() => '/home/ana/shop');
    assert.equal(view.message({ repositoryRoot: '/home/ana', url: '/home', text: 'in /home/ana' }), '{"repositoryRoot":"/-/-","url":"/home","text":"in /-/-"}');
    assert.equal(view.document('{"a":"src/shop/x","b":"/home/ana/shop-old"}', '/x.json'), '{"a":"src/shop/x","b":"/-/-/shop-old"}');
    assert.equal(view.document('body { a: 1 }', '/x.css'), 'body { a: 1 }');
});

test('#1492 no text of git or of the file system names a folder of this computer to a guest', () => {
    const errors = (view, paths) => paths.map((text) => JSON.parse(view.document(JSON.stringify({ text }), '/api/historical/status')).text);
    const linux = new GuestView(() => '/data/ana.perez/repo/app', false, '/home/José');
    assert.deepEqual(errors(linux, [
        'run: git config --global --add safe.directory /data/ana.perez/repo',
        'git-command-failed: Command failed: git -C /data/ana.perez/repo status',
        "EEXIST: file already exists, mkdir '/home/José/.config/Code/User/globalStorage/codexr/drilldown'",
        'look in /home/José.', 'src/home/José is of the project', '/home/Josefa/x',
    ]), [
        'run: git config --global --add safe.directory /-/-/-',
        'git-command-failed: Command failed: git -C /-/-/- status',
        "EEXIST: file already exists, mkdir '/-/-/.config/Code/User/globalStorage/codexr/drilldown'",
        'look in /-/-.', 'src/home/José is of the project', '/home/Josefa/x',
    ]);
    assert.equal(linux.document('{"a":"/home/Jos\\u00e9/x"}', '/x.json'), '{"a":"/-/-/x"}', 'as Python writes it');
    const windows = new GuestView(() => 'D:\\work\\shop', false, 'C:\\Users\\Ana Lopez');
    assert.deepEqual(errors(windows, ["EPERM: operation not permitted, mkdir 'C:\\Users\\Ana Lopez\\AppData\\x'", 'fatal: c:/users/ana lopez/x']),
        ["EPERM: operation not permitted, mkdir 'C:\\-\\-\\AppData\\x'", 'fatal: c:\\-\\-/x']);
});

test('#1496 a project in the first folder of a drive has nothing to hide, and its paths stay as they are', () => {
    const text = '{"a":"/srv/lib/math.py","b":"D:\\\\srv\\\\lib"}';
    assert.equal(new GuestView(() => 'D:\\srv', false, 'C:\\Users\\Ana').document(text, '/x.json'), text);
});

test('#1492 a project opened through a link does not say where the link leads', { skip: process.platform === 'win32' }, () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-link-')));
    try {
        fs.mkdirSync(path.join(folder, 'ana.perez', 'shop'), { recursive: true });
        fs.symlinkSync(path.join(folder, 'ana.perez', 'shop'), path.join(folder, 'link'));
        const view = new GuestView(() => path.join(folder, 'link'));
        assert.doesNotMatch(view.message({ repositoryRoot: path.join(folder, 'ana.perez', 'shop'), text: `in ${path.join(folder, 'ana.perez')}` }), /ana\.perez/);
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
});

const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

const TUNNEL = { host: 'some-words.trycloudflare.com', 'cf-connecting-ip': '203.0.113.7' };

function request(port, url, { headers = TUNNEL, body } = {}) {
    return new Promise((resolve, reject) => {
        const sent = http.request({ host: '127.0.0.1', port, path: url, method: body ? 'POST' : 'GET', agent: false, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) } }, (response) => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => { text += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
        }).once('error', reject);
        sent.end(body ? JSON.stringify(body) : undefined);
    });
}

async function until(check) {
    for (let i = 0; i < 150 && !check(); i += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 20); });
    }
    assert.ok(check());
}

async function join(port, headers) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/codexr-room`, { headers });
    const page = { socket, received: [], closed: null };
    socket.on('message', (data) => page.received.push(JSON.parse(String(data))));
    socket.on('close', (code) => { page.closed = code; });
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    socket.send(JSON.stringify({ type: 'room-join', roomId: page.roomId = `codexr-session:port-${port}`, payload: {} }));
    await until(() => page.received.some((message) => message.type === 'room-snapshot'));
    page.role = page.received.find((message) => message.type === 'room-joined').payload.participant.role;
    return page;
}

test('through the tunnel: the link and a code to enter, no chat, no role of host, no way back in once out', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-guest-'));
    try {
        fs.mkdirSync(path.join(folder, 'agent-flow'));
        fs.writeFileSync(path.join(folder, 'agent-flow', 'agent-flow-3.json'), JSON.stringify(DATASET));
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: folder, extensionContext: fakeExtensionContext({ root: folder }) });
            await server.start();
            // Nobody said anything about the chat: guests do not read it (#1219).
            const url = '/agent-flow/agent-flow-3.json';

            // The link alone opens nothing.
            const invite = server.createInvitation();
            assert.equal((await request(port, url)).status, 404);
            assert.equal((await request(port, '/')).status, 404);
            assert.equal((await request(port, `/join?invite=${invite}`)).status, 200);
            // As a terminal that splits the link into two lines leaves it in a copy (#1195).
            for (const pasted of [`/join?invite=${invite.slice(0, 9)}%20%20%20%20%20${invite.slice(9)}`, `/join?i%20%20%20%20%20nvite=${invite}`]) {
                assert.equal((await request(port, pasted)).status, 200, pasted);
            }
            const half = await request(port, `/join?invite=${invite.slice(0, 9)}`);
            assert.equal(half.status, 404);
            assert.match(half.text, /This link is incomplete/);
            assert.match((await request(port, `/join?invite=${'a'.repeat(invite.length)}`)).text, /no longer valid/);
            const codes = [];
            server.getRemoteSessionAuthority().onPairingRequest((event) => codes.push(event.code));
            const enter = async () => {
                const identity = JSON.parse((await request(port, '/api/remote/identity', { body: { invitationToken: invite } })).text);
                const asked = JSON.parse((await request(port, '/api/remote/pair/request', { body: { invitationToken: invite, clientKind: 'browser', identityMode: 'custom', customName: 'Ana', identityToken: identity.identityToken } })).text);
                assert.doesNotMatch(JSON.stringify(asked), new RegExp(codes.at(-1)), 'the code is only for the host');
                const paired = JSON.parse((await request(port, '/api/remote/pair/confirm', { body: { requestId: asked.requestId, code: codes.at(-1) } })).text);
                const { pathname, search } = new URL(paired.browserUrl);
                const cookie = String((await request(port, pathname + search)).headers['set-cookie']).split(';')[0];
                return { ...TUNNEL, cookie };
            };
            const headers = await enter();

            // Any spelling of the address gives the reduced dataset.
            for (const spelling of [url, '/agent%2Dflow/agent-flow-3.json', '/x/../agent-flow/./agent-flow-3.json']) {
                const answer = await request(port, spelling, { headers });
                assert.equal(answer.status, 200, spelling);
                assert.doesNotMatch(answer.text, new RegExp(SECRET), spelling);
                assert.equal(JSON.parse(answer.text).steps.length, 2);
            }
            assert.match((await request(port, url, { headers: {} })).text, new RegExp(SECRET), 'the person\'s own page is as always');
            assert.equal((await request(port, '/api/historical/cancel', { headers, body: {} })).status, 403);

            // First in an empty room, and still a guest; the person's page is the host.
            const guest = await join(port, headers);
            assert.equal(guest.role, 'guest');
            const local = await join(port, {});
            assert.equal(local.role, 'host');
            const localId = local.received.find((message) => message.type === 'room-joined').peerId;
            guest.socket.send(JSON.stringify({ type: 'participant-kick', payload: { peerId: localId } }));
            await until(() => guest.received.some((message) => message.type === 'error' && message.payload.code === 'forbidden'));

            // The room's messages: the reduced entity, and the host's notices only here.
            const room = server.collaborationRoomServer;
            room.upsertServerEntity(guest.roomId, { entityKind: 'agent-flow', entityId: 'main', status: 'ready', revision: 3, datasetUrl: url, sourceId: `claude-code:${SECRET}`, live: true, message: SECRET });
            // The conversation with the AI (#1202): the person's page reads it, whoever comes from another network gets an empty one.
            room.upsertServerEntity(guest.roomId, { entityKind: 'agent-chat', entityId: 'main', agentId: SECRET, agentName: SECRET, readTo: 1, entries: [{ id: '1', who: 'person', name: 'Ana', text: SECRET, at: 1, final: true }] });
            const conversation = (page) => page.received.filter((message) => message.type === 'entity-updated' && message.payload.entityKind === 'agent-chat').at(-1)?.payload.entries.map((entry) => entry.text);
            await until(() => conversation(local) && conversation(guest));
            assert.deepEqual([conversation(local), conversation(guest)], [[SECRET], []]);
            assert.equal(server.notifyLocalViews('Ana wants to enter the scene.'), 1);
            await until(() => guest.received.some((message) => message.type === 'entity-updated') && local.received.some((message) => message.type === 'host-notice'));
            assert.equal(guest.received.some((message) => message.type === 'host-notice'), false);
            // Closing the local network leaves them in (#1181).
            const ownAddress = Object.values(os.networkInterfaces()).flat().find((entry) => entry && entry.family === 'IPv4' && !entry.internal)?.address;
            if (ownAddress) {
                await server.openToNetwork('k7m2qxab', [ownAddress], { kind: 'generated' });
                assert.equal(server.closeToNetwork(), true);
            }
            assert.equal(guest.closed, null);
            const late = await join(port, headers);
            assert.doesNotMatch(JSON.stringify([guest.received, late.received]), new RegExp(SECRET));
            assert.equal(late.received.find((message) => message.type === 'room-snapshot').payload.entities.find((entity) => entity.entityKind === 'agent-flow').datasetUrl, url);
            for (const [type, payload] of [['agent-voice-status', {}], ['agent-voice-send', { text: 'hi' }], ['voice-tts', { action: 'status' }], ['voice-tts', { action: 'speak', text: 'hi', stream: 'x' }], ['voice-tts', { action: 'hush', stream: 'x' }], ['building-ask', { path: 'src/a.ts', question: 'why?' }], ['open-in-editor', { path: 'src/a.ts' }]]) {
                const before = guest.received.length;
                guest.socket.send(JSON.stringify({ type, payload: { requestId: 'r', ...payload } }));
                await until(() => guest.received.length > before);
                assert.match(JSON.stringify(guest.received.slice(before)), /only|not on this|computer|machine|refused|unavailable|"available":false|"ok":false|not-local/i, `${type}: ${JSON.stringify(guest.received.slice(before))}`);
            }

            assert.equal(local.received.some((message) => /^agent-voice/.test(message.type)), false, 'a guest says nothing to the room with the voice (#1191)');

            // With the chat, the same address says it all.
            server.setRemoteChatVisible(true);
            assert.match((await request(port, url, { headers })).text, new RegExp(SECRET));
            // And whoever is already there gets the conversation.
            await until(() => conversation(guest)?.join() === SECRET);

            // The person leaves: nobody from outside takes the role.
            local.socket.close();
            await until(() => guest.received.some((message) => message.type === 'presence-left'));
            assert.equal(guest.received.some((message) => message.type === 'role-updated' && message.payload.role === 'host'), false);
            assert.equal((await join(port, {})).role, 'host');

            // The end: told, closed, and the cookie and the link are worth nothing.
            assert.equal(server.endRemoteSessions(), 2);
            await until(() => guest.closed === 4002);
            assert.ok(guest.received.some((message) => message.type === 'session-ended'));
            assert.equal((await request(port, url, { headers })).status, 404);
            assert.notEqual((await request(port, '/api/remote/identity', { body: { invitationToken: invite } })).status, 200);
            await server.stop();
        });
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
});
