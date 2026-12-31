'use strict';
// Any headset and any controller: the parts of the pointer policy and of the rig that read the WebXR session.
// The same thing with an emulated session is test/manual/collaboration-e2e/vr.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const vm = require('node:vm');

const COMPONENTS = path.resolve(__dirname, '..', '..', 'templates', 'components', 'codexr');

/** The functions of one part of an assembled runtime, which is the inside of a function. */
function partOf(file, names, scope = {}) {
    const source = fs.readFileSync(path.join(COMPONENTS, file), 'utf8').replace(/\}\);\s*$/, '');
    const context = { root: { addEventListener() {} }, ...scope };
    context.root.setTimeout = setTimeout;
    return vm.runInNewContext(`(function () {${source}\nreturn { ${names.join(', ')} };})()`, context);
}
const input = partOf('pointer-policy/codexrPointerPolicyRuntime/headsetInput.js',
    ['sourceKind', 'assignSides', 'canWalkWith', 'mappingOf', 'unifyControllerEvents', 'keepSelectsApart']);
const stance = partOf('immersive-rig/codexrImmersiveRigRuntime/headsetStance.js',
    ['rigUnder', 'entrySpot', 'beginStance', 'endStance', 'followStance', 'keepHeadThroughTurn', 'standingPoint'], { pointerPolicy: () => null });
const sticks = partOf('immersive-rig/codexrImmersiveRigRuntime/headsetSticks.js', ['readStick'], { registerComponent() {} });

const pad = (axes, pressed = []) => ({ mapping: 'xr-standard', axes, buttons: [0, 1, 2, 3].map((index) => ({ pressed: pressed.includes(index) })) });
const controller = (handedness, profile = 'generic-trigger-squeeze-thumbstick') => ({ handedness, targetRayMode: 'tracked-pointer', profiles: [profile], gamepad: pad([0, 0, 0, 0]) });
const hand = (handedness, extra = {}) => ({ handedness, targetRayMode: 'tracked-pointer', profiles: ['generic-hand-select', 'generic-hand'], hand: {}, gamepad: null, ...extra });
const sides = (sources, options) => {
    const found = input.assignSides(sources, options);
    return ['left', 'right'].map((side) => (found[side] ? sources.indexOf(found[side]) : null));
};

test('each controller has the laser of its side, whoever made it', () => {
    assert.deepEqual(sides([controller('right', 'nobody-knows-this-one'), controller('left')]), [1, 0]);
});

test('a controller that says no hand takes the free side', () => {
    assert.deepEqual(sides([controller('none')]), [null, 0]);
    assert.deepEqual(sides([controller('right'), controller('none')]), [1, 0]);
});

test('hands point when they can press, and give way to a controller of the same side', () => {
    assert.deepEqual(sides([hand('left'), hand('right')]), [0, 1]);
    assert.deepEqual(sides([hand('right'), controller('right')]), [null, 1]);
    const silent = hand('right', { profiles: ['generic-hand'] });
    assert.deepEqual(sides([silent]), [null, null], 'one that only says where it is');
    assert.deepEqual(sides([silent], { pressed: new Set([silent]) }), [null, 0], 'until it presses');
});

test('looking and pinching has no laser, and takes it from the hands', () => {
    const pinch = { handedness: 'right', targetRayMode: 'transient-pointer', profiles: ['generic-hand-select'] };
    assert.equal(input.sourceKind(pinch), 'touch');
    assert.equal(input.sourceKind({ targetRayMode: 'screen' }), 'touch');
    assert.deepEqual(sides([hand('left'), pinch], { pressesWithGaze: true }), [null, null]);
});

test('only a stick or a pad walks', () => {
    assert.equal(input.canWalkWith(controller('left')), true);
    assert.equal(input.canWalkWith(hand('left')), false);
    assert.equal(input.canWalkWith({ gamepad: pad([]) }), false);
});

