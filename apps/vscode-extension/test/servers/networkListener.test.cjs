'use strict';

/**
 * #1151: a scene bound to 127.0.0.1 opened to the network while it runs. The
 * network gets HTTPS on the same port; it is the same server, so the page that
 * was open stays connected and both are in one room. Only the link opens it (#1181).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { generate } = require('selfsigned');
const WebSocket = require('ws');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');
const { templatesRoot } = require('../helpers/templatesRoot.cjs');

const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
    });
});

const KEY = 'k7m2qxab';
const cookieAt = (port, key = KEY) => `codexr_network_${port}=${key}`;

const GENERATED = { kind: 'generated' };

const get = (url, headers = {}) => new Promise((resolve) => {
    (url.startsWith('https:') ? https : http).get(url, { rejectUnauthorized: false, agent: false, headers }, (response) => {
        let text = '';
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
    }).on('error', (error) => resolve({ status: error.code }));
});
const fetchInsecure = (url, options, body) => new Promise((resolve, reject) => {
    const request = https.request(url, { ...options, rejectUnauthorized: false, agent: false }, (response) => {
        response.resume();
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers }));
    });
    request.on('error', reject);
    request.end(body);
});
const health = async (port) => (await get(`https://${ownAddress}:${port}/health`, { cookie: cookieAt(port) })).status;

/** A page's room socket, with what it receives. */
async function openRoom(url, cookie = cookieAt(new URL(url).port)) {
    const socket = new WebSocket(url, { rejectUnauthorized: false, headers: { cookie } });
    const received = [];
    socket.on('message', (data) => received.push(JSON.parse(String(data))));
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    return { socket, received };
}

async function until(check) {
    for (let i = 0; i < 100 && !check(); i += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 20); });
    }
    assert.ok(check());
}

/** This computer's own address on its network: a connection to it is not a local one for the server, as another device's is not. */
const ownAddress = Object.values(os.networkInterfaces()).flat().find((entry) => entry && entry.family === 'IPv4' && !entry.internal)?.address;

test('#1151 a running scene opens to the network on its own port, without closing the page of this computer', async (t) => {
    if (!ownAddress) {
        t.skip('no network here');
        return;
    }
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-network-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const context = fakeExtensionContext({ root: storage });
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: templatesRoot(), extensionContext: context });
            await assert.rejects(server.openToNetwork(KEY, [ownAddress], GENERATED), /Only a running scene/);
            await server.start();
            const local = await openRoom(`ws://127.0.0.1:${port}/codexr-room`);

            const { port: network, certificate } = await server.openToNetwork(KEY, [ownAddress], GENERATED);
            assert.equal(certificate, 'generated');
            assert.equal(network, port, 'one port for this computer and for the network');
            assert.equal((await server.openToNetwork(KEY, [ownAddress, '203.0.113.1'], GENERATED)).port, network, 'asked again, the same address');
            assert.equal(await health(network), 200);
            const headset = await openRoom(`wss://${ownAddress}:${network}/codexr-room`);
            assert.equal(local.socket.readyState, WebSocket.OPEN, 'the open page keeps its connection');

            for (const page of [local, headset]) {
                page.socket.send(JSON.stringify({ type: 'room-join', roomId: `codexr-session:port-${port}`, payload: {} }));
                await until(() => page.received.some((message) => message.type === 'room-joined'));
            }
            assert.equal(server.getConnectedParticipants().length, 2, 'both are in one room');

            // `/code-xr share internet off` ends the guests of the tunnel, not the local network (#1180).
            server.endRemoteSessions();
            assert.equal(await health(network), 200);
            assert.deepEqual([local, headset].map(({ socket }) => socket.readyState), [WebSocket.OPEN, WebSocket.OPEN]);

            const closed = new Promise((resolve) => { local.socket.once('close', resolve); });
            await server.stop();
            await closed;
            assert.equal(await health(network), 'ECONNREFUSED', 'stopping the scene closes the network address too');
        });
    } finally {
        fs.rmSync(storage, { recursive: true, force: true });
    }
});

