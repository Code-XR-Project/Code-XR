'use strict';

/**
 * The shared desktop camera flight (#635, docs/xr/fly-to.md) in
 * codexrCommonRuntime.js: the framing maths (target bounds -> camera pose),
 * the mover the Agent Flow Director and every "fly to" share (eased arc,
 * soft follow, look-controls write, telling its own writes from the
 * viewer's) and the one-shot flyCameraTo (never in a headset, a cut under
 * reduced motion, any input hands back). The scene-level checks per entry
 * point are in the voice, forecast, project-evolution and mode-cycle
 * harnesses.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const source = fs.readFileSync(path.join(projectRoot, 'templates', 'components', 'common', 'codexrCommonRuntime.js'), 'utf8');

// ---- a minimal THREE: just what the mover touches ---------------------------

class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { return this.set(v.x, v.y, v.z); }
    add(v) { return this.set(this.x + v.x, this.y + v.y, this.z + v.z); }
    sub(v) { return this.set(this.x - v.x, this.y - v.y, this.z - v.z); }
    multiplyScalar(s) { return this.set(this.x * s, this.y * s, this.z * s); }
    /** Yaw-only rotation: the rigs here never pitch their body. */
    applyEuler(e) {
        const c = Math.cos(e.y || 0);
        const s = Math.sin(e.y || 0);
        return this.set(this.x * c + this.z * s, this.y, -this.x * s + this.z * c);
    }
}

function rotation() {
    return { x: 0, y: 0, z: 0, order: 'XYZ', set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
}

/** A desktop rig as Code-XR scenes build it: #rig (body) > #head (camera + look-controls). */
function makeScene({ immersive = false } = {}) {
    const look = { pitchObject: { rotation: rotation() }, yawObject: { rotation: rotation() }, data: { enabled: true } };
    const sceneObject = {};
    const body = { object3D: { position: new Vector3(0, 0, 5), rotation: rotation(), parent: sceneObject, updateMatrix() {} } };
    const head = {
        components: { 'look-controls': look, camera: { data: { fov: 80 } } },
        parentEl: body,
        object3D: {
            position: new Vector3(0, 1.6, 0),
            rotation: rotation(),
            updateMatrixWorld() {},
            getWorldPosition(v) { return v.copy(body.object3D.position).add(head.object3D.position); },
            // The camera's +z in the world, from the look-controls' yaw / pitch.
            getWorldDirection(v) {
                const yaw = look.yawObject.rotation.y;
                const pitch = look.pitchObject.rotation.x;
                return v.set(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
            },
        },
    };
    const listeners = {};
    const scene = {
        object3D: sceneObject,
        camera: { el: head, aspect: 16 / 9 },
        is: (state) => immersive && state === 'vr-mode',
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        fire(type, event = {}) { (listeners[type] || []).forEach((fn) => fn(event)); },
    };
    body.object3D.el = { sceneEl: scene };
    return { scene, body, head, look };
}

function loadRuntime(sceneSetup, { raf = true } = {}) {
    const docListeners = {};
    const frames = [];
    const document = {
        querySelector: (selector) => (selector === 'a-scene' ? sceneSetup.scene : null),
        addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
        createElement: () => ({ setAttribute() {} }),
    };
    const winListeners = {};
    const window = {
        document,
        AFRAME: { THREE: { Vector3 } },
        performance: { now: () => 0 },
        addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
        matchMedia: () => ({ matches: false }),
        cancelAnimationFrame() {},
    };
    if (raf) { window.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; }; }
    const sandbox = { window, globalThis: window, console, Math, Date, Number, Object, String, Array, JSON };
    vm.runInNewContext(source, sandbox, { filename: 'codexrCommonRuntime.js' });
    let clock = 0;
    return {
        api: window.CodeXRCommonRuntime,
        /** Runs queued animation frames, `ms` apart, until none is left or `limit` ran. */
        drain(ms = 16, limit = 1000) {
            let count = 0;
            while (frames.length && count < limit) {
                clock += ms;
                frames.shift()(clock);
                count += 1;
            }
            return count;
        },
        key(key) { (docListeners.keydown || []).forEach((fn) => fn({ key, target: { tagName: 'CANVAS' } })); },
        fireWindow(type) { (winListeners[type] || []).forEach((fn) => fn({ type })); },
    };
}

const box = (cx, cy, cz, half) => ({ minX: cx - half, minY: cy - half, minZ: cz - half, maxX: cx + half, maxY: cy + half, maxZ: cz + half });
const dist = (pose) => Math.hypot(pose.px - pose.tx, pose.py - pose.ty, pose.pz - pose.tz);
const near = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);