test('the grip and the stick have one name on every controller, told once', () => {
    const heard = (components) => {
        const told = [];
        const handlers = {};
        const el = { components, emit: (name, detail) => told.push([name, detail?.x, detail?.y]) };
        input.unifyControllerEvents((target, name, run) => { handlers[name] = run; }, el, 'left');
        handlers.buttondown({ detail: { id: 1 } });
        handlers.buttondown({ detail: { id: 0 } });
        handlers.buttonup({ detail: { id: 1 } });
        handlers.axismove({ detail: { axis: [0, 0, 0.5, -1], changed: [false, false, true, true] } });
        handlers.axismove({ detail: { axis: [0.2, 0.3], changed: [true, true] } });
        return told;
    };
    const touch = { 'meta-touch-controls': { controllerPresent: true, mapping: { left: { axes: { thumbstick: [2, 3] }, buttons: ['trigger', 'grip'] } } } };
    assert.deepEqual(heard(touch), [['thumbstickmoved', 0.2, 0.3]], 'A-Frame says the rest');
    const generic = { 'generic-tracked-controller-controls': { controllerPresent: true, mapping: { axes: { touchpad: [0, 1] }, buttons: ['trigger', 'squeeze'] } } };
    assert.deepEqual(heard(generic), [['gripdown', undefined, undefined], ['gripup', undefined, undefined], ['thumbstickmoved', 0.5, -1], ['thumbstickmoved', 0.2, 0.3]]);
});

test('the press of one hand does not reach the cursor of the other', () => {
    let listening = 0;
    const Component = function () {};
    Component.prototype.addWebXREventListeners = function () { listening += 1; };
    input.keepSelectsApart({ components: { cursor: { Component } } });
    const cursor = (rayOrigin, policy) => Component.prototype.addWebXREventListeners.call({ data: { rayOrigin }, el: { sceneEl: { components: policy ? { 'codexr-pointer-policy': {} } : {} } } });
    cursor('entity', true);
    assert.equal(listening, 0);
    cursor('entity', false);
    cursor('mouse', true);
    assert.equal(listening, 2);
});

/** A rig whose session says the head is at `head`: { x, y, z, yaw } in the person's own room. */
function rigWith(head) {
    const listeners = {};
    const space = { addEventListener: (name, run) => { listeners[name] = run; }, removeEventListener: (name) => { delete listeners[name]; } };
    const sceneEl = {
        renderer: { xr: { getReferenceSpace: () => space } },
        frame: { getViewerPose: () => ({ transform: { position: head, orientation: { x: 0, y: Math.sin(head.yaw / 2), z: 0, w: Math.cos(head.yaw / 2) } } }) },
        addEventListener() {}, removeEventListener() {}, components: {},
    };
    const object3D = {
        position: { x: 9, y: 0, z: 9, set(x, y, z) { Object.assign(this, { x, y, z }); } },
        rotation: { x: 0, y: 0.7, z: 0, set(x, y, z) { Object.assign(this, { x, y, z }); } },
    };
    const eyes = () => {
        const cos = Math.cos(object3D.rotation.y); const sin = Math.sin(object3D.rotation.y);
        return [object3D.position.x + head.x * cos + head.z * sin, object3D.position.y + head.y, object3D.position.z + head.z * cos - head.x * sin, object3D.rotation.y + head.yaw].map((value) => Number(value.toFixed(6)) + 0);
    };
    return { component: { el: { sceneEl, object3D }, stance: null }, object3D, eyes, listeners };
}

test('the person starts on the scene\'s spot and facing it, wherever they are in their own room', () => {
    const { component, eyes } = rigWith({ x: 0.8, y: 1.7, z: -0.5, yaw: 2.1 });
    stance.beginStance(component, { x: 0.07, z: -13.1, yaw: 0 }, false);
    stance.followStance(component);
    assert.deepEqual(eyes(), [0.07, 1.7, -13.1, 0]);
});