test('#1181 the network gets in with the link only, sees no folder of this computer, and is out when it is closed', async (t) => {
    if (!ownAddress) {
        t.skip('no network here');
        return;
    }
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-network-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const { createNetworkKey } = requireOut('core/server/networkListener.js');
            assert.match(createNetworkKey(), /^[a-z2-9]{8}$/);
            assert.notEqual(createNetworkKey(), createNetworkKey());
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: templatesRoot(), extensionContext: fakeExtensionContext({ root: storage }) });
            await server.start();
            const { port: network } = await server.openToNetwork(KEY, [ownAddress], GENERATED);
            const base = `https://${ownAddress}:${network}`;
            const room = `wss://${ownAddress}:${network}/codexr-room`;

            for (const url of ['/', '/health', '/api/status', '/data.json', '/k7m2qxa', `/x/${KEY}`]) {
                const answer = await get(base + url);
                assert.equal(answer.status, 403, url);
                assert.match(answer.text, /only with its whole link/);
            }
            assert.equal((await get(`${base}/`, { cookie: cookieAt(network, 'k7m2qxac') })).status, 403);
            for (const cookie of ['', cookieAt(network, 'k7m2qxac')]) {
                await assert.rejects(openRoom(room, cookie));
            }
            // A headset's keyboard may write the first letter as a capital.
            const entered = await get(`${base}/K7m2qxab`);
            assert.deepEqual([entered.status, entered.headers.location], [302, '/']);
            const [cookie] = String(entered.headers['set-cookie']).split(';');
            assert.match(String(entered.headers['set-cookie']), /Secure; HttpOnly; SameSite=Lax/);
            assert.equal((await get(`${base}/health`, { cookie })).status, 200);

            const join = async (page) => {
                page.socket.send(JSON.stringify({ type: 'room-join', roomId: `codexr-session:port-${port}`, payload: {} }));
                await until(() => page.received.some((message) => message.type === 'room-joined'));
                return page.received.find((message) => message.type === 'room-joined').payload.participant.role;
            };
            // First in an empty room, and still not the host.
            const visitor = await openRoom(room, cookie);
            assert.equal(await join(visitor), 'guest');
            const local = await openRoom(`ws://127.0.0.1:${port}/codexr-room`);
            assert.equal(await join(local), 'host');
            // #1202: the network reads the conversation beside the shared screen, with nothing to turn on.
            server.collaborationRoomServer.upsertServerEntity(`codexr-session:port-${port}`, { entityKind: 'agent-chat', entityId: 'main', entries: [{ id: '1', who: 'person', name: 'Ana', text: 'Why is it so complex?', at: 1, final: true }] });
            await until(() => visitor.received.some((message) => message.type === 'entity-updated' && message.payload.entityKind === 'agent-chat'));
            assert.deepEqual(visitor.received.filter((message) => message.payload?.entityKind === 'agent-chat').at(-1).payload.entries.map((entry) => entry.text), ['Why is it so complex?']);
            for (const type of ['agent-voice-send', 'open-in-editor', 'scene-note', 'refactor-propose']) {
                const before = visitor.received.length;
                visitor.socket.send(JSON.stringify({ type, payload: { requestId: 'r', text: 'hi', path: 'a.ts' } }));
                await until(() => visitor.received.length > before);
                assert.doesNotMatch(JSON.stringify(visitor.received.slice(before)), /"ok":true/, type);
            }

            const out = new Promise((resolve) => { visitor.socket.once('close', resolve); });
            assert.equal(server.closeToNetwork(), true);
            assert.equal(await out, 4002);
            assert.ok(visitor.received.some((message) => message.type === 'session-ended'));
            assert.equal((await get(`${base}/health`, { cookie })).status, 'ECONNREFUSED');
            assert.equal(local.socket.readyState, WebSocket.OPEN, 'this computer keeps the scene');
            assert.equal(server.closeToNetwork(), false);
            // Another program has the port on the network: the scene still opens, on the next one.
            const other = net.createServer();
            await new Promise((resolve) => { other.listen(port, ownAddress, resolve); });
            assert.notEqual((await server.openToNetwork(KEY, [ownAddress], GENERATED)).port, port);
            server.closeToNetwork();
            await new Promise((resolve) => { other.close(resolve); });
            // Opened again with another link, the one given before is worth nothing.
            const { port: again } = await server.openToNetwork('zzzzzzzz', [ownAddress], GENERATED);
            assert.equal(again, port, 'and on the same port');
            assert.equal((await get(`https://${ownAddress}:${again}/health`, { cookie })).status, 403);
            await server.stop();
        });
    } finally {
        fs.rmSync(storage, { recursive: true, force: true });
    }
});

