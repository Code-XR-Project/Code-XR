// How a remote avatar is drawn from a published pose: the body root is the
// eye point (RIG-3), and a steady avatar costs nothing per frame (PRF-6).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { FakeTHREE, resetAllocations, allocations } = require('./fakeThree.cjs');
const { Vector3 } = FakeTHREE;

const close = (actual, expected, label) => {
    ['x', 'y', 'z'].forEach((axis) => assert.ok(
        Math.abs(actual[axis] - expected[axis]) < 1e-9,
        `${label}.${axis}: expected ${expected[axis]}, got ${actual[axis]}`,
    ));
};

function loadAvatarComponentDefinition() {
    const modulePath = path.join(projectRoot, 'templates', 'components', 'codexr', 'avatar', 'codexrAvatarRuntime.js');
    const captured = {};
    const previousAframe = globalThis.AFRAME;
    globalThis.AFRAME = { components: {}, registerComponent(name, definition) { captured[name] = definition; } };
    delete require.cache[require.resolve(modulePath)];
    require(modulePath);
    delete require.cache[require.resolve(modulePath)];
    globalThis.AFRAME = previousAframe;
    return captured['codexr-avatar'];
}

function createAvatarContext(cameraPosition) {
    let setAttributeCalls = 0;
    const part = (extra = {}) => ({
        object3D: {
            visible: true,
            position: new Vector3(),
            rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
            getWorldPosition(target) { return target.set(0, 2, 0); },
        },
        // Like A-Frame's `visible` component: the attribute lands on object3D.visible.
        setAttribute(name, value) {
            setAttributeCalls += 1;
            if (name === 'visible') { this.object3D.visible = value === true || value === 'true'; }
        },
        removeAttribute() {},
        getObject3D() { return null; },
        ...extra,
    });
    const camera = { getWorldPosition(target) { return target.set(cameraPosition.x, cameraPosition.y, cameraPosition.z); } };
    const definition = loadAvatarComponentDefinition();
    const context = Object.assign(Object.create(definition), {
        data: { smoothing: 12, lodDistance: 12, hideDistance: 32, peerId: 'peer', displayName: 'Peer' },
        el: part({ sceneEl: { camera } }),
        bodyRoot: part(),
        modelEl: part(),
        proceduralRoot: part(),
        leftHandEl: part(),
        rightHandEl: part(),
        labelRoot: part(),
        waveArm: part(),
        clips: { idle: '', walk: '', run: '' },
        currentAnimation: '',
        lastMovementAt: 0,
        modelActive: false,
    });
    return { context, setAttributeCalls: () => setAttributeCalls };
}

function withThree(callback) {
    const previous = globalThis.THREE;
    globalThis.THREE = FakeTHREE;
    try { return callback(); } finally { globalThis.THREE = previous; }
}

test('PRF-6 a remote avatar in steady state allocates no vectors and writes no attributes per frame', () => withThree(() => {
    const { context, setAttributeCalls } = createAvatarContext({ x: 0, y: 1.6, z: 4 });
    context.target = {
        head: { position: { x: 1, y: 1.6, z: -2 }, rotation: { x: 0, y: 30, z: 0 } },
        body: { position: { x: 1, y: 1.6, z: -2 }, rotation: { x: 0, y: 0, z: 0 } },
        leftHand: { position: { x: 0.8, y: 1.1, z: -2.3 }, rotation: { x: 0, y: 0, z: 0 } },
        rightHand: { position: { x: 1.2, y: 1.1, z: -2.3 }, rotation: { x: 0, y: 0, z: 0 } },
    };
    for (let frame = 0; frame < 5; frame += 1) { context.tick(frame * 16, 16); }
    resetAllocations();
    const writesBefore = setAttributeCalls();
    for (let frame = 5; frame < 65; frame += 1) { context.tick(frame * 16, 16); }
    assert.equal(allocations(), 0, 'no Vector3 per frame once warm');
    assert.equal(setAttributeCalls() - writesBefore, 0, 'no setAttribute per frame when nothing changes');
    // And the decisions themselves are unchanged: procedural body, hands and tag shown.
    assert.equal(context.el.object3D.visible, true);
    assert.equal(context.bodyRoot.object3D.visible, true);
    assert.equal(context.proceduralRoot.object3D.visible, true);
    assert.equal(context.modelEl.object3D.visible, false);
    assert.equal(context.leftHandEl.object3D.visible, true);
    assert.equal(context.labelRoot.object3D.visible, true);
}));

test('PRF-6 visibility still follows distance: beyond hideDistance body and hands hide, back in range they show', () => withThree(() => {
    const cameraAt = { x: 0, y: 1.6, z: 0 };
    const { context } = createAvatarContext(cameraAt);
    context.target = {
        head: { position: { x: 0, y: 1.6, z: -2 } },
        body: { position: { x: 0, y: 1.6, z: -2 } },
        leftHand: { position: { x: 0, y: 1, z: -2 } },
        rightHand: null,
    };
    context.bodyRoot.object3D.position.set(0, 1.6, -2);
    context.tick(0, 16);
    assert.equal(context.leftHandEl.object3D.visible, true);
    assert.equal(context.rightHandEl.object3D.visible, false);
    cameraAt.z = 100;
    context.tick(16, 16);
    assert.equal(context.bodyRoot.object3D.visible, false);
    assert.equal(context.leftHandEl.object3D.visible, false);
    cameraAt.z = 0;
    context.tick(32, 16);
    assert.equal(context.bodyRoot.object3D.visible, true);
    assert.equal(context.leftHandEl.object3D.visible, true);
}));