test('somebody sitting is lifted to see the table, and standing up takes the lift away', () => {
    const head = { x: 0, y: 1.1, z: 0, yaw: 0 };
    const { component, eyes } = rigWith(head);
    stance.beginStance(component, { x: 0, z: 0, yaw: 0 }, false);
    stance.followStance(component);
    assert.equal(eyes()[1], 1.6);
    head.y = 1.4;
    stance.followStance(component);
    assert.equal(eyes()[1], 1.9, 'a nod or a stretch changes nothing');
    head.y = 1.75;
    stance.followStance(component);
    assert.equal(eyes()[1], 1.75);
});

test('in AR the floor is the real one: sitting changes nothing', () => {
    const { component, eyes } = rigWith({ x: 0, y: 1.1, z: 0, yaw: 0 });
    stance.beginStance(component, { x: 0, z: 0, yaw: 0 }, true);
    stance.followStance(component);
    assert.equal(eyes()[1], 1.1);
});

test('the sticks do not take the person under the floor', () => {
    const { component, object3D, eyes } = rigWith({ x: 0, y: 1.7, z: 0, yaw: 0 });
    stance.beginStance(component, { x: 0, z: 0, yaw: 0 }, false);
    stance.followStance(component);
    object3D.position.y = -0.8;
    stance.followStance(component);
    assert.equal(eyes()[1], 1.7);
    object3D.position.y = 2;
    stance.followStance(component);
    assert.equal(eyes()[1], 3.7, 'and flying is still theirs');
});

test('a turn keeps the head where it is, and recentering faces the way they had turned to', () => {
    const head = { x: 1, y: 1.7, z: 0.5, yaw: 0 };
    const { component, object3D, eyes, listeners } = rigWith(head);
    stance.beginStance(component, { x: 2, z: -3, yaw: 0 }, false);
    stance.followStance(component);
    object3D.rotation.y += 0.6;
    stance.keepHeadThroughTurn(component, object3D.rotation.y - 0.6);
    assert.deepEqual(eyes(), [2, 1.7, -3, 0.6]);
    listeners.reset();
    Object.assign(head, { x: 0, z: 0, yaw: 0 });
    stance.followStance(component);
    assert.deepEqual(eyes(), [2, 1.7, -3, 0.6]);
    stance.endStance(component);
    assert.deepEqual(Object.keys(listeners), []);
});

test('who has not walked enters nearer the table; who has, stays where they are', () => {
    const from = { position: { x: 0.07, z: -10.75 }, rotation: { y: 0 } };
    const component = { data: { arX: 0.07, arZ: -14.7, vrZ: -13.1, arRecenter: true }, savedPose: from, arrival: { x: 0.07, z: -10.75 }, el: { sceneEl: { xrSession: {} } } };
    const spot = (inAR) => { const { x, z, yaw } = stance.entrySpot(component, inAR); return [x, z, yaw]; };
    assert.deepEqual(spot(false), [0.07, -13.1, 0]);
    assert.deepEqual(spot(true), [0.07, -14.7, 0]);
    component.savedPose = { position: { x: 4, z: -9 }, rotation: { y: 0.3 } };
    assert.deepEqual(spot(false), [4, -9, 0.3]);
});

const target = () => ({ set(x, y) { this.x = x; this.y = y; return this; } });
const read = (sources, index, claimed = []) => {
    const controls = { system: { controllers: sources }, getGamepad: (side) => (sources.find((one) => one.handedness === side) || sources[0])?.gamepad };
    const out = sticks.readStick(controls, index, target(), { claimed: (side) => claimed.includes(side) });
    return out && [out.x, out.y];
};

test('the left stick walks and the right one turns, on any controller', () => {
    const both = [{ handedness: 'left', gamepad: pad([0, 0, 0.2, -1]) }, { handedness: 'right', gamepad: pad([0, 0, 0.9, 0.3]) }];
    assert.deepEqual(read(both, 1), [0.2, -1]);
    assert.deepEqual(read(both, 2), [0.9, 0]);
    assert.deepEqual(read(both, 1, ['left']), [0, 0], 'the stick that pushes a screen does not walk');
});