test('#1203 another device of the network is asked its name once per scene; this computer never is', async (t) => {
    if (!ownAddress) {
        t.skip('no network here');
        return;
    }
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-network-'));
    const post = (url, name, cookie) => fetchInsecure(url, { method: 'POST', headers: { 'content-type': 'application/json', cookie } }, JSON.stringify({ name }));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            fs.writeFileSync(path.join(storage, 'scene.html'), '<title>Scene</title><script src="./codexrCollaborationRuntime.js"></script>');
            fs.writeFileSync(path.join(storage, 'panel.html'), '<title>Panel</title>');
            const port = await freePort();
            const start = async () => {
                const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: storage, mainFile: 'scene.html', extensionContext: fakeExtensionContext({ root: storage }) });
                await server.start();
                await server.openToNetwork(KEY, [ownAddress], GENERATED);
                return server;
            };
            let server = await start();
            const base = `https://${ownAddress}:${port}`;
            const link = cookieAt(port);
            const titleOf = async (url, cookie = link) => /<title>(.*?)<\/title>/.exec((await get(url, { cookie })).text)[1];
            assert.equal(await titleOf(`${base}/`), 'Join Code-XR');
            assert.equal(await titleOf(`${base}/scene.html`), 'Join Code-XR', 'nor by its other address');
            assert.equal(await titleOf(`${base}/panel.html`), 'Panel', 'a page with no room asks nothing');
            assert.equal(await titleOf(`http://127.0.0.1:${port}/`, ''), 'Scene');

            for (const name of ['A', 'x'.repeat(33), 7]) {
                assert.equal((await post(`${base}/api/collaboration/name`, name, link)).status, 400, String(name));
            }
            const enter = async (name) => {
                const answer = await post(`${base}/api/collaboration/name`, name, link);
                assert.equal(answer.status, 204);
                return `${link}; ${String(answer.headers['set-cookie']).split(';')[0]}`;
            };
            const nameIn = async (url, cookie) => {
                const page = await openRoom(url, cookie);
                page.socket.send(JSON.stringify({ type: 'room-join', roomId: `codexr-session:port-${port}`, payload: {} }));
                await until(() => page.received.some((message) => message.type === 'room-joined'));
                const { displayName, identityMode } = page.received.find((message) => message.type === 'room-joined').payload.participant;
                return [displayName, identityMode];
            };
            const room = `wss://${ownAddress}:${port}/codexr-room`;
            const named = await enter('  Bego\u00f1a; L\u00f3pez ');
            assert.equal(await titleOf(`${base}/`, named), 'Scene');
            assert.deepEqual(await nameIn(room, named), ['Bego\u00f1a; L\u00f3pez', 'custom']);
            assert.equal(JSON.parse((await get(`${base}/api/collaboration/session`, { cookie: named })).text).collaborationProfile.customName, 'Bego\u00f1a; L\u00f3pez');
            const nobody = await enter('');
            assert.equal(await titleOf(`${base}/`, nobody), 'Scene');
            assert.equal((await nameIn(room, nobody))[1], 'anonymous');
            // The guests of the tunnel are sent away: who is on the network keeps the name.
            server.endRemoteSessions();
            assert.equal(await titleOf(`${base}/`, named), 'Scene');
            // A name is not a way to be this computer's person.
            assert.equal((await nameIn(`ws://127.0.0.1:${port}/codexr-room`, named))[1], 'anonymous');

            await server.stop();
            server = await start();
            assert.equal(await titleOf(`${base}/`, named), 'Join Code-XR', 'another scene asks again');
            assert.equal((await nameIn(room, named))[0], 'Bego\u00f1a; L\u00f3pez', 'a page that reconnects by itself keeps it');
            await server.stop();
        });
    } finally {
        fs.rmSync(storage, { recursive: true, force: true });
    }
});

