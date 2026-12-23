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
const COOKIE = `codexr_network=${KEY}`;

const GENERATED = { kind: 'generated' };

const get = (url, headers = {}) => new Promise((resolve) => {
    (url.startsWith('https:') ? https : http).get(url, { rejectUnauthorized: false, agent: false, headers }, (response) => {
        let text = '';
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
    }).on('error', (error) => resolve({ status: error.code }));
});
const health = async (port) => (await get(`https://${ownAddress}:${port}/health`, { cookie: COOKIE })).status;

/** A page's room socket, with what it receives. */
async function openRoom(url, cookie = COOKIE) {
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
            assert.equal((await get(`${base}/`, { cookie: 'codexr_network=k7m2qxac' })).status, 403);
            for (const cookie of ['', 'codexr_network=k7m2qxac']) {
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
