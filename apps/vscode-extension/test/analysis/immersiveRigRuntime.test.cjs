const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const runtimePath = path.join(
    projectRoot,
    'templates',
    'components',
    'codexr',
    'immersive-rig',
    'codexrImmersiveRigRuntime.js',
);
const runtimeSource = readAssembledRuntime('immersive-rig', 'codexrImmersiveRigRuntime.js');

// Minimal three.js-shaped vector/euler stand-ins: the component only uses
// clone/copy/set and direct x/y/z access.
function vec3(x, y, z) {
    return {
        x, y, z,
        set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; },
        clone() { return vec3(this.x, this.y, this.z); },
        copy(other) { this.x = other.x; this.y = other.y; this.z = other.z; },
    };
}

function createHarness({ arX = 0.07, arZ = -14.7, arRecenter = true, autoFly = true } = {}) {
    const context = {
        AFRAME: {
            components: {},
            registerComponent(name, definition) {
                this.components[name] = definition;
            },
        },
    };
    const docListeners = {};
    context.document = {
        addEventListener(name, handler) { (docListeners[name] = docListeners[name] || []).push(handler); },
        removeEventListener(name, handler) {
            const handlers = docListeners[name] || [];
            const index = handlers.indexOf(handler);
            if (index >= 0) { handlers.splice(index, 1); }
        },
    };
    context.window = context;
    context.globalThis = context;
    vm.runInNewContext(runtimeSource, context, { filename: runtimePath });

    const sceneEl = {
        states: new Set(),
        listeners: {},
        // A-Frame sets this before emitting enter-vr for a REAL WebXR session;
        // it stays undefined for the simulated entries. Tests flip it to
        // exercise both paths.
        xrSession: undefined,
        is(state) { return this.states.has(state); },
        addEventListener(name, handler) {
            (this.listeners[name] = this.listeners[name] || []).push(handler);
        },
        removeEventListener(name, handler) {
            const handlers = this.listeners[name] || [];
            const index = handlers.indexOf(handler);
            if (index >= 0) { handlers.splice(index, 1); }
        },
        emit(name) {
            (this.listeners[name] || []).slice().forEach((handler) => handler({}));
        },
    };

    // Height lives on the rig's own y — this harness never touches it, which
    // is exactly the point: nothing in this component should either.
    const rigEl = {
        sceneEl,
        attrs: { 'movement-controls': { fly: false } },
        object3D: {
            position: vec3(0.07, 1.75, -10.75),
            rotation: vec3(0, 0.35, 0), // desktop yaw from movement-controls
        },
        getAttribute(name) {
            return this.attrs[name];
        },
        setAttribute(name, keyOrValue, value) {
            if (arguments.length === 3) {
                const current = this.attrs[name] || {};
                this.attrs[name] = Object.assign({}, current, { [keyOrValue]: value });
                return;
            }
            this.attrs[name] = keyOrValue;
        },
    };

    const definition = context.AFRAME.components['codexr-immersive-rig'];
    const component = Object.create(definition);
    component.el = rigEl;
    component.data = { arX, arZ, arRecenter, autoFly, verticalKeys: true, verticalSpeed: 2.5, minY: 0.4, maxY: 40 };
    component.init();

    /** Dispatches a key event to the document listeners; returns whether preventDefault ran. */
    const key = (type, keyName, extra = {}) => {
        let prevented = false;
        const event = Object.assign({ key: keyName, target: { tagName: 'CANVAS' }, preventDefault() { prevented = true; } }, extra);
        (docListeners[type] || []).slice().forEach((handler) => handler(event));
        return prevented;
    };

    return { component, sceneEl, rigEl, key, docListeners };
}

test('entering AR recenters the rig at (arX, arZ), facing -Z, height untouched', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');

    assert.deepEqual(
        { x: rigEl.object3D.position.x, y: rigEl.object3D.position.y, z: rigEl.object3D.position.z },
        { x: 0.07, y: 1.75, z: -14.7 },
    );
    assert.equal(rigEl.object3D.rotation.y, 0, 'AR entry resets yaw so the table is in front');
});

