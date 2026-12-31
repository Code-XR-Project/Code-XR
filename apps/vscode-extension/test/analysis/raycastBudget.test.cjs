// Raycast budget (#621): the pointer runtime patches A-Frame's raycaster so a
// pointer that did not move is re-tested at a lower rate, a press always
// re-tests first, the auto-refresh observer only watches what the selector
// reads, and instanced meshes skip instances the ray cannot reach.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');

const runtimePath = path.resolve(__dirname, '..', '..', 'templates', 'components', 'codexr', 'pointer-policy', 'codexrPointerPolicyRuntime.js');
const runtimeSource = readAssembledRuntime('pointer-policy', 'codexrPointerPolicyRuntime.js');

/** A stand-in for A-Frame's raycaster component: just the members the patch touches. */
function fakeAframe() {
    const calls = { checks: 0, originalTock: 0, observed: [] };
    function RaycasterComponent() {}
    RaycasterComponent.prototype = {
        tock(time) { calls.originalTock += 1; this.lastOriginalTock = time; },
        update() {},
        remove() {},
        addEventListeners() { calls.observed.push('all'); },
        removeEventListeners() {},
        updateOriginDirection() {},
        checkIntersections() { calls.checks += 1; },
        setDirty() { this.dirty = true; },
    };
    return {
        calls,
        AFRAME: {
            components: { raycaster: { Component: RaycasterComponent } },
            registerComponent() {},
        },
        RaycasterComponent,
    };
}

function load() {
    const fake = fakeAframe();
    const listeners = {};
    const context = {
        AFRAME: fake.AFRAME,
        setTimeout() { return 0; },
        clearTimeout() {},
        addEventListener(name, handler, capture) { (listeners[name] = listeners[name] || []).push({ handler, capture }); },
    };
    context.window = context;
    context.globalThis = context;
    vm.runInNewContext(runtimeSource, context, { filename: runtimePath });
    return { fake, listeners, budget: context.CodeXRRaycastBudget };
}

function raycasterInstance(fake, data) {
    const instance = Object.create(fake.RaycasterComponent.prototype);
    instance.data = Object.assign({ enabled: true, interval: 0, objects: '.babiaxraycasterclass', autoRefresh: true }, data);
    const vec = (x, y, z) => ({ x, y, z, set(a, b, c) { this.x = a; this.y = b; this.z = c; return this; } });
    instance.raycaster = { ray: { origin: vec(0, 1.6, 0), direction: vec(0, 0, -1) } };
    instance.el = { sceneEl: { time: 0 }, isPlaying: true };
    instance.dirty = false;
    return instance;
}

test('the selector decides which attributes the auto-refresh observer watches', () => {
    const { budget } = load();
    assert.deepEqual([...budget.observedAttributes('.babiaxraycasterclass')], ['class', 'id']);
    assert.deepEqual([...budget.observedAttributes('[data-raycastable], .a')], ['class', 'id', 'data-raycastable']);
    // Unreadable or empty selectors keep A-Frame's observe-everything behaviour.
    assert.equal(budget.observedAttributes(''), null);
    assert.equal(budget.observedAttributes('.a:not(.b)'), null);
});

test('a still ray is re-tested at the idle rate, a moving one at the moving rate', () => {
    const { budget } = load();
    const { movingIntervalMs, idleIntervalMs } = budget.settings;
    const gate = budget.createGate();
    const ray = { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } };
    assert.equal(budget.sampleRay(gate, ray), true, 'the first sample counts as a move');
    assert.equal(budget.shouldCheck(gate, 0, false), true, 'first check runs at once');
    gate.checkedAt = 0; gate.moved = false;
    assert.equal(budget.sampleRay(gate, ray), false);
    assert.equal(budget.shouldCheck(gate, movingIntervalMs, false), false, 'still: no check at the moving rate');
    assert.equal(budget.shouldCheck(gate, idleIntervalMs, false), true, 'still: checked at the idle rate');
    ray.direction.x = 0.01;
    assert.equal(budget.sampleRay(gate, ray), true);
    assert.equal(budget.shouldCheck(gate, movingIntervalMs - 1, false), false);
    assert.equal(budget.shouldCheck(gate, movingIntervalMs, false), true, 'moving: checked at the moving rate');
    gate.moved = false;
    assert.equal(budget.shouldCheck(gate, movingIntervalMs, true), true, 'a changed object list counts like a move');
    assert.equal(budget.shouldCheck(gate, -5, false), true, 'a clock that went back re-tests');
});