test('a controller with only a pad walks with the pad pressed', () => {
    assert.deepEqual(read([{ handedness: 'left', gamepad: pad([0, -1]) }], 1), [0, 0]);
    assert.deepEqual(read([{ handedness: 'left', gamepad: pad([0, -1], [2]) }], 1), [0, -1]);
});

test('one controller alone walks and turns', () => {
    const forward = [{ handedness: 'right', gamepad: pad([0, 0, 0.1, -1]) }];
    assert.deepEqual([read(forward, 1), read(forward, 2)], [[0, -1], [0, 0]]);
    const aside = [{ handedness: 'right', gamepad: pad([0, 0, 1, 0.1]) }];
    assert.deepEqual([read(aside, 1), read(aside, 2)], [[0, 0], [1, 0]]);
});

test('a gamepad of the desk is left to aframe-extras', () => {
    const controls = { system: { controllers: [] }, getGamepad: () => pad([0, 0, 0, 1]) };
    assert.equal(sticks.readStick(controls, 1, target(), { claimed: () => false }), null);
});

test('two controllers go up and down with the right stick, everybody else with two buttons', () => {
    const { stickOf } = partOf('immersive-rig/codexrImmersiveRigRuntime/headsetSticks.js', ['stickOf'], { registerComponent() {} });
    const made = [];
    const createElement = () => ({
        attributes: {}, object3D: { visible: true, position: { set() {} }, rotation: { set() {} } }, appendChild() {},
        setAttribute(name, value) { this.attributes[name] = value; },
        addEventListener(type, press) { made.push({ way: this.attributes['data-codexr-climb'], press }); },
    });
    const { climb } = partOf('immersive-rig/codexrImmersiveRigRuntime/headsetHeight.js', ['climb'], {
        stickOf, root: { addEventListener() {}, document: { createElement } },
    });
    const person = (sources, y = 0, inAR = false) => ({
        data: { maxY: 40 }, stance: { lift: 0, head: { x: 0, y: 1.6, z: 0 }, heading: 0, climb: null, inAR },
        el: { sceneEl: { systems: { 'tracked-controls': { controllers: sources } } }, object3D: { position: { y }, rotation: { y: 0 } }, appendChild() {} },
    });
    const held = (handedness, axes, pressed) => ({ handedness, gamepad: pad(axes, pressed) });
    const height = (sources, y) => { const who = person(sources, y); climb(who, 100); return Math.round(who.el.object3D.position.y * 1000) / 1000; };
    const left = held('left', [0, 0, 0, 0]);
    assert.equal(height([left, held('right', [0, 0, 0, -1])], 1), 1.15, 'forward is up');
    assert.equal(height([left, held('right', [0, 0, 0, 1])], 1), 0.85);
    assert.equal(height([left, held('right', [0, 0, 0, 1])], 0), 0, 'never under the floor');
    assert.equal(height([left, held('right', [0, 0, 0.9, -0.5])], 1), 1, 'turning is not going up');
    assert.equal(height([left, held('right', [0, -1])], 1), 1, 'a pad only touched');
    assert.equal(height([left, held('right', [0, -1], [2])], 1), 1.15, 'and pressed');
    assert.equal(made.length, 0);
    assert.equal(height([held('right', [0, 0, 0, -1])], 1), 1, 'one alone walks with it');
    assert.deepEqual(made.map((one) => one.way), ['up', 'down']);
    made.length = 0;
    const barehanded = person([]);
    climb(barehanded, 100);
    const [up, down] = made;
    up.press(); assert.equal(barehanded.el.object3D.position.y, 0.5);
    down.press(); down.press(); assert.equal(barehanded.el.object3D.position.y, 0);
    made.length = 0;
    climb(person([], 0, true), 100);
    assert.equal(made.length, 0, 'in AR the room is the real one');
});