test('#1556 the scene opens where an analysis asks, only while nobody has walked and outside a headset', () => {
    const { component, sceneEl, rigEl } = createHarness();
    const at = () => [rigEl.object3D.position.x, rigEl.object3D.position.z];
    assert.equal(component.placeArrival({ z: -13.1 }), true);
    assert.deepEqual(at(), [0.07, -13.1]);
    // A guest who stands aside keeps the nearer place, and the other way round.
    assert.equal(component.placeArrival({ x: 1.67 }), true);
    assert.deepEqual(at(), [1.67, -13.1]);
    sceneEl.states.add('vr-mode');
    assert.equal(component.placeArrival({ z: -10 }), false);
    sceneEl.states.clear();
    rigEl.object3D.position.x = 4;
    assert.equal(component.atArrival(), false);
    assert.equal(component.placeArrival({ z: -10 }), false);
    assert.deepEqual(at(), [4, -13.1]);
});

test('entering VR leaves the rig position exactly where it was', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');

    assert.deepEqual(
        { x: rigEl.object3D.position.x, y: rigEl.object3D.position.y, z: rigEl.object3D.position.z },
        { x: 0.07, y: 1.75, z: -10.75 },
        'VR shows the whole room from where you already stood',
    );
    assert.equal(rigEl.object3D.rotation.y, 0.35, 'VR keeps the desktop yaw');
});

test('exiting restores the exact desktop pose after AR', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');
    // The user flew around while inside.
    rigEl.object3D.position.set(3, 2.4, -14);

    sceneEl.states.delete('ar-mode');
    sceneEl.emit('exit-vr');

    assert.deepEqual(
        { x: rigEl.object3D.position.x, y: rigEl.object3D.position.y, z: rigEl.object3D.position.z },
        { x: 0.07, y: 1.75, z: -10.75 },
    );
    assert.equal(rigEl.object3D.rotation.y, 0.35, 'desktop yaw restored');
});

test('a second enter-vr without exit keeps the ORIGINAL desktop pose saved', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');
    sceneEl.emit('enter-vr'); // headset visibility blip re-fires it

    sceneEl.emit('exit-vr');
    assert.equal(rigEl.object3D.position.z, -10.75, 'restored to the desktop spot, not the AR one');
});

test('arRecenter: false leaves the rig position completely alone in AR', () => {
    const { sceneEl, rigEl } = createHarness({ arRecenter: false });

    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');

    assert.equal(rigEl.object3D.position.z, -10.75, 'no recenter');
    assert.equal(rigEl.object3D.rotation.y, 0.35, 'yaw untouched without recenter');
});

test('exit without a prior enter is a no-op', () => {
    const { sceneEl, rigEl } = createHarness();
    sceneEl.emit('exit-vr');
    assert.equal(rigEl.object3D.position.z, -10.75);
});

test('remove() detaches the scene listeners', () => {
    const { component, sceneEl, rigEl } = createHarness();
    component.remove();

    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');
    assert.equal(rigEl.object3D.position.z, -10.75, 'no reaction after remove');
});

test('init and remove tolerate an entity without a scene; init resets the saved state', () => {
    const { component } = createHarness();
    const orphan = Object.create(Object.getPrototypeOf(component));
    orphan.el = { sceneEl: null, object3D: null };
    orphan.data = { arX: 0, arZ: 0, arRecenter: true, autoFly: true };
    orphan.savedPose = 'stale';
    orphan.savedFly = 'stale';
    orphan.init();
    orphan.remove();
    assert.equal(orphan.savedPose, null);
    assert.equal(orphan.savedFly, null);
    assert.equal(typeof orphan.onExitVR, 'function', 'handlers are still bound');
});

// --- autoFly: the whole point of flying in VR/AR without any custom vector
// math is that movement-controls already knows how, once `fly` is true. ---