test('#1205 a page of this computer opened without a session has the name of the settings, also when it changes', async () => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-network-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            // In this order: the server takes the copy that is loaded already.
            const { CollaborationProfileManager } = requireOut('core/collaboration/collaborationProfileManager.js');
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const context = { ...fakeExtensionContext({ root: storage }), globalStorageUri: { fsPath: storage } };
            const manager = CollaborationProfileManager.initialize(context);
            await manager.updateProfile({ identityMode: 'custom', customName: 'Paco', avatarId: 'avatar-3' });
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: templatesRoot(), extensionContext: context });
            await server.start();
            const page = await openRoom(`ws://127.0.0.1:${port}/codexr-room`, '');
            page.socket.send(JSON.stringify({ type: 'room-join', roomId: `codexr-session:port-${port}`, payload: {} }));
            await until(() => page.received.some((message) => message.type === 'room-joined'));
            const names = () => server.getConnectedParticipants().map(({ displayName }) => displayName);
            assert.deepEqual(names(), ['Paco'], 'not a random one');
            assert.equal(page.received.find((message) => message.type === 'room-joined').payload.participant.avatarId, 'avatar-3');
            assert.equal(JSON.parse((await get(`http://127.0.0.1:${port}/api/collaboration/session`)).text).collaborationProfile.customName, 'Paco');
            await manager.updateProfile({ identityMode: 'custom', customName: 'Lola', avatarId: 'avatar-3' });
            assert.deepEqual(names(), ['Lola']);
            await server.stop();
            manager.dispose();
        });
    } finally {
        fs.rmSync(storage, { recursive: true, force: true });
    }
});

test('#1186 the network is served with the person\'s own certificate, or with none', async (t) => {
    if (!ownAddress) {
        t.skip('no network here');
        return;
    }
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-network-'));
    const write = async (name, altName) => {
        const pair = await generate([{ name: 'commonName', value: name }], { extensions: [{ name: 'subjectAltName', altNames: [altName] }] });
        const [certPath, keyPath] = ['crt', 'key'].map((extension) => path.join(storage, `${name}.${extension}`));
        fs.writeFileSync(certPath, pair.cert);
        fs.writeFileSync(keyPath, pair.private);
        return { kind: 'own', certPath, keyPath };
    };
    const mine = await write('mine', { type: 7, ip: ownAddress });
    const named = await write('named', { type: 2, value: 'desk.example.org' });
    const subject = (port) => new Promise((resolve, reject) => {
        const socket = tls.connect({ host: ownAddress, port, rejectUnauthorized: false }, () => {
            resolve(socket.getPeerCertificate().subject.CN);
            socket.destroy();
        }).once('error', reject);
    });
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: templatesRoot(), extensionContext: fakeExtensionContext({ root: storage }) });
            await server.start();
            const open = async (certificate) => {
                server.closeToNetwork();
                return server.openToNetwork(KEY, [ownAddress], certificate);
            };

            assert.deepEqual(await open(mine), { certificate: 'own', names: [], port });
            assert.equal(await subject(port), 'mine');
            assert.deepEqual((await open(named)).names, ['desk.example.org'], 'the address is not in it: only its name opens without a warning');

            // What cannot be used never leaves the network without a certificate.
            for (const [bad, why] of [
                [{ ...mine, keyPath: named.keyPath }, /mismatch/i],
                [{ ...mine, certPath: path.join(storage, 'none.crt') }, /ENOENT/],
                [{ ...mine, certPath: mine.keyPath }, /./],
                [{ ...mine, keyPath: '' }, /the key is not set/],
                [{ kind: 'own', certPath: '', keyPath: '' }, /neither is set/],
            ]) {
                const opening = await open(bad);
                assert.equal(opening.certificate, 'generated');
                assert.match(opening.problem, why);
                assert.equal(await subject(port), 'localhost');
            }

            assert.deepEqual(await open({ kind: 'none' }), { certificate: 'none', names: [], port });
            const base = `http://${ownAddress}:${port}`;
            assert.equal((await get(`${base}/health`)).status, 403);
            const entered = String((await get(`${base}/${KEY}`)).headers['set-cookie']);
            assert.doesNotMatch(entered, /Secure/, 'the browser would not keep it');
            const [cookie] = entered.split(';');
            assert.equal((await get(`${base}/health`, { cookie })).status, 200);
            const visitor = await openRoom(`ws://${ownAddress}:${port}/codexr-room`, cookie);
            await server.stop();
            await until(() => visitor.socket.readyState === WebSocket.CLOSED);
        });
    } finally {
        fs.rmSync(storage, { recursive: true, force: true });
    }
});

