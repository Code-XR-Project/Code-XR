'use strict';

/**
 * Who may read a scene served on this computer (#1250): another site open in
 * the same browser may not, whatever name it gives itself, nor may a guest
 * read the folder next to the scene's. And everybody who comes to one server
 * is in one room. Against a real server.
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

const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

function request(port, url, headers = {}, method = 'GET') {
    return new Promise((resolve, reject) => {
        http.request({ host: '127.0.0.1', port, path: url, method, agent: false, headers }, (response) => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => { text += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
        }).once('error', reject).end();
    });
}

/** 'open', or the status the upgrade was refused with. */
function upgrade(port, pathname, headers) {
    return new Promise((resolve) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}${pathname}`, { headers });
        socket.once('open', () => { socket.terminate(); resolve('open'); });
        socket.once('unexpected-response', (_request, response) => { resolve(response.statusCode); socket.terminate(); });
        socket.once('error', () => resolve('refused'));
    });
}

async function withScene(body) {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-doors-'));
    const folder = path.join(parent, 'shop');
    fs.mkdirSync(folder);
    fs.mkdirSync(path.join(parent, 'shop-private'));
    fs.writeFileSync(path.join(folder, 'data.json'), '[{"name":"a.ts"}]');
    fs.writeFileSync(path.join(folder, '..notes.txt'), 'inside');
    fs.writeFileSync(path.join(parent, 'shop-private', 'keys.txt'), 'private');
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: folder, enableCors: true, extensionContext: fakeExtensionContext({ root: folder }) });
            await server.start();
            try {
                await body({ port, server });
            } finally {
                await server.stop();
            }
        });
    } finally {
        fs.rmSync(parent, { recursive: true, force: true });
    }
}

test('another site open in this browser cannot read the scene nor act on it', () => withScene(async ({ port }) => {
    const host = `localhost:${port}`;
    const read = async (origin) => (await request(port, '/data.json', { host, ...(origin ? { origin } : {}) })).headers['access-control-allow-origin'];
    assert.equal(await read('https://evil.example'), undefined);
    assert.equal(await read('http://localhost:5173'), undefined);
    assert.equal(await read('null'), undefined);
    assert.equal(await read(undefined), undefined);
    assert.equal(await read(`http://${host}`), `http://${host}`);
    assert.equal(await read('vscode-webview://1234'), 'vscode-webview://1234', 'a page of VS Code still reads it');

    for (const url of ['/api/historical/compare', '/api/historical/cancel']) {
        assert.equal((await request(port, url, { host, origin: 'https://evil.example' }, 'POST')).status, 403, url);
        assert.notEqual((await request(port, url, { host, origin: `http://${host}` }, 'POST')).status, 403, url);
    }
}));

test('a public name that points at this computer opens nothing (DNS rebinding)', () => withScene(async ({ port }) => {
    const rebound = `evil.example:${port}`;
    assert.equal((await request(port, '/data.json', { host: rebound })).status, 403);
    // The page behind that name may add any header but Host to what it asks.
    assert.equal((await request(port, '/data.json', { host: rebound, 'x-forwarded-for': '203.0.113.9' })).status, 403);
    for (const socket of ['/codexr-room', '/codexr-broadcast', '/codexr-live']) {
        assert.notEqual(await upgrade(port, socket, { host: rebound, origin: `http://${rebound}` }), 'open', socket);
    }
    // The names of this computer, and a proxy the person runs, which says so.
    for (const headers of [{ host: `localhost:${port}` }, { host: `127.0.0.1:${port}` }, { host: `[::1]:${port}` }, { host: `my-pc:${port}` }, { host: `my-pc.local:${port}` }, { host: `shop.localhost:${port}` }, { host: 'words.ngrok.app', 'x-forwarded-for': '203.0.113.9' }]) {
        assert.equal((await request(port, '/data.json', headers)).status, 200, headers.host);
    }
    assert.equal(await upgrade(port, '/codexr-room', { host: `localhost:${port}`, origin: `http://localhost:${port}` }), 'open');
}));

test('a folder whose name starts like the scene\'s is not part of the scene', () => withScene(async ({ port }) => {
    const host = `localhost:${port}`;
    for (const url of ['/..%2fshop-private/keys.txt', '/%2e%2e%2fshop-private%2fkeys.txt', '/..%5cshop-private%5ckeys.txt']) {
        const answer = await request(port, url, { host });
        assert.doesNotMatch(answer.text, /^private$/, url);
        assert.ok([403, 404].includes(answer.status), `${url}: ${answer.status}`);
    }
    assert.equal((await request(port, '/data.json', { host })).status, 200);
    assert.equal((await request(port, '/%', { host })).status, 400, 'an address that is not one is the asker\'s mistake');
}));

test('whatever room a page asks for, it is in the room of its server', () => withScene(async ({ port }) => {
    const join = (roomId) => new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/codexr-room`, { headers: { host: `localhost:${port}` } });
        socket.once('error', reject);
        socket.once('open', () => socket.send(JSON.stringify({ type: 'room-join', roomId, payload: {} })));
        socket.on('message', (data) => {
            const message = JSON.parse(String(data));
            if (message.type === 'room-joined') { resolve({ socket, roomId: message.roomId }); }
        });
    });
    // What a tab keeps from before the server started again, and what it falls back to when it could not ask.
    const pages = [await join('codexr-session:server-3000-1700000000'), await join('codexr-session:local'), await join(`codexr-session:port-${port}`)];
    assert.deepEqual(pages.map((page) => page.roomId), Array(3).fill(`codexr-session:port-${port}`));
    pages.forEach((page) => page.socket.terminate());

    // The shared screen, too: who shares it and who watches it meet there.
    const screen = (roomId) => new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/codexr-broadcast`, { headers: { host: `localhost:${port}` } });
        socket.once('error', reject);
        socket.once('open', () => socket.send(JSON.stringify({ type: 'register', roomId, screenId: 'main' })));
        socket.on('message', (data) => {
            const message = JSON.parse(String(data));
            if (message.type === 'registered') { socket.terminate(); resolve(message.roomId); }
        });
    });
    assert.deepEqual([await screen('codexr-session:local'), await screen('')], Array(2).fill(`codexr-session:port-${port}`));
}));

test('an address no browser would write is refused, and the server goes on', () => withScene(async ({ port }) => {
    const host = `localhost:${port}`;
    const thrown = [];
    const note = (error) => thrown.push(error.message);
    process.on('uncaughtException', note);
    try {
        for (const headers of [{ host }, { host: 'some-words.trycloudflare.com', 'cf-connecting-ip': '203.0.113.7' }]) {
            const asked = await Promise.race([request(port, '//', headers), new Promise((resolve) => { setTimeout(() => resolve({ status: 'no answer' }), 1000); })]);
            assert.equal(asked.status, 400, headers.host);
            assert.notEqual(await upgrade(port, '//', headers), 'open');
        }
        assert.deepEqual(thrown, [], 'nothing reaches the process of VS Code, the IDE or /code-xr');
        assert.equal((await request(port, '/data.json', { host })).status, 200);
    } finally {
        process.off('uncaughtException', note);
    }
}));