test('entering VR turns movement-controls fly on', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');

    assert.equal(rigEl.getAttribute('movement-controls').fly, true);
});

test('entering AR also turns fly on', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');

    assert.equal(rigEl.getAttribute('movement-controls').fly, true);
});

test('exiting restores whatever fly was before entering', () => {
    const { sceneEl, rigEl } = createHarness();
    rigEl.setAttribute('movement-controls', 'fly', false); // desktop baseline

    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');
    assert.equal(rigEl.getAttribute('movement-controls').fly, true);

    sceneEl.states.delete('vr-mode');
    sceneEl.emit('exit-vr');
    assert.equal(rigEl.getAttribute('movement-controls').fly, false, 'back to grounded on desktop');
});

test('autoFly: false never touches movement-controls', () => {
    const { sceneEl, rigEl } = createHarness({ autoFly: false });

    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');

    assert.equal(rigEl.getAttribute('movement-controls').fly, false, 'left exactly as configured');
});

test('a double enter-vr does not clobber the saved fly value with "true"', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');
    sceneEl.emit('enter-vr'); // visibility blip

    sceneEl.emit('exit-vr');
    assert.equal(rigEl.getAttribute('movement-controls').fly, false, 'restored to the real desktop baseline');
});

// --- Real WebXR sessions: the device's local-floor pose already carries the
// user's height, written into the CAMERA on top of the rig. The rig must stop
// supplying its desktop height or the two stack (1.75 + ~1.6 ≈ 3.35 m — the
// floating entry the WebXR emulator exposed). ---

test('a REAL session drops the rig to the floor and restores it on exit', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.xrSession = {};
    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');
    assert.equal(rigEl.object3D.position.y, 0, 'the device pose supplies the height now');

    sceneEl.states.delete('vr-mode');
    sceneEl.xrSession = undefined;
    sceneEl.emit('exit-vr');
    assert.equal(rigEl.object3D.position.y, 1.75, 'desktop height back on exit');
});

test('exiting VR restores the desktop pose after flying — not just the height', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.xrSession = {};
    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');

    // The user walked with the sticks, turned, and flew out of the room —
    // all of it moves the RIG (movement-controls), and desktop mode (fly
    // off, walls solid to the eye) cannot recover from out there.
    rigEl.object3D.position.set(9.4, 3.1, 4.2);
    rigEl.object3D.rotation.set(0, 2.4, 0);

    sceneEl.states.delete('vr-mode');
    sceneEl.xrSession = undefined;
    sceneEl.emit('exit-vr');

    assert.deepEqual(
        { x: rigEl.object3D.position.x, y: rigEl.object3D.position.y, z: rigEl.object3D.position.z },
        { x: 0.07, y: 1.75, z: -10.75 },
        'the desktop spot comes back, however far the user flew',
    );
    assert.equal(rigEl.object3D.rotation.y, 0.35, 'desktop yaw restored too');
});

test('a SIMULATED VR exit also restores the pose (CodeXRDebug parity)', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.states.add('vr-mode'); // no xrSession: simulateVR path
    sceneEl.emit('enter-vr');
    rigEl.object3D.position.set(2, 1.75, -3);

    sceneEl.states.delete('vr-mode');
    sceneEl.emit('exit-vr');
    assert.equal(rigEl.object3D.position.z, -10.75, 'simulated exits restore the same way');
});

test('a SIMULATED entry keeps the desktop height — no pose will replace it', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.states.add('vr-mode'); // no xrSession: CodeXRDebug.simulateVR path
    sceneEl.emit('enter-vr');

    assert.equal(rigEl.object3D.position.y, 1.75, 'nothing writes a pose, so the rig keeps the eye height');
});

