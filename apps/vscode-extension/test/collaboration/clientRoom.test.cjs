'use strict';

/** The page's side of the room (codexrCollaborationRuntime), without a browser. */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');

const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });

/** A page and its connection; `shown` is each list of people it announced. */
async function roomPage() {
    const timers = new Map();
    const shown = [];
    const sockets = [];
    class Socket {
        constructor() { this.readyState = 0; sockets.push(this); }
        send() {}
        close() { this.readyState = 3; }
        says(type, payload) { this.onmessage({ data: JSON.stringify({ type, roomId: 'r', revision: 1, peerId: 'me', payload }) }); }
    }
    Object.assign(Socket, { CONNECTING: 0, OPEN: 1 });
    const document = {
        readyState: 'complete', body: null, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {},
        dispatchEvent: (event) => { shown.push(Array.from(event.detail?.participants ?? [], (participant) => participant.peerId)); },
    };
    const page = {
        console: { log() {}, info() {}, warn() {}, error: console.error }, setTimeout: (run, ms) => { const timer = setTimeout(run, ms).unref(); timers.set(timer, { run, ms }); return timer; }, clearTimeout: (timer) => { timers.delete(timer); clearTimeout(timer); }, setInterval: (run, ms) => setInterval(run, ms).unref(), clearInterval,
        WebSocket: Socket, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
        location: { host: 'localhost:1', protocol: 'http:' }, document, navigator: {}, fetch: async () => ({ ok: true, json: async () => ({ roomId: 'r' }) }), addEventListener() {},
    };
    page.window = page;
    vm.runInNewContext(readAssembledRuntime('collaboration', 'codexrCollaborationRuntime.js'), page);
    const client = page.CodeXRCollaborationRuntime.getClient(page);
    await tick();
    const [socket] = sockets;
    socket.readyState = 1;
    socket.onopen();
    /** What waits for `ms` happens now. */
    const pass = (ms) => { for (const [timer, waiting] of timers) { if (waiting.ms === ms) { page.clearTimeout(timer); waiting.run(); } } };
    return { shown, socket, sockets, client, pass, waits: (ms) => [...timers.values()].filter((timer) => timer.ms === ms).length };
}

test('#1363 the people of the room are announced all at once: nobody is taken for gone', async () => {
    const { shown, socket } = await roomPage();
    const people = ['host', 'bea', 'me'];
    const snapshot = { entities: [], presence: [], participants: people.map((peerId) => ({ peerId, displayName: peerId, avatarId: 'avatar-1', role: 'guest' })) };
    socket.says('room-joined', { participant: { peerId: 'me' } });
    socket.says('room-snapshot', snapshot);
    shown.length = 0;
    socket.says('room-snapshot', snapshot);
    assert.ok(shown.length > 0);
    shown.forEach((list) => assert.deepEqual(list, people));
});

test('#1375 a page that hears nothing for a minute takes its connection for dead, whatever it says later', async () => {
    const { socket, sockets, client, pass, waits } = await roomPage();
    socket.says('room-joined', { participant: { peerId: 'me' } });
    for (let beat = 0; beat < 3; beat += 1) {
        socket.says('heartbeat');
    }
    assert.equal(waits(60_000), 1, 'each message starts the minute again');
    assert.equal(client.getState().connectionStatus, 'connected');
    const { onclose, onmessage } = socket;
    pass(60_000);
    assert.deepEqual([client.getState().connectionStatus, client.connection().closes, socket.readyState], ['disconnected', 1, 3]);
    await new Promise((resolve) => { setTimeout(resolve, 1500); });
    const [, next] = sockets;
    next.readyState = 1;
    next.onopen();
    next.says('room-joined', { participant: { peerId: 'me' } });
    onmessage({ data: JSON.stringify({ type: 'session-ended', payload: {} }) });
    onclose({ code: 1006 });
    assert.deepEqual([client.getState().connectionStatus, client.connection().closes, sockets.length], ['connected', 1, 2]);
});