const { api } = loadRuntime(makeScene());

// ---- framing maths -----------------------------------------------------------

test('the framing pose aims at the centre of the bounds, from the side the viewer is on', () => {
    const pose = api.frameBoundsPose(box(2, 1, -3, 0.5), { x: 6, y: 1.6, z: -3 }, {});
    assert.equal(pose.tx, 2);
    assert.equal(pose.ty, 1);
    assert.equal(pose.tz, -3);
    assert.ok(pose.px > 2, 'comes in from +x, where the viewer stands');
    near(pose.pz, -3, 1e-9, 'no sideways swing');
    near(Math.atan2(pose.py - pose.ty, Math.hypot(pose.px - pose.tx, pose.pz - pose.tz)), 0.6, 1e-9, 'the default elevation');
    const fromBehind = api.frameBoundsPose(box(2, 1, -3, 0.5), { x: 2, y: 1.6, z: -9 }, {});
    assert.ok(fromBehind.pz < -3, 'a viewer behind the target is met from behind');
});

test('the bounding sphere fits the narrower field of view, with the margin', () => {
    const bounds = box(0, 0, 0, 1);
    const radius = Math.sqrt(3);
    for (const [fov, aspect] of [[80, 16 / 9], [80, 0.5], [60, 1]]) {
        const pose = api.frameBoundsPose(bounds, { x: 0, y: 0, z: 10 }, { fov, aspect, margin: 1.5, maxDistance: 100 });
        const halfV = (fov * Math.PI) / 360;
        const half = Math.min(halfV, Math.atan(Math.tan(halfV) * aspect));
        near(dist(pose), (radius * 1.5) / Math.sin(half), 1e-9, `distance at fov ${fov}, aspect ${aspect}`);
        assert.ok(Math.asin(radius / dist(pose)) < half, 'the sphere is inside the view cone');
    }
});

test('framing clamps the distance and the height, and survives a viewer straight above', () => {
    const tiny = api.frameBoundsPose(box(0, 0, 0, 0.001), { x: 0, y: 1, z: 3 }, {});
    near(dist(tiny), 1.2, 1e-9, 'a tiny box is seen from the minimum distance, never from inside it');
    const huge = api.frameBoundsPose(box(0, 0, 0, 50), { x: 0, y: 1, z: 3 }, {});
    near(dist(huge), 14, 1e-9, 'a huge box from the maximum distance');
    const low = api.frameBoundsPose(box(0, 0, 0, 0.2), { x: 0, y: 1, z: 3 }, { elevation: 0, minY: 0.8 });
    assert.equal(low.py, 0.8, 'never lower than minY');
    const above = api.frameBoundsPose(box(0, 0, 0, 0.2), { x: 0, y: 9, z: 0 }, {});
    assert.ok(Number.isFinite(above.px) && above.pz > 0, 'no heading: it comes in from +z');
    const out = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 };
    assert.equal(api.frameBoundsPose(box(1, 1, 1, 1), null, {}, out), out, 'writes into the given pose (no allocation)');
});

test('the ease and the flight length are the Director pacing', () => {
    assert.equal(api.cameraFlightEase(0), 0);
    assert.equal(api.cameraFlightEase(1), 1);
    assert.equal(api.cameraFlightEase(0.5), 0.5);
    assert.ok(api.cameraFlightEase(0.25) < 0.25 && api.cameraFlightEase(0.75) > 0.75);
    assert.equal(api.cameraFlightMs(0), 900);
    assert.equal(api.cameraFlightMs(2), 1600);
    assert.equal(api.cameraFlightMs(100), 2400);
});

// ---- the mover -----------------------------------------------------------------