test('real AR session: recentered at (arX, arZ) AND standing on the real floor', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.xrSession = {};
    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');

    assert.deepEqual(
        { x: rigEl.object3D.position.x, y: rigEl.object3D.position.y, z: rigEl.object3D.position.z },
        { x: 0.07, y: 0, z: -14.7 },
        'pedestal in front of you, on your own floor',
    );

    sceneEl.states.delete('ar-mode');
    sceneEl.xrSession = undefined;
    sceneEl.emit('exit-vr');
    assert.deepEqual(
        { x: rigEl.object3D.position.x, y: rigEl.object3D.position.y, z: rigEl.object3D.position.z },
        { x: 0.07, y: 1.75, z: -10.75 },
        'full desktop pose restored',
    );
});

test('a double enter-vr in a real session keeps the ORIGINAL height saved', () => {
    const { sceneEl, rigEl } = createHarness();

    sceneEl.xrSession = {};
    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');
    sceneEl.emit('enter-vr'); // visibility blip: y is already 0 here

    sceneEl.emit('exit-vr');
    assert.equal(rigEl.object3D.position.y, 1.75, 'restored to 1.75, not to the adapted 0');
});

// --- The gamepad-controls compatibility patch: aframe-extras gates ALL stick
// input on `gamepad.connected`, and Meta's Immersive Web Emulator leaves that
// flag false on session start (its runtime only syncs it inside a setter
// nothing invokes). Per the WebXR Gamepads Module an input source the session
// lists is connected by definition, so the runtime teaches isConnected to
// trust the tracked-controls system's list. Found live: lasers and triggers
// worked while both sticks were dead in the emulator. ---

function gamepadPatchContext() {
    // A-Frame's real shape: AFRAME.components[name].Component.prototype.
    function GamepadControls() {}
    GamepadControls.prototype.isConnected = function () {
        const gamepad = this.getGamepad();
        return !!(gamepad && gamepad.connected);
    };
    GamepadControls.prototype.getGamepad = function () {
        const controllers = (this.system && this.system.controllers) || [];
        const entry = controllers.find((c) => c && c.handedness === 'left') || controllers[0];
        return entry ? entry.gamepad : null;
    };

    const context = {
        AFRAME: {
            components: { 'gamepad-controls': { Component: GamepadControls } },
            registerComponent(name, definition) {
                this.components[name] = definition;
            },
        },
    };
    context.window = context;
    context.globalThis = context;
    vm.runInNewContext(runtimeSource, context, { filename: runtimePath });
    return { GamepadControls };
}

test('IWER-shaped gamepads (connected:false) still count as connected', () => {
    const { GamepadControls } = gamepadPatchContext();
    const instance = new GamepadControls();
    instance.system = {
        controllers: [
            { handedness: 'left', gamepad: { connected: false, axes: [null, null, 0, 0] } },
            { handedness: 'right', gamepad: { connected: false, axes: [null, null, 0, 0] } },
        ],
    };
    assert.equal(instance.isConnected(), true,
        'an input source the session lists is connected by definition');
});

test('no controllers listed: isConnected stays false', () => {
    const { GamepadControls } = gamepadPatchContext();
    const instance = new GamepadControls();
    instance.system = { controllers: [] };
    assert.equal(instance.isConnected(), false);
});

test('a well-behaved gamepad (connected:true) still passes through the original check', () => {
    const { GamepadControls } = gamepadPatchContext();
    const instance = new GamepadControls();
    instance.system = {
        controllers: [{ handedness: 'left', gamepad: { connected: true } }],
    };
    assert.equal(instance.isConnected(), true);
});

// --- The per-hand stick gate: while a controller drags a virtual screen its
// thumbstick pushes/pulls the screen, so that hand's locomotion function must
// go quiet — aframe-extras polls the gamepads directly (events cannot stop
// it), so the claim is honoured inside a getJoystick patch. The scheme is
// fixed upstream: joystick 1 (MOVEMENT) reads the LEFT gamepad, joystick 2
// (ROTATION) reads the RIGHT one, so a claim silences only its own hand. ---

