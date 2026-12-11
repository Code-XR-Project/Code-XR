// What a person publishes about themselves: head, body, hands and laser
// (RIG-3, RIG-4, RIG-5).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { requireAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const collaborationRuntime = requireAssembledRuntime('collaboration', 'codexrCollaborationRuntime.js');

const { FakeTHREE } = require('./fakeThree.cjs');

// A world matrix: yaw (radians) then translation.
function matrix(position, yaw = 0) {
    const c = Math.cos(yaw); const s = Math.sin(yaw);
    return { elements: [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, position.x, position.y, position.z, 1] };
}
function entity(worldPosition, extra = {}) {
    return {
        object3D: {
            matrixWorld: matrix(worldPosition, extra.yaw),
            updateWorldMatrix() {},
            getWorldPosition(target) { return target.set(worldPosition.x, worldPosition.y, worldPosition.z); },
            getWorldQuaternion(target) { return target; },
        },
        components: extra.components || {},
    };
}
function controller(worldPosition, raycaster, yaw) {
    const components = { 'tracked-controls': { controllerPresent: true } };
    if (raycaster) {
        components.raycaster = { data: { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 }, useWorldCoordinates: false, ...raycaster } };
    }
    return entity(worldPosition, { components, yaw });
}

function createPresenceHarness({ rig, head, left = null, right = null, states = [] }) {
    const sockets = [];
    function FakeWebSocket() { this.readyState = 0; this.sent = []; sockets.push(this); }
    FakeWebSocket.prototype.send = function (data) { this.sent.push(JSON.parse(data)); };
    FakeWebSocket.prototype.close = function () {};
    FakeWebSocket.OPEN = 1;
    FakeWebSocket.CONNECTING = 0;
    const scene = { is: (state) => states.includes(state) };
    const timers = [];
    const element = () => ({ style: {}, children: [], appendChild(child) { return child; }, setAttribute() {} });
    const nodes = { '#head': head, '#rig': rig, '#leftController': left, '#rightController': right, 'a-scene': scene };
    const fakeWindow = {
        document: {
            body: element(), readyState: 'complete', createElement: element,
            getElementById() { return null; },
            querySelector(selector) { return nodes[selector] || null; },
            addEventListener() {}, dispatchEvent() { return true; },
        },
        location: { protocol: 'http:', host: '127.0.0.1:7777' },
        WebSocket: FakeWebSocket, CustomEvent: class {}, addEventListener() {},
        setTimeout(callback) { timers.push(callback); return timers.length; },
        clearTimeout() {},
        console: { log() {}, warn() {}, error() {} },
    };
    const client = collaborationRuntime.createClient(fakeWindow);
    return {
        async presence() {
            const previous = globalThis.THREE;
            globalThis.THREE = FakeTHREE;
            try {
                client.connect({ presenceEnabled: true, cursorPresenceEnabled: false });
                await new Promise((resolve) => setImmediate(resolve));
                const socket = sockets[0];
                socket.readyState = 1;
                socket.onopen();
                socket.onmessage({ data: JSON.stringify({ type: 'room-joined', peerId: 'me', roomId: 'r', payload: { localView: false } }) });
                timers.splice(0).forEach((callback) => callback());
                const updates = socket.sent.filter((message) => message.type === 'presence-update');
                assert.ok(updates.length > 0, 'a presence update is sent');
                return updates.at(-1).payload;
            } finally {
                globalThis.THREE = previous;
            }
        },
    };
}

const close = (actual, expected, label) => {
    ['x', 'y', 'z'].forEach((axis) => assert.ok(
        Math.abs(actual[axis] - expected[axis]) < 1e-9,
        `${label}.${axis}: expected ${expected[axis]}, got ${actual[axis]}`,
    ));
};

test('RIG-3 desktop: the body is still published at the rig (camera at the rig origin), so desktop avatars do not move', async () => {
    const at = { x: 0.07, y: 1.75, z: -10.75 };
    const payload = await createPresenceHarness({ rig: entity(at), head: entity(at) }).presence();
    close(payload.body.position, at, 'body');
    close(payload.head.position, at, 'head');
});