test('RIG-3 receiver: the body root is the eye point; a pose without `body` uses the head, not head minus an eye height', () => withThree(() => {
    const { context } = createAvatarContext({ x: 0, y: 1.6, z: 4 });
    context.target = { head: { position: { x: 3, y: 1.7, z: -1 }, rotation: { y: 0 } }, body: null, leftHand: null, rightHand: null };
    for (let frame = 0; frame < 200; frame += 1) { context.tick(frame * 16, 16); }
    close(context.bodyRoot.object3D.position, { x: 3, y: 1.7, z: -1 }, 'bodyRoot');
}));

test('#1386 a name that the scene font cannot write is drawn, and let go when it changes', () => withThree(() => {
    const { context } = createAvatarContext({ x: 0, y: 1.6, z: 4 });
    const written = [];
    const drawn = [];
    const gone = [];
    const disposable = (name, extra) => ({ dispose() { gone.push(name); }, ...extra });
    const inScene = new Set();
    Object.assign(FakeTHREE, {
        CanvasTexture: class { constructor() { Object.assign(this, disposable('texture')); } },
        PlaneGeometry: class { constructor() { Object.assign(this, disposable('geometry')); } },
        MeshBasicMaterial: class { constructor({ map }) { Object.assign(this, disposable('material', { map })); } },
        Mesh: class { constructor(geometry, material) { Object.assign(this, { geometry, material, parent: context.labelRoot.object3D }); } },
    });
    Object.assign(context.labelRoot.object3D, { add: (mesh) => inScene.add(mesh), remove: (mesh) => inScene.delete(mesh) });
    context.el.ownerDocument = { createElement: () => ({ getContext: () => ({ fillText: (text) => drawn.push(text) }) }) };
    context.labelEl = { setAttribute: (name, value) => { if (name === 'value') { written.push(value); } } };
    const previous = globalThis.CodeXRTextFont;
    globalThis.CodeXRTextFont = { supports: (character) => character.codePointAt(0) < 0x180 };
    try {
        const call = (displayName) => { const oldData = { ...context.data }; context.data.displayName = displayName; context.update(oldData); };
        call('Иван \u{1f680}');
        assert.deepEqual([drawn, written, inScene.size], [['Иван \u{1f680}'], [''], 1]);
        call('Íñigo');
        assert.deepEqual([drawn.length, written.at(-1), inScene.size, gone.length], [1, 'Íñigo', 0, 3]);
    } finally { globalThis.CodeXRTextFont = previous; }
}));

test('#1563 an avatar waves once per ask, comes back to rest, and walking ends it', () => withThree(() => {
    const { context } = createAvatarContext({ x: 0, y: 1.6, z: 4 });
    const played = [];
    context.playAnimation = (state) => { if (played.at(-1) !== state) { played.push(state); } };
    const stand = (x) => { const position = { x, y: 1.6, z: -2 }; context.target = { head: { position, rotation: { y: 0 } }, body: { position } }; };
    let time = 0;
    const run = (ms) => { for (const end = time + ms; time < end; time += 16) { context.tick(time, 16); } };
    stand(0);
    run(2000);
    assert.deepEqual([played.at(-1), context.waveArm.object3D.visible], ['idle', false]);
    context.wave();
    run(1000);
    assert.deepEqual([played.at(-1), context.waveArm.object3D.visible], ['wave', true], 'with an arm also when it is drawn without the model');
    context.wave();
    run(2500);
    assert.deepEqual([played.at(-1), context.waveArm.object3D.visible], ['idle', false], 'asked again meanwhile, it does not start over');
    context.wave();
    run(200);
    stand(3);
    run(300);
    assert.notEqual(played.at(-1), 'wave');
    assert.equal(context.waveArm.object3D.visible, false);
}));

test('#1563 the goodbye swings the hand for longer, and only there does it differ from the Wave of the model', () => withThree(() => {
    class Track { constructor(name, times, values) { Object.assign(this, { name, times: Float32Array.from(times), values: Float32Array.from(values) }); } }
    const previous = FakeTHREE.AnimationClip;
    FakeTHREE.AnimationClip = class { constructor(name, duration, tracks) { Object.assign(this, { name, duration, tracks }); } };
    try {
        const { goodbyeClip } = require(path.join(projectRoot, 'templates', 'components', 'codexr', 'avatar', 'codexrAvatarRuntime.js'));
        const keys = Array.from({ length: 45 }, (_, index) => index / 24);
        const wave = { name: 'Wave', duration: 44 / 24, tracks: [new Track('Arm.quaternion', keys, keys.flatMap((_, index) => [index, 0, 0, 1])), new Track('Foot.position', [0, 44 / 24], [1, 2, 3, 1, 2, 3])] };
        const [arm, foot] = goodbyeClip([wave]).tracks;
        const shown = Array.from(arm.values).filter((_, index) => index % 4 === 0);
        const swing = Array.from({ length: 18 }, (_, index) => 17 + index);
        assert.deepEqual(shown, [...keys.keys()].slice(0, 35).concat(swing, swing, [...keys.keys()].slice(35)));
        arm.times.forEach((time, index) => assert.ok(Math.abs(time - (index / 24)) < 1e-5, 'evenly in time, key ' + index));
        assert.deepEqual([foot.times.length, Array.from(foot.values)], [2, [1, 2, 3, 1, 2, 3]]);
        assert.ok(Math.abs(foot.times[1] - (80 / 24)) < 1e-5);
        assert.equal(goodbyeClip([{ name: 'Idle', duration: 3, tracks: [] }]), null);
        assert.equal(goodbyeClip(undefined), null);
    } finally { FakeTHREE.AnimationClip = previous; }
}));