test('the mover flies an eased arc to the goal, then follows a goal that moves on', () => {
    const mover = api.createCameraMover();
    Object.assign(mover.cur, { px: 0, py: 1, pz: 5, tx: 0, ty: 1, tz: 0 });
    Object.assign(mover.goal, { px: 4, py: 2, pz: 1, tx: 4, ty: 0, tz: -2 });
    mover.start(false);
    assert.equal(mover.flight.t, 0);
    const ms = mover.flight.ms;
    let peak = 0;
    for (let elapsed = 0; elapsed < ms; elapsed += 16) {
        mover.advance(16);
        peak = Math.max(peak, mover.flight.lift);
    }
    mover.advance(16);
    assert.equal(mover.flight.t, 1);
    assert.deepEqual({ ...mover.cur }, { ...mover.goal }, 'lands exactly on the goal');
    assert.ok(peak > 0.5 && peak <= 0.6, `the arc lifts, capped (${peak})`);
    assert.equal(mover.flight.lift, 0, 'no lift once landed');
    mover.goal.px = 5;
    for (let i = 0; i < 200; i += 1) { mover.advance(16); }
    near(mover.cur.px, 5, 1e-3, 'the soft follow catches a goal that moved');
    mover.start(true);
    assert.deepEqual({ ...mover.cur }, { ...mover.goal }, 'reduced motion: a cut');
});

test('the mover writes the pose into look-controls and the rig, and tells its writes from the viewer', () => {
    const setup = makeScene();
    const mover = api.createCameraMover();
    const rig = api.cameraRig(setup.scene);
    assert.equal(rig.body, setup.body);
    assert.equal(rig.look, setup.look);
    assert.ok(mover.read(rig, null));
    near(mover.cur.py, 1.6, 1e-9, 'reads the eye, not the rig');
    near(mover.cur.tz, 3, 1e-9, 'and a look point 2 m ahead');
    Object.assign(mover.goal, { px: 3, py: 2.6, pz: 2, tx: 0, ty: 0.6, tz: -1 });
    mover.start(true);
    mover.apply(rig, null);
    // The eye is at the goal: the rig sits the head's offset below it.
    near(setup.body.object3D.position.x, 3, 1e-9, 'rig x');
    near(setup.body.object3D.position.y, 1, 1e-9, 'rig y = eye - head height');
    near(setup.body.object3D.position.z, 2, 1e-9, 'rig z');
    near(setup.look.yawObject.rotation.y, Math.atan2(3, 3), 1e-9, 'yaw towards the target');
    near(setup.look.pitchObject.rotation.x, Math.atan2(-2, Math.hypot(3, 3)), 1e-9, 'pitch down at it');
    assert.equal(setup.head.object3D.rotation.y, setup.look.yawObject.rotation.y, 'the camera itself agrees (no jump on the next tick)');
    assert.equal(mover.movedByViewer(rig), false);
    // Reading the camera back gives the same pose: the viewer continues from here.
    const check = api.createCameraMover();
    check.read(rig, null);
    near(check.cur.px, 3, 1e-9, 'eye x read back');
    near(check.cur.py, 2.6, 1e-9, 'eye y read back');
    setup.look.yawObject.rotation.y += 0.01;
    assert.equal(mover.movedByViewer(rig), true, 'a look drag is the viewer');
    mover.apply(rig, null);
    setup.body.object3D.position.z -= 0.05;
    assert.equal(mover.movedByViewer(rig), true, 'a WASD step is the viewer');
    mover.invalidate();
    assert.equal(mover.movedByViewer(rig), false, 'after a hand-back nothing is compared');
});

// ---- flyCameraTo -----------------------------------------------------------------

test('flyCameraTo flies on a desktop screen and lands framing the target', () => {
    const setup = makeScene();
    const runtime = loadRuntime(setup);
    const target = box(-2, 0.5, -4, 0.3);
    const result = runtime.api.flyCameraTo(target, { label: 'src/a.ts' });
    assert.deepEqual({ ...result }, { flown: true, reason: 'flying' });
    assert.equal(runtime.api.getCameraFlightState().active, true);
    runtime.drain();
    const state = runtime.api.getCameraFlightState();
    assert.equal(state.active, false);
    assert.equal(state.reason, 'landed');
    assert.equal(state.label, 'src/a.ts');
    assert.ok(state.moves > 20, 'it flew over many frames');
    const eye = { x: setup.body.object3D.position.x, y: setup.body.object3D.position.y + 1.6, z: setup.body.object3D.position.z };
    near(eye.x, state.goal.px, 1e-6, 'eye x on the goal');
    near(eye.y, state.goal.py, 1e-6, 'eye y on the goal');
    near(eye.z, state.goal.pz, 1e-6, 'eye z on the goal');
    near(Math.hypot(eye.x + 2, eye.y - 0.5, eye.z + 4), dist(state.goal), 1e-6, 'at the framing distance from the target centre');
    assert.deepEqual({ ...state.target }, { x: -2, y: 0.5, z: -4 });
});

