// PNL-4: a refused action (forbidden, forbidden-entity, session-unreachable)
// was announced only by a fixed DOM toast, which a headset never draws.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { requireAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const collaborationRuntime = requireAssembledRuntime('collaboration', 'codexrCollaborationRuntime.js');

function createElement(tag) {
    return {
        tagName: String(tag).toUpperCase(),
        id: '',
        style: {},
        attributes: {},
        children: [],
        textContent: '',
        addEventListener(name, listener) { this[`on${name}`] = listener; },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        setAttribute(name, value) { this.attributes[name] = String(value); },
        getAttribute(name) { return this.attributes[name]; },
    };
}

function findById(node, id) {
    if (node.id === id) { return node; }
    for (const child of node.children || []) {
        const hit = findById(child, id);
        if (hit) { return hit; }
    }
    return null;
}

function createHarness(states) {
    const sockets = [];
    function FakeWebSocket() { this.readyState = 0; this.sent = []; sockets.push(this); }
    FakeWebSocket.prototype.send = function () {};
    FakeWebSocket.prototype.close = function () {};
    FakeWebSocket.OPEN = 1;
    FakeWebSocket.CONNECTING = 0;
    const body = createElement('body');
    const head = createElement('a-entity');
    head.id = 'head';
    body.appendChild(head);
    const scene = { is: (state) => states.includes(state) };
    const timers = [];
    const copied = [];
    const fakeWindow = {
        document: {
            body, readyState: 'complete', createElement,
            getElementById(id) { return findById(body, id); },
            querySelector(selector) {
                if (selector === '#head') { return head; }
                if (selector === 'a-scene') { return scene; }
                return null;
            },
            addEventListener() {}, dispatchEvent() { return true; },
        },
        navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
        location: { protocol: 'http:', host: '127.0.0.1:7777' },
        WebSocket: FakeWebSocket, CustomEvent: class {}, addEventListener() {},
        setTimeout(callback, ms) { timers.push({ callback, ms }); return timers.length; },
        clearTimeout() {},
        console: { log() {}, warn() {}, error() {} },
    };
    const client = collaborationRuntime.createClient(fakeWindow);
    return {
        body, head, timers, copied,
        async connect() {
            client.connect({ presenceEnabled: false, cursorPresenceEnabled: false });
            await new Promise((resolve) => setImmediate(resolve));
            const socket = sockets[0];
            socket.readyState = 1;
            socket.onopen();
            return socket;
        },
    };
}

function vrNoticeText(panel) {
    return panel.children.find((child) => child.tagName === 'A-TEXT').attributes.value;
}

test('PNL-4 in a VR session a refused action is also shown on a panel hung from the camera', async () => {
    const harness = createHarness(['vr-mode']);
    const socket = await harness.connect();
    socket.onmessage({ data: JSON.stringify({ type: 'error', payload: { code: 'forbidden', message: 'Only the host can do this.' } }) });

    assert.equal(findById(harness.body, 'codexrCollaborationNotice').style.display, 'block', 'the DOM toast stays');
    const panel = harness.head.children.find((child) => child.id === 'codexrCollaborationNoticeVr');
    assert.ok(panel, 'the notice is mirrored under the camera');
    assert.equal(panel.attributes.visible, 'true');
    assert.equal(vrNoticeText(panel), 'Only the host can do this.');

    // It hides with the toast.
    harness.timers.filter((timer) => timer.ms === 6000).at(-1).callback();
    assert.equal(panel.attributes.visible, 'false');
});

test('PNL-4 AR sessions (only ar-mode) get the panel too, and its text only uses glyphs the scene font has', async () => {
    const harness = createHarness(['ar-mode']);
    const socket = await harness.connect();
    // Without the scene font runtime loaded, the A-Frame default font is ASCII only.
    socket.onmessage({ data: JSON.stringify({ type: 'error', payload: { code: 'forbidden-entity', message: 'Entities of kind “screen” are owned by the server — sí.' } }) });
    const panel = harness.head.children.find((child) => child.id === 'codexrCollaborationNoticeVr');
    assert.ok(panel);
    const value = vrNoticeText(panel);
    assert.match(value, /^[\x20-\x7e]*$/);
    assert.equal(value, 'Entities of kind "screen" are owned by the server - si.');
});

test('PNL-4 the panel text goes through CodeXRTextFont.displayText when the scene font is installed', async () => {
    const previous = globalThis.CodeXRTextFont;
    globalThis.CodeXRTextFont = { displayText: (value) => `[${value}]`, isInstalled: () => true };
    try {
        const harness = createHarness(['vr-mode']);
        const socket = await harness.connect();
        socket.onmessage({ data: JSON.stringify({ type: 'error', payload: { code: 'session-unreachable', message: 'Sesión' } }) });
        const panel = harness.head.children.find((child) => child.id === 'codexrCollaborationNoticeVr');
        assert.equal(vrNoticeText(panel), '[Sesión]');
    } finally {
        globalThis.CodeXRTextFont = previous;
    }
});

test('PNL-4 on a screen only the DOM toast shows (no panel is built)', async () => {
    const harness = createHarness([]);
    const socket = await harness.connect();
    socket.onmessage({ data: JSON.stringify({ type: 'error', payload: { code: 'forbidden', message: 'Only the host can do this.' } }) });
    assert.equal(findById(harness.body, 'codexrCollaborationNotice').style.display, 'block');
    assert.equal(harness.head.children.length, 0);
});

test('#1199 the notice of a guest who waits has a button that copies their code, and other notices have none', async () => {
    const harness = createHarness([]);
    const socket = await harness.connect();
    socket.onmessage({ data: JSON.stringify({ type: 'host-notice', payload: { message: 'Luis wants to enter: 123456', code: '123456' } }) });
    const notice = findById(harness.body, 'codexrCollaborationNotice');
    const [button] = notice.children;
    assert.equal(button.textContent, 'Copy code');
    assert.equal(button.style.pointerEvents, 'auto', 'the rest of the notice lets clicks through to the scene');
    button.onclick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(harness.copied, ['123456']);
    assert.equal(button.textContent, 'Copied');
    assert.equal(harness.timers.at(-1).ms, 60000);

    const plain = createHarness([]);
    (await plain.connect()).onmessage({ data: JSON.stringify({ type: 'host-notice', payload: { message: 'The link is active.' } }) });
    assert.equal(findById(plain.body, 'codexrCollaborationNotice').children.length, 0);
});