function stickGateContext() {
    function GamepadControls() {}
    GamepadControls.prototype.isConnected = function () { return true; };
    GamepadControls.prototype.getJoystick = function (index, target) {
        // Stand-in for the real read: full deflection on whatever is asked.
        target.set(1, 1);
        return target;
    };
    const context = {
        AFRAME: {
            components: { 'gamepad-controls': { Component: GamepadControls } },
            registerComponent(name, definition) { this.components[name] = definition; },
        },
    };
    context.window = context;
    context.globalThis = context;
    vm.runInNewContext(runtimeSource, context, { filename: runtimePath });
    const target = {
        x: null, y: null,
        set(x, y) { this.x = x; this.y = y; return this; },
    };
    return { gate: context.CodeXRStickGateRuntime, instance: new GamepadControls(), target };
}

test('the stick gate silences MOVEMENT while the left hand is claimed', () => {
    const { gate, instance, target } = stickGateContext();
    assert.ok(gate, 'rig runtime must expose CodeXRStickGateRuntime');

    gate.claim('left');
    instance.getJoystick(1, target); // MOVEMENT reads the left gamepad
    assert.deepEqual({ x: target.x, y: target.y }, { x: 0, y: 0 }, 'left claimed: no walking');
    instance.getJoystick(2, target); // ROTATION reads the right gamepad
    assert.deepEqual({ x: target.x, y: target.y }, { x: 1, y: 1 }, 'left claimed: turning still works');

    gate.release('left');
    instance.getJoystick(1, target);
    assert.deepEqual({ x: target.x, y: target.y }, { x: 1, y: 1 }, 'released: walking is back');
});

test('the stick gate silences ROTATION while the right hand is claimed', () => {
    const { gate, instance, target } = stickGateContext();
    gate.claim('right');
    instance.getJoystick(2, target);
    assert.deepEqual({ x: target.x, y: target.y }, { x: 0, y: 0 }, 'right claimed: no turning');
    instance.getJoystick(1, target);
    assert.deepEqual({ x: target.x, y: target.y }, { x: 1, y: 1 }, 'right claimed: walking still works');
    gate.release('right');
    instance.getJoystick(2, target);
    assert.deepEqual({ x: target.x, y: target.y }, { x: 1, y: 1 }, 'released: turning is back');
});

test('the stick gate ignores unknown hands and stays a passthrough by default', () => {
    const { gate, instance, target } = stickGateContext();
    gate.claim('head'); // nonsense claims must not wedge anything
    instance.getJoystick(1, target);
    assert.deepEqual({ x: target.x, y: target.y }, { x: 1, y: 1 });
    instance.getJoystick(2, target);
    assert.deepEqual({ x: target.x, y: target.y }, { x: 1, y: 1 });
});

// --- The AR fill light: aframe-environment-component parents its lights
// under #env, #env hides in AR, and three.js does not descend into invisible
// nodes — so in AR only the root ambient survives and standard-material
// content (charts, pedestal, logo) goes flat. codexr-ar-fill-light sits on a
// root-level directional that idles at 0 and only comes on for AR. ---

function fillLightHarness() {
    const context = {
        AFRAME: {
            components: {},
            registerComponent(name, definition) {
                this.components[name] = definition;
            },
        },
    };
    context.window = context;
    context.globalThis = context;
    vm.runInNewContext(runtimeSource, context, { filename: runtimePath });

    const sceneEl = {
        states: new Set(),
        listeners: {},
        is(state) { return this.states.has(state); },
        addEventListener(name, handler) {
            (this.listeners[name] = this.listeners[name] || []).push(handler);
        },
        removeEventListener(name, handler) {
            this.listeners[name] = (this.listeners[name] || []).filter((entry) => entry !== handler);
        },
        emit(name) {
            (this.listeners[name] || []).slice().forEach((handler) => handler({}));
        },
        // A-Frame's fog component in miniature: the attribute owns a
        // THREE.Fog-like object on object3D, remove() nulls it (aframe 1.7.1).
        // aframe-environment-component writes it here, on the SCENE.
        attrs: { fog: { type: 'linear', color: '#eff9b7', near: 1, far: 84 } },
        object3D: { fog: { name: 'linear', far: 84 } },
        getAttribute(name) { return this.attrs[name] || null; },
        setAttribute(name, value) {
            this.attrs[name] = Object.assign({}, value);
            if (name === 'fog') { this.object3D.fog = { name: value.type, far: value.far }; }
        },
        removeAttribute(name) {
            delete this.attrs[name];
            if (name === 'fog') { this.object3D.fog = null; }
        },
    };
    const lightEl = {
        sceneEl,
        attrs: { light: { type: 'directional', intensity: 0 } },
        setAttribute(name, key, value) {
            const current = this.attrs[name] || {};
            this.attrs[name] = Object.assign({}, current, { [key]: value });
        },
    };
    const definition = context.AFRAME.components['codexr-ar-fill-light'];
    assert.ok(definition, 'rig runtime must register codexr-ar-fill-light');
    const component = Object.create(definition);
    component.el = lightEl;
    component.data = { intensity: 0.55 };
    component.init();
    return { sceneEl, lightEl, component, definition };
}

