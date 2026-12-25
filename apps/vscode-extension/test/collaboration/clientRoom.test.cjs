'use strict';

/** The page's side of the room (codexrCollaborationRuntime), without a browser. */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');

const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });

/** A page and its connection; `shown` is each list of people it announced. */
async function roomPage() {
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
        console: { log() {}, info() {}, warn() {}, error: console.error }, setTimeout: (run, ms) => setTimeout(run, ms).unref(), clearTimeout, setInterval: (run, ms) => setInterval(run, ms).unref(), clearInterval,
        WebSocket: Socket, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
        location: { host: 'localhost:1', protocol: 'http:' }, document, navigator: {}, fetch: async () => ({ ok: true, json: async () => ({ roomId: 'r' }) }), addEventListener() {},
    };
    page.window = page;
    vm.runInNewContext(readAssembledRuntime('collaboration', 'codexrCollaborationRuntime.js'), page);
    page.CodeXRCollaborationRuntime.getClient(page);
    await tick();
    const [socket] = sockets;
    socket.readyState = 1;
    socket.onopen();
    return { shown, socket };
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
