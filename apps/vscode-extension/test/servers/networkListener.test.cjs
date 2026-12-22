'use strict';

/**
 * #1151: a scene bound to 127.0.0.1 opened to the network while it runs. The
 * network gets HTTPS on another port; it is the same server, so the page that
 * was open stays connected and both are in one room.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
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

const health = (port) => new Promise((resolve) => {
    https.get({ host: '127.0.0.1', port, path: '/health', rejectUnauthorized: false, agent: false }, (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
    }).on('error', (error) => resolve(error.code));
});

/** A page's room socket, with what it receives. */
async function openRoom(url) {
    const socket = new WebSocket(url, { rejectUnauthorized: false });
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

test('#1151 a running scene opens to the network without closing the page of this computer', async () => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-network-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const context = fakeExtensionContext({ root: storage });
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: templatesRoot(), extensionContext: context });
            await assert.rejects(server.openToNetwork(), /Only a running scene/);
            await server.start();
            const local = await openRoom(`ws://127.0.0.1:${port}/codexr-room`);

            const network = await server.openToNetwork();
            assert.notEqual(network, port);
            assert.equal(await server.openToNetwork(), network, 'asked again, the same address');
            assert.equal(await health(network), 200);
            const headset = await openRoom(`wss://127.0.0.1:${network}/codexr-room`);
            assert.equal(local.socket.readyState, WebSocket.OPEN, 'the open page keeps its connection');

            for (const page of [local, headset]) {
                page.socket.send(JSON.stringify({ type: 'room-join', roomId: 'room', payload: {} }));
                await until(() => page.received.some((message) => message.type === 'room-joined'));
            }
            // Both sockets come from this machine here, so the second one is another view of the same person (#352).
            const joined = headset.received.find((message) => message.type === 'room-joined');
            assert.equal(joined.payload.linkedView, true, 'one room for both addresses');

            // `/code-xr share off` ends the guests of the tunnel, not the local network (#1180).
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
