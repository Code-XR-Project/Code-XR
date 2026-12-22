/**
 * #707 (VR review): "reset view" inside a headset session. The rig's height
 * there belongs to codexr-immersive-rig (0 for a real session, where the
 * device pose supplies the eye height), so a reset keeps it instead of
 * writing the desktop 1.75 m, which floated a VR viewer ~3.4 m over the
 * floor. In AR the reset spot is the rig's AR recenter spot (arX / arZ),
 * not the desktop spawn. The dependency graph's own reset (the voice "reset
 * view" of the other modes went with the voice grammar in #1159).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

/** A rig as A-Frame shows it to these runtimes: a position attribute backed by object3D, the adapter's data. */
function fakeRig(start, adapterData) {
    const position = { x: start.x, y: start.y, z: start.z };
    const rotation = { x: 0, y: 0, z: 0 };
    const writes = [];
    const rig = {
        object3D: { position },
        components: adapterData ? { 'codexr-immersive-rig': { data: adapterData } } : {},
        getAttribute: (name) => (name === 'position' ? position : name === 'rotation' ? rotation : null),
        setAttribute: (name, value) => {
            writes.push([name, value]);
            const [x, y, z] = String(value).split(' ').map(Number);
            Object.assign(name === 'position' ? position : rotation, { x, y, z });
        },
    };
    return { rig, position, rotation, writes };
}

function fakeScene(states, realSession) {
    return { is: (s) => states.includes(s), xrSession: realSession ? {} : undefined };
}

function fakeDocument(rig, scene) {
    rig.sceneEl = scene;
    return {
        getElementById: (id) => (id === 'rig' ? rig : null),
        querySelector: (selector) => (selector === 'a-scene' ? scene : null),
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {},
    };
}

function depgraphReset(rig, scene) {
    const context = { console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, clearTimeout() {} };
    context.window = context;
    vm.runInNewContext(readAssembledRuntime('dependency-graph', 'dependencyGraphRuntime.js'), context);
    context.document = fakeDocument(rig, scene);
    context.CodeXRDependencyGraphRuntime.resetView();
}

const AR_SPOT = { arX: 0.07, arZ: -14.7, arRecenter: true };

test('dependency graph reset view: desktop spot on a desktop screen', () => {
    const r = fakeRig({ x: 3, y: 6, z: 2 }, AR_SPOT);
    depgraphReset(r.rig, fakeScene([], false));
    assert.deepEqual(r.position, { x: 0.07, y: 1.75, z: -10.75 });
    assert.deepEqual(r.rotation, { x: 0, y: 0, z: 0 });
});

test('dependency graph reset view: a real VR session keeps the rig at floor height', () => {
    const r = fakeRig({ x: 3, y: 0, z: 2 }, AR_SPOT);
    depgraphReset(r.rig, fakeScene(['vr-mode'], true));
    assert.deepEqual(r.position, { x: 0.07, y: 0, z: -10.75 }, 'y stays 0: the headset pose owns the eye height');
});

test('dependency graph reset view: AR returns to the AR recenter spot, height kept', () => {
    const r = fakeRig({ x: 3, y: 0, z: 2 }, AR_SPOT);
    depgraphReset(r.rig, fakeScene(['ar-mode'], true));
    assert.deepEqual(r.position, { x: 0.07, y: 0, z: -14.7 });
    assert.deepEqual(r.rotation, { x: 0, y: 0, z: 0 });
});