test('#1275 opening twice at once gives one address and one link, and closing while it opens leaves nothing open', async (t) => {
    if (!ownAddress) {
        t.skip('no network here');
        return;
    }
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-network-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
            const { openToLan, closeToLan } = requireOut('core/server/lanLinks.js');
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: templatesRoot(), extensionContext: fakeExtensionContext({ root: storage }) });
            await server.start();
            const { id } = getActiveServerRegistry().registerServer({ port, url: `http://localhost:${port}`, launchMode: 'browser', certMode: 'http', timestamp: 1, serverInstance: server });
            const options = { addresses: [{ address: ownAddress, name: 'net' }], certificate: { kind: 'none' } };
            const closed = async (url) => assert.equal((await get(url)).status, 'ECONNREFUSED', url);
            try {
                const [one, other] = await Promise.all([openToLan(id, options), openToLan(id, options)]);
                assert.equal(other.url, one.url);
                assert.equal((await get(one.url)).status, 302);
                closeToLan(id);
                await closed(one.url);
                await closed(other.url);

                const opening = openToLan(id, options);
                closeToLan(id);
                await assert.rejects(opening, /closed while/);
                await closed(`http://${ownAddress}:${port}/`);
                assert.equal(getActiveServerRegistry().getServer(id).lan ?? null, null);
                assert.equal((await get((await openToLan(id, options)).url)).status, 302, 'and it can be opened again');
            } finally {
                await server.stop();
            }
        });
    } finally {
        fs.rmSync(storage, { recursive: true, force: true });
    }
});

test('#1276 a visitor gets no hidden file of the folder of the page: this computer does', async (t) => {
    if (!ownAddress) {
        t.skip('no network here');
        return;
    }
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-network-'));
    // The runner of Windows, and some people, have their files under a short name (`C:\Users\RUNNER~1`): that hides nothing.
    const site = path.join(storage, 'SITE~1');
    const files = ['.env', '.git/config', 'docs/.private/a.txt'];
    for (const file of [...files, 'index.html', 'data.json']) {
        fs.mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
        fs.writeFileSync(path.join(site, file), '"content"');
    }
    // On Windows `GIT~1` is another name for the same folder, where the disk keeps short names.
    if (!fs.existsSync(path.join(site, 'GIT~1'))) {
        fs.symlinkSync(path.join(site, '.git'), path.join(site, 'GIT~1'), 'junction');
    }
    // As pnpm installs a package.
    fs.mkdirSync(path.join(site, 'node_modules/.pnpm/aframe'), { recursive: true });
    fs.writeFileSync(path.join(site, 'node_modules/.pnpm/aframe/a.js'), 'content');
    fs.symlinkSync(path.join(site, 'node_modules/.pnpm/aframe'), path.join(site, 'node_modules/aframe'), 'junction');
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: site, mainFile: 'index.html', extensionContext: fakeExtensionContext({ root: storage }) });
            await server.start();
            try {
                const { port: network } = await server.openToNetwork(KEY, [ownAddress], GENERATED);
                const visitor = async (file) => (await get(`https://${ownAddress}:${network}/${file}`, { cookie: cookieAt(port) })).status;
                for (const file of [...files, '%2egit/config', '.git%2fconfig', 'docs/%2e%2e/.env', 'GIT~1/config']) {
                    assert.equal(await visitor(file), 404, file);
                }
                assert.equal(await visitor('data.json'), 200);
                assert.equal(await visitor('node_modules/aframe/a.js'), 200);
                for (const file of files) {
                    assert.equal((await get(`http://127.0.0.1:${port}/${file}`)).status, 200, file);
                }
            } finally {
                await server.stop();
            }
        });
    } finally {
        fs.rmSync(storage, { recursive: true, force: true });
    }
});