test('RIG-3 real VR session: the body follows the tracked head, not the floor-level rig the user walks away from', async () => {
    // A real session drops the rig to y 0; the headset pose carries height and room-scale steps.
    const rig = entity({ x: 2, y: 0, z: -3 });
    const headWorld = { x: 2.5, y: 1.58, z: -2.4 };
    const payload = await createPresenceHarness({ rig, head: entity(headWorld), states: ['vr-mode'] }).presence();
    close(payload.body.position, headWorld, 'body');
    assert.ok(payload.body.rotation, 'body keeps a rotation field for older peers');
});

test('RIG-4 the published laser is the world ray of the controller whose raycaster is enabled, along the raycaster direction', async () => {
    // Touch-style raycaster: aims ~37 degrees down from the grip axis, and here the LEFT hand holds the laser.
    const tilted = { x: 0, y: -0.6, z: -0.8 };
    const left = controller({ x: -0.3, y: 1.2, z: -0.4 }, { enabled: true, direction: tilted, origin: { x: 0, y: 0, z: -0.05 } });
    const right = controller({ x: 0.3, y: 1.2, z: -0.4 }, { enabled: false });
    const at = { x: 0, y: 0, z: 0 };
    const payload = await createPresenceHarness({ rig: entity(at), head: entity({ x: 0, y: 1.6, z: 0 }), left, right, states: ['vr-mode'] }).presence();
    close(payload.ray.origin, { x: -0.3, y: 1.2, z: -0.45 }, 'ray.origin');
    close(payload.ray.direction, tilted, 'ray.direction');
});

test('RIG-4 the ray direction is turned by the controller world rotation', async () => {
    const right = controller({ x: 1, y: 1, z: 1 }, { enabled: true }, Math.PI / 2);
    const payload = await createPresenceHarness({ rig: entity({ x: 0, y: 0, z: 0 }), head: entity({ x: 0, y: 1.6, z: 0 }), right, states: ['vr-mode'] }).presence();
    close(payload.ray.direction, { x: -1, y: 0, z: 0 }, 'ray.direction');
});

test('RIG-4 a controller without a raycaster keeps the old grip-axis ray; one with it disabled publishes none', async () => {
    const bare = controller({ x: 0, y: 1, z: 0 }, null);
    const payload = await createPresenceHarness({ rig: entity({ x: 0, y: 0, z: 0 }), head: entity({ x: 0, y: 1.6, z: 0 }), right: bare, states: ['vr-mode'] }).presence();
    close(payload.ray.direction, { x: 0, y: 0, z: -1 }, 'ray.direction');

    const off = controller({ x: 0, y: 1, z: 0 }, { enabled: false });
    const none = await createPresenceHarness({ rig: entity({ x: 0, y: 0, z: 0 }), head: entity({ x: 0, y: 1.6, z: 0 }), right: off, left: controller({ x: 0, y: 1, z: 0 }, { enabled: false }), states: ['vr-mode'] }).presence();
    assert.equal(none.ray, null);
});

test('RIG-5 AR sessions (only ar-mode set) publish hands and the laser too', async () => {
    const left = controller({ x: -0.2, y: 1.1, z: -0.3 }, { enabled: false });
    const right = controller({ x: 0.2, y: 1.1, z: -0.3 }, { enabled: true });
    const payload = await createPresenceHarness({ rig: entity({ x: 0, y: 0, z: 0 }), head: entity({ x: 0, y: 1.5, z: 0 }), left, right, states: ['ar-mode'] }).presence();
    close(payload.leftHand.position, { x: -0.2, y: 1.1, z: -0.3 }, 'leftHand');
    close(payload.rightHand.position, { x: 0.2, y: 1.1, z: -0.3 }, 'rightHand');
    close(payload.ray.origin, { x: 0.2, y: 1.1, z: -0.3 }, 'ray.origin');
});

test('outside a session no hands and no controller laser are published', async () => {
    const right = controller({ x: 0.2, y: 1.1, z: -0.3 }, { enabled: true });
    const payload = await createPresenceHarness({ rig: entity({ x: 0, y: 1.6, z: 0 }), head: entity({ x: 0, y: 1.6, z: 0 }), right }).presence();
    assert.equal(payload.rightHand, null);
    assert.equal(payload.ray, null);
});