test('AR turns the fill light on; exiting turns it back off', () => {
    const { sceneEl, lightEl } = fillLightHarness();

    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');
    assert.equal(lightEl.attrs.light.intensity, 0.55,
        'AR: the fill directional restores the modelling the hidden #env lights provided');

    sceneEl.states.delete('ar-mode');
    sceneEl.emit('exit-vr');
    assert.equal(lightEl.attrs.light.intensity, 0, 'desktop look untouched after exit');
});

test('VR never touches the fill light — the environment lights are visible there', () => {
    const { sceneEl, lightEl } = fillLightHarness();
    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');
    assert.equal(lightEl.attrs.light.intensity, 0);
});

test('AR lifts the environment fog off the scene; exit puts the same fog back', () => {
    const { sceneEl } = fillLightHarness();
    const before = Object.assign({}, sceneEl.attrs.fog);

    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');
    assert.equal(sceneEl.getAttribute('fog'), null, 'AR: no fog attribute over passthrough');
    assert.equal(sceneEl.object3D.fog, null, 'AR: no THREE fog on the scene');

    sceneEl.states.delete('ar-mode');
    sceneEl.emit('exit-vr');
    assert.deepEqual(sceneEl.getAttribute('fog'), before, 'after AR: the environment fog is back');
    assert.ok(sceneEl.object3D.fog && sceneEl.object3D.fog.far === 84, 'after AR: THREE fog rebuilt');
});

test('AR also clears a fog that lives on object3D alone, and restores that object', () => {
    const { sceneEl } = fillLightHarness();
    delete sceneEl.attrs.fog;
    const raw = { name: 'exponential' };
    sceneEl.object3D.fog = raw;
    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');
    assert.equal(sceneEl.object3D.fog, null);
    sceneEl.states.delete('ar-mode');
    sceneEl.emit('exit-vr');
    assert.equal(sceneEl.object3D.fog, raw);
});

test('VR keeps the fog; an exit without an AR entry touches nothing', () => {
    const { sceneEl } = fillLightHarness();
    const fogObject = sceneEl.object3D.fog;
    sceneEl.states.add('vr-mode');
    sceneEl.emit('enter-vr');
    assert.equal(sceneEl.object3D.fog, fogObject, 'VR: same fog object, untouched');
    sceneEl.emit('exit-vr');
    assert.equal(sceneEl.object3D.fog, fogObject, 'exit after VR: still the same fog object');
});

test('fill light removed mid-AR gives the fog back', () => {
    const { sceneEl, component } = fillLightHarness();
    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');
    assert.equal(sceneEl.object3D.fog, null);
    component.remove();
    assert.ok(sceneEl.object3D.fog, 'remove() restores the suspended fog');
});