test('any input of the viewer hands the camera back at once', () => {
    const setup = makeScene();
    const runtime = loadRuntime(setup);
    runtime.api.flyCameraTo(box(3, 0, -6, 0.5));
    runtime.drain(16, 5);
    runtime.key('w');
    let state = runtime.api.getCameraFlightState();
    assert.equal(state.active, false);
    assert.equal(state.reason, 'manual');
    assert.equal(state.handBacks, 1);
    const frozen = { ...setup.body.object3D.position };
    runtime.drain();
    assert.deepEqual({ ...setup.body.object3D.position }, frozen, 'nothing moves the camera after the hand-back');

    runtime.api.flyCameraTo(box(3, 0, -6, 0.5));
    runtime.drain(16, 5);
    setup.body.object3D.position.x += 0.2; // the WASD controls moved the rig
    runtime.drain(16, 1);
    state = runtime.api.getCameraFlightState();
    assert.equal(state.reason, 'manual', 'a rig moved by anything else is a hand-back too');
    assert.equal(state.handBacks, 2);

    runtime.api.flyCameraTo(box(3, 0, -6, 0.5));
    setup.scene.fire('wheel');
    assert.equal(runtime.api.getCameraFlightState().reason, 'manual', 'the wheel');
    runtime.api.flyCameraTo(box(3, 0, -6, 0.5));
    setup.scene.fire('pointerdown', { clientX: 10, clientY: 10 });
    assert.equal(runtime.api.getCameraFlightState().active, true, 'a press alone is not a drag');
    setup.scene.fire('enter-vr');
    assert.equal(runtime.api.getCameraFlightState().reason, 'immersive', 'entering VR ends the flight');
});

test('another local view taking the camera ends the flight as followed, not as a hand-back (#352 self-view)', () => {
    const setup = makeScene();
    const runtime = loadRuntime(setup);
    runtime.api.flyCameraTo(box(3, 0, -6, 0.5));
    runtime.drain(16, 5);
    runtime.fireWindow('codexr-self-view-applied');
    const state = runtime.api.getCameraFlightState();
    assert.equal(state.reason, 'followed');
    assert.equal(state.handBacks, 0);
    runtime.api.flyCameraTo(box(3, 0, -6, 0.5));
    runtime.api.cancelCameraFlight('anything');
    assert.equal(runtime.api.getCameraFlightState().reason, 'cancelled');
});

test('never in a headset, a cut under reduced motion, and nothing to fly to declines', () => {
    const vr = makeScene({ immersive: true });
    const inVr = loadRuntime(vr);
    const before = { ...vr.body.object3D.position };
    assert.deepEqual({ ...inVr.api.flyCameraTo(box(0, 0, 0, 1)) }, { flown: false, reason: 'immersive' });
    assert.deepEqual({ ...vr.body.object3D.position }, before, 'the headset pose is untouched');

    const setup = makeScene();
    const runtime = loadRuntime(setup);
    const ended = [];
    const result = runtime.api.flyCameraTo(box(1, 0, -2, 0.2), { reduced: true, onEnd: (reason) => ended.push(reason) });
    assert.deepEqual({ ...result }, { flown: true, reason: 'cut' });
    assert.deepEqual(ended, ['cut']);
    assert.equal(runtime.drain(), 0, 'no animation frames for a cut');
    const goal = runtime.api.getCameraFlightState().goal;
    near(setup.body.object3D.position.x, goal.px, 1e-9, 'already there');

    assert.equal(runtime.api.flyCameraTo(null).reason, 'no-target');
    assert.equal(runtime.api.flyCameraTo({ minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: NaN, maxZ: 1 }).reason, 'no-target');
});
