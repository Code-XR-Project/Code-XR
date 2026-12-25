'use strict';
// How many people one room holds (#1269): `people` guests of the tunnel move all the time (a pose
// ten times a second each, what a page sends), in another process, against a real server.
// Prints the processor time the server needs per second, how late a pose arrives, and, with
// one guest whose connection stopped, what waits for them in the server's memory.
//   npm run compile-tests && node test/manual/collaboration-e2e/room-load.cjs [people...] [--seconds 6] [--stuck]
const { fork } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const HEADERS = { 'x-real-ip': '192.0.2.44' };
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const vector = (seed) => ({ x: Math.sin(seed) * 5, y: 1.6, z: Math.cos(seed) * 5 });
const pose = (seed) => ({ mode: 'desktop', head: { position: vector(seed), rotation: vector(seed + 1) }, left: null, right: null, cursor: { visible: true, position: vector(seed + 2) }, sentAt: Date.now(), currentTime: seed });

async function guests({ port, people, seconds, stuck }) {
    const late = [];
    const sockets = await Promise.all(Array.from({ length: people }, (_, index) => new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/codexr-room`, { headers: HEADERS });
        socket.once('error', reject);
        socket.on('message', (data) => {
            // Every message is read; one of every page's is timed.
            const message = JSON.parse(String(data));
            if (message.type === 'room-snapshot') { resolve(socket); }
            if (message.type === 'presence-updated' && index === 0) { late.push(Date.now() - message.payload.sentAt); }
        });
        socket.once('open', () => socket.send(JSON.stringify({ type: 'room-join', payload: {} })));
    })));
    // As a phone whose network stopped: the connection stays open and nothing is read.
    if (stuck) { sockets.at(-1)._socket.pause(); }
    process.send({ ready: true });
    let turn = 0;
    const timer = setInterval(() => {
        turn += 1;
        sockets.forEach((socket, index) => { if (!(stuck && socket === sockets.at(-1)) && turn % 10 === index % 10) { socket.send(JSON.stringify({ type: 'presence-update', payload: pose(turn + index) })); } });
    }, 10);
    await wait(seconds * 1000);
    clearInterval(timer);
    late.sort((a, b) => a - b);
    sockets.forEach((socket) => (stuck && socket === sockets.at(-1) ? socket.terminate() : socket.close(1000)));
    process.send({ poses: late.length, p50: late[Math.floor(late.length / 2)], p95: late[Math.floor(late.length * 0.95)] });
}

const freePort = () => new Promise((resolve) => { const probe = net.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });

async function measure(people, seconds, stuck) {
    const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../../helpers/fakeVscode.cjs');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-load-'));
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { HttpServer } = requireOut('core/server/httpServer.js');
        const port = await freePort();
        const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: root, extensionContext: fakeExtensionContext({ root }) });
        await server.start();
        // A project deep in somebody's folders: every message to a guest hides them.
        server.networkView.getRoot = () => '/home/ana/work/clients/shop';
        const child = fork(__filename, ['--guests', JSON.stringify({ port, people, seconds, stuck })]);
        const said = () => new Promise((resolve) => { child.once('message', resolve); });
        await said();
        const before = process.cpuUsage();
        const since = process.hrtime.bigint();
        const waiting = () => Math.max(...Array.from(server.collaborationRoomServer.registry.peers.values(), (peer) => peer.socket.bufferedAmount));
        const result = await said();
        const { user, system } = process.cpuUsage(before);
        const elapsed = Number(process.hrtime.bigint() - since) / 1000;
        console.log(`${String(people).padStart(3)} people: processor ${((user + system) / elapsed * 100).toFixed(1)} %, a pose arrives in ${result.p50} ms (95 %: ${result.p95} ms), ${result.poses} received by one${stuck ? `, ${(waiting() / 1024).toFixed(0)} KB waiting for the one who stopped` : ''}`);
        await wait(100);
        child.kill();
        await server.stop();
    });
    fs.rmSync(root, { recursive: true, force: true });
}

async function main() {
    const args = process.argv.slice(2);
    const at = args.indexOf('--seconds');
    const seconds = at < 0 ? 6 : Number(args.splice(at, 2)[1]);
    const stuck = args.includes('--stuck');
    const counts = args.filter((arg) => /^\d+$/.test(arg)).map(Number);
    for (const people of counts.length ? counts : [5, 20, 40]) { await measure(people, seconds, stuck); }
}

if (process.argv[2] === '--guests') {
    void guests(JSON.parse(process.argv[3]));
} else {
    void main();
}