test('fill light: remove() detaches the scene listeners', () => {
    const { sceneEl, lightEl, component } = fillLightHarness();
    assert.equal(sceneEl.listeners['enter-vr'].length, 1);
    assert.equal(sceneEl.listeners['exit-vr'].length, 1);
    component.remove();
    assert.deepEqual(sceneEl.listeners['enter-vr'], []);
    assert.deepEqual(sceneEl.listeners['exit-vr'], []);

    sceneEl.states.add('ar-mode');
    sceneEl.emit('enter-vr');
    assert.equal(lightEl.attrs.light.intensity, 0, 'no reaction after remove');
});

test('fill light: init and remove tolerate an entity without a scene', () => {
    const { definition } = fillLightHarness();
    const orphan = Object.create(definition);
    orphan.el = { sceneEl: null, setAttribute() {} };
    orphan.data = { intensity: 0.55 };
    orphan.init();
    orphan.remove();
    assert.equal(typeof orphan.onEnterVR, 'function', 'handlers are still bound');
});

test('the patch is applied exactly once', () => {
    function GamepadControls() {}
    GamepadControls.prototype.isConnected = function () { return false; };
    const context = {
        AFRAME: {
            components: { 'gamepad-controls': { Component: GamepadControls } },
            registerComponent(name, definition) { this.components[name] = definition; },
        },
    };
    context.window = context;
    context.globalThis = context;
    vm.runInNewContext(runtimeSource, context, { filename: runtimePath });
    const patched = GamepadControls.prototype.isConnected;
    // A second component registration (another scene, a re-injected script)
    // must not wrap the wrapper.
    delete context.AFRAME.components['codexr-immersive-rig'];
    vm.runInNewContext(runtimeSource, context, { filename: runtimePath });
    assert.equal(GamepadControls.prototype.isConnected, patched, 'no double wrap');
});

// ---- Job 5: vertical flight on the desktop (#679) ----

test('E / PageUp raise the rig while held, Q / PageDown lower it, at verticalSpeed', () => {
    const { component, rigEl, key } = createHarness();
    key('keydown', 'e');
    component.tick(0, 100);
    assert.ok(Math.abs(rigEl.object3D.position.y - 2.0) < 1e-9, 'up 0.25 m in 100 ms');
    key('keyup', 'e');
    component.tick(0, 100);
    assert.ok(Math.abs(rigEl.object3D.position.y - 2.0) < 1e-9, 'released: no motion');
    assert.equal(key('keydown', 'PageDown'), true, 'PageDown does not scroll the host page');
    component.tick(0, 100);
    assert.ok(Math.abs(rigEl.object3D.position.y - 1.75) < 1e-9, 'down again');
    key('keyup', 'PageDown');
    key('keydown', 'q');
    for (let i = 0; i < 50; i += 1) { component.tick(0, 100); }
    assert.equal(rigEl.object3D.position.y, 0.4, 'never below minY');
});

test('vertical keys are ignored while typing, with a modifier, inside VR, and when disabled', () => {
    const { component, sceneEl, rigEl, key } = createHarness();
    key('keydown', 'e', { target: { tagName: 'INPUT' } });
    key('keydown', 'e', { ctrlKey: true });
    component.tick(0, 100);
    assert.equal(rigEl.object3D.position.y, 1.75, 'typing or a shortcut never lifts the rig');
    key('keydown', 'e');
    sceneEl.states.add('vr-mode');
    component.tick(0, 100);
    assert.equal(rigEl.object3D.position.y, 1.75, 'in VR the sticks fly, not the keys');
    sceneEl.states.delete('vr-mode');
    key('keyup', 'e');
    component.data.verticalKeys = false;
    key('keydown', 'e');
    component.tick(0, 100);
    assert.equal(rigEl.object3D.position.y, 1.75, 'verticalKeys: false');
});

test('both vertical keys held cancel out; remove() unbinds the keys', () => {
    const { component, rigEl, key, docListeners } = createHarness();
    key('keydown', 'e');
    key('keydown', 'q');
    component.tick(0, 100);
    assert.equal(rigEl.object3D.position.y, 1.75);
    component.remove();
    assert.equal((docListeners.keydown || []).length, 0);
    assert.equal((docListeners.keyup || []).length, 0);
});