test('the patched tock skips frames, and an explicit interval keeps A-Frame\'s behaviour', () => {
    const { fake, budget } = load();
    const pointer = raycasterInstance(fake);
    const frame = 1000 / 72;
    for (let i = 0; i < 72; i += 1) { pointer.tock(i * frame); }
    // One second at 72 Hz with a still ray: ~1000 / idleIntervalMs checks.
    const still = fake.calls.checks;
    assert.ok(still >= 9 && still <= 11, `${still} checks in a still second`);
    fake.calls.checks = 0;
    for (let i = 72; i < 144; i += 1) {
        pointer.raycaster.ray.direction.x = i * 0.001;
        pointer.tock(i * frame);
    }
    // Moving: every other frame (about 36 checks in a second).
    assert.ok(fake.calls.checks >= 30 && fake.calls.checks <= 40, `${fake.calls.checks} checks in a moving second`);
    assert.equal(budget.stats().length, 0, 'no document: stats stay empty');

    const authored = raycasterInstance(fake, { interval: 50 });
    authored.tock(10);
    assert.equal(fake.calls.originalTock, 1, 'interval > 0 goes to A-Frame\'s own tock');

    const disabled = raycasterInstance(fake, { enabled: false });
    fake.calls.checks = 0;
    disabled.tock(0);
    assert.equal(fake.calls.checks, 0, 'a disabled raycaster never checks');
});

test('a press brings a pointer that skipped the last frame up to that frame, never further', () => {
    const { fake, listeners } = load();
    for (const name of ['mousedown', 'touchstart', 'triggerdown', 'gripdown', 'selectstart']) {
        assert.ok(listeners[name]?.some((entry) => entry.capture === true), `${name} listened in the capture phase`);
    }
    const pointer = raycasterInstance(fake);
    const seen = [];
    pointer.checkIntersections = function () { this.updateOriginDirection(); seen.push(this.raycaster.ray.direction.x); };
    pointer.tock(0);
    pointer.raycaster.ray.direction.x = 0.2; // the ray on the skipped frame
    pointer.tock(5);
    assert.deepEqual(seen, [0], 'the second frame was skipped');
    // A mousemove after that frame moves the data, not what the press sees.
    pointer.updateOriginDirection = function () { this.raycaster.ray.direction.x = 0.9; };
    listeners.mousedown[0].handler({});
    assert.deepEqual(seen, [0, 0.2], 'the press checked with the skipped frame\'s ray');
    listeners.mousedown[0].handler({});
    assert.equal(seen.length, 2, 'nothing skipped since: a second press checks nothing');
    pointer.tock(6);
    pointer.remove();
    listeners.mousedown[0].handler({});
    assert.equal(seen.length, 2, 'a removed pointer is forgotten');
});

test('the observer only watches the attributes the selector reads', () => {
    const { fake } = load();
    const observed = [];
    const pointer = raycasterInstance(fake);
    pointer.observer = { observe(target, options) { observed.push(options); }, disconnect() {} };
    pointer.el.sceneEl.addEventListener = () => {};
    pointer.addEventListeners();
    assert.deepEqual([...observed[0].attributeFilter], ['class', 'id']);
    assert.equal(observed[0].childList, true);
    assert.equal(observed[0].subtree, true);
    const open = raycasterInstance(fake, { objects: '' });
    open.addEventListeners();
    assert.deepEqual(fake.calls.observed, ['all'], 'no selector: A-Frame\'s own observer');
});

test('the instanced filter only skips instances whose sphere the ray misses', () => {
    const { budget } = load();
    // Ray along -z from the origin.
    assert.equal(budget.raySphereMiss(0, 0, 0, 0, 0, -1, 0, 0, -5, 0.5), false, 'straight ahead');
    assert.equal(budget.raySphereMiss(0, 0, 0, 0, 0, -1, 0.4, 0, -5, 0.5), false, 'grazing inside the radius');
    assert.equal(budget.raySphereMiss(0, 0, 0, 0, 0, -1, 0.6, 0, -5, 0.5), true, 'beside it');
    assert.equal(budget.raySphereMiss(0, 0, 0, 0, 0, -1, 0, 0, 5, 0.5), true, 'behind the origin');
    assert.equal(budget.raySphereMiss(0, 0, 0, 0, 0, -1, 0, 0, 0.3, 0.5), false, 'the origin inside the sphere');
    assert.equal(budget.raySphereMiss(0, 0, 0, 0, 0, -1, 0.01, 0, -5, 0), true, 'a hidden (zero-scale) instance off the ray');
});

test('a control that is not drawn does not take the press of what is under it (#1586)', () => {
    const { fake } = load();
    const control = (visible, parentVisible, interactive = true) => ({ object: { el: { object3D: { visible, parent: { visible: parentVisible, parent: null } }, hasAttribute: () => interactive } } });
    const folded = control(false, true);
    const inFoldedPanel = control(true, false);
    const hitArea = control(false, true, false);
    const drawn = control(true, true);
    const pointer = raycasterInstance(fake);
    pointer.raycaster.intersectObjects = (_objects, _deep, found) => { found.push(folded, inFoldedPanel, hitArea, drawn); return found; };
    pointer.checkIntersections();
    pointer.checkIntersections();
    const found = [];
    pointer.raycaster.intersectObjects([], true, found);
    assert.deepEqual(found, [hitArea, drawn]);
});
