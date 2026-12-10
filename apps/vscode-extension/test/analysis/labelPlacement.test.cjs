// Label placement engine (#611): the shared CodeXRCommonRuntime placer that
// moves a floating text to a nearby readable spot when scene geometry or
// another label covers it from the viewer's eye.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const runtimePath = path.resolve(__dirname, '..', '..', 'templates', 'components', 'common', 'codexrCommonRuntime.js');

const runtime = require(runtimePath);

// The placer reads THREE when it is created.
function placerWith(three, options) {
    const previous = globalThis.THREE;
    globalThis.THREE = three;
    try {
        return runtime.createLabelPlacer(options);
    } finally {
        if (previous) { globalThis.THREE = previous; } else { delete globalThis.THREE; }
    }
}

// A wall (axis-aligned box) between the viewer and part of the sky: a ray is
// blocked when it enters the box before reaching its point.
function boxBlocker(box) {
    return (eye, point) => {
        let near = 0;
        let far = 1;
        for (const axis of ['x', 'y', 'z']) {
            const d = point[axis] - eye[axis];
            if (Math.abs(d) < 1e-9) {
                if (eye[axis] < box.min[axis] || eye[axis] > box.max[axis]) { return false; }
                continue;
            }
            let t1 = (box.min[axis] - eye[axis]) / d;
            let t2 = (box.max[axis] - eye[axis]) / d;
            if (t1 > t2) { [t1, t2] = [t2, t1]; }
            near = Math.max(near, t1);
            far = Math.min(far, t2);
            if (near > far) { return false; }
        }
        return near < 0.999;
    };
}

// The viewer stands 4 m in front of the label, at its height, looking -z.
const EYE = { x: 0, y: 1, z: 4 };
const FORWARD = { x: 0, y: 0, z: -1 };
const label = (id, extra) => ({ id, home: { x: 0, y: 1, z: 0 }, width: 0.6, height: 0.2, ...extra });

test('a label with nothing in front stays at home', () => {
    const [result] = runtime.solveLabelPlacements([label('a')], { eye: EYE, forward: FORWARD, isBlocked: () => false });
    assert.equal(result.dx, 0);
    assert.equal(result.dy, 0);
    assert.equal(result.clear, true);
    assert.deepEqual([result.x, result.y, result.z], [0, 1, 0]);
});

test('a label covered by a building moves to the nearest fully visible spot, never below by default', () => {
    // A thin wall halfway, covering the home spot and a little round it.
    const wall = { min: { x: -0.4, y: 0.85, z: 1.9 }, max: { x: 0.4, y: 1.12, z: 2.1 } };
    const [result] = runtime.solveLabelPlacements([label('a')], { eye: EYE, forward: FORWARD, isBlocked: boxBlocker(wall) });
    assert.equal(result.clear, true, 'a clear spot was found');
    assert.ok(result.dx !== 0 || result.dy !== 0, 'it left its home');
    assert.ok(result.dy >= 0, 'not under its home unless allowed');
    // Every sample of the chosen spot really is in sight.
    const blocked = boxBlocker(wall);
    for (const [u, v] of [[0, 0], [-0.7, -0.7], [0.7, 0.7], [0.7, -0.7], [-0.7, 0.7]]) {
        const point = { x: result.x + u * 0.3, y: result.y + 0.1 * v, z: result.z };
        assert.equal(blocked(EYE, point), false, `sample ${u},${v} visible`);
    }
});

test('allowBelow lets a label drop under its home when that is the free side', () => {
    // Everything above and beside is walled; only below is free.
    const wall = { min: { x: -3, y: 0.95, z: 1.9 }, max: { x: 3, y: 4, z: 2.1 } };
    const [stuck] = runtime.solveLabelPlacements([label('a')], { eye: EYE, forward: FORWARD, isBlocked: boxBlocker(wall) });
    assert.equal(stuck.clear, false, 'without allowBelow nothing is free');
    const [dropped] = runtime.solveLabelPlacements([label('a', { allowBelow: true })], { eye: EYE, forward: FORWARD, isBlocked: boxBlocker(wall) });
    assert.equal(dropped.clear, true);
    assert.ok(dropped.dy < 0, 'it went below');
});

test('two labels never overlap on screen: the higher priority keeps its home', () => {
    const results = runtime.solveLabelPlacements([
        label('tag', { priority: 40 }),
        label('legend', { priority: 10 }),
    ], { eye: EYE, forward: FORWARD, isBlocked: () => false });
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    assert.equal(byId.legend.dx, 0);
    assert.equal(byId.legend.dy, 0);
    assert.ok(byId.tag.dx !== 0 || byId.tag.dy !== 0, 'the lower priority label moved');
    assert.equal(byId.tag.clear, true);
    assert.equal(byId.tag.overlaps, 0);
});

test('labels at different depths still clash when they line up from the eye', () => {
    const results = runtime.solveLabelPlacements([
        label('front', { priority: 1, home: { x: 0, y: 1, z: 2 }, width: 0.3, height: 0.1 }),
        label('back', { priority: 2 }),
    ], { eye: EYE, forward: FORWARD, isBlocked: () => false });
    const back = results.find((r) => r.id === 'back');
    assert.ok(back.dx !== 0 || back.dy !== 0, 'the back label steps out from behind the front one');
});

test('no jitter: a label keeps a clear spot it holds even when a nearer one is also clear', () => {
    const wall = { min: { x: -0.2, y: 0.85, z: 1.9 }, max: { x: 0.2, y: 1.12, z: 2.1 } };
    const [first] = runtime.solveLabelPlacements([label('a')], { eye: EYE, forward: FORWARD, isBlocked: boxBlocker(wall) });
    // Pretend it sits further out, also clear: it stays there.
    const held = { dx: -1.15, dy: 0.6 };
    assert.notDeepEqual({ dx: first.dx, dy: first.dy }, held);
    const [again] = runtime.solveLabelPlacements([label('a', { current: held })], { eye: EYE, forward: FORWARD, isBlocked: boxBlocker(wall) });
    assert.deepEqual({ dx: again.dx, dy: again.dy }, held);
    // Home clear again: back home at once.
    const [home] = runtime.solveLabelPlacements([label('a', { current: held })], { eye: EYE, forward: FORWARD, isBlocked: () => false });
    assert.deepEqual({ dx: home.dx, dy: home.dy }, { dx: 0, dy: 0 });
});

test('the ray budget caps the work of one check', () => {
    let rays = 0;
    runtime.solveLabelPlacements([label('a'), label('b'), label('c')], {
        eye: EYE, forward: FORWARD, maxRays: 30,
        isBlocked: () => { rays += 1; return true; },
    });
    assert.ok(rays <= 30, `${rays} rays`);
});

test('a label behind the viewer is left alone', () => {
    const [result] = runtime.solveLabelPlacements([label('a', { home: { x: 0, y: 1, z: 6 } })], { eye: EYE, forward: FORWARD, isBlocked: () => true });
    assert.deepEqual({ dx: result.dx, dy: result.dy }, { dx: 0, dy: 0 });
});

// -- The three.js adapter, on a minimal stand-in for the few calls it makes --

class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
}

function node(extra) {
    const created = {
        visible: true, parent: null, children: [], userData: {}, position: new Vector3(),
        updateWorldMatrix() {}, getWorldScale(target) { return target.set(1, 1, 1); },
        localToWorld(v) { return v; }, worldToLocal(v) { return v; },
        ...extra,
    };
    if (created.parent) { created.parent.children.push(created); }
    return created;
}

// The placer walks the occluder roots itself and calls each mesh's own
// raycast (#621), so a wall is a mesh whose raycast tests its box.
function fakeThree(walls) {
    class Raycaster {
        constructor() { this.ray = { origin: new Vector3(), direction: new Vector3() }; this.near = 0; this.far = Infinity; }
    }
    walls.forEach((wall) => {
        wall.mesh.raycast = function (raycaster, hits) {
            wall.rays = (wall.rays || 0) + 1;
            const o = raycaster.ray.origin;
            const d = raycaster.ray.direction;
            const point = { x: o.x + d.x * raycaster.far, y: o.y + d.y * raycaster.far, z: o.z + d.z * raycaster.far };
            if (boxBlocker(wall.box)(o, point)) { hits.push({ object: wall.mesh }); }
        };
    });
    return { Vector3, Raycaster };
}

test('createLabelPlacer moves a covered label, eases it, follows its home and returns when clear', () => {
    const sceneRoot = node();
    const wallMesh = node({ parent: sceneRoot, material: { opacity: 1, transparent: false } });
    const walls = [{ box: { min: { x: -0.4, y: 0.85, z: 1.9 }, max: { x: 0.4, y: 1.12, z: 2.1 } }, mesh: wallMesh }];
    const camera = node({
        getWorldPosition: (target) => target.set(EYE.x, EYE.y, EYE.z),
        getWorldDirection: (target) => target.set(FORWARD.x, FORWARD.y, FORWARD.z),
    });
    const labelObject = node({ parent: sceneRoot });
    const placed = [];
    const placer = placerWith(fakeThree(walls), { camera: () => camera, occluders: () => [sceneRoot], easeMs: 100 });
    placer.add('legend', { object3D: labelObject, width: 0.6, height: 0.2, onPlace: (at) => placed.push(at) });
    placer.setHome('legend', { x: 0, y: 1, z: 0 });
    assert.deepEqual(placer.positionOf('legend'), { x: 0, y: 1, z: 0 });
    placer.tick(0, 16);
    const [status] = placer.snapshot();
    assert.equal(status.clear, true);
    assert.ok(status.dx !== 0 || status.dy !== 0, 'the covered label was given another spot');
    // Eased: the first frame does not jump all the way.
    const firstStep = placer.positionOf('legend');
    for (let t = 16; t <= 400; t += 16) { placer.tick(t, 16); }
    const settled = placer.positionOf('legend');
    assert.ok(Math.hypot(settled.x, settled.y - 1) > Math.hypot(firstStep.x, firstStep.y - 1), 'it eased toward its spot');
    assert.ok(placed.length > 2, 'onPlace follows the move (leaders)');
    // A transparent or hidden cover does not count.
    wallMesh.material = { opacity: 0.1, transparent: true };
    for (let t = 416; t <= 900; t += 16) { placer.tick(t, 16); }
    assert.deepEqual(placer.snapshot()[0].dx, 0);
    assert.deepEqual(placer.positionOf('legend'), { x: 0, y: 1, z: 0 }, 'back home once nothing covers it');
    placer.remove('legend');
    assert.equal(placer.has('legend'), false);
});

test('a hidden label is not checked and a label never counts as its own cover', () => {
    const sceneRoot = node();
    const labelObject = node({ parent: sceneRoot, material: { opacity: 1 } });
    // The only "wall" is the label itself.
    const walls = [{ box: { min: { x: -0.3, y: 0.9, z: -0.01 }, max: { x: 0.3, y: 1.1, z: 0.01 } }, mesh: labelObject }];
    const camera = node({
        getWorldPosition: (target) => target.set(EYE.x, EYE.y, EYE.z),
        getWorldDirection: (target) => target.set(FORWARD.x, FORWARD.y, FORWARD.z),
    });
    const placer = placerWith(fakeThree(walls), { camera: () => camera, occluders: () => [sceneRoot] });
    placer.add('tag', { object3D: labelObject, width: 0.6, height: 0.2 });
    placer.setHome('tag', { x: 0, y: 1, z: 0 });
    placer.tick(0, 16);
    assert.equal(placer.snapshot()[0].dx, 0);
    assert.equal(placer.snapshot()[0].clear, true);
    labelObject.visible = false;
    placer.setHome('tag', { x: 5, y: 1, z: 0 });
    placer.tick(200, 16);
    assert.deepEqual(placer.positionOf('tag'), { x: 5, y: 1, z: 0 });
});

test('out of rays a covered label stays where it is instead of trusting an unchecked spot', () => {
    const [result] = runtime.solveLabelPlacements([label('a', { current: { dx: 0.6, dy: 0 } })], {
        eye: EYE, forward: FORWARD, maxRays: 1, isBlocked: () => true,
    });
    assert.deepEqual({ dx: result.dx, dy: result.dy }, { dx: 0.6, dy: 0 });
    assert.equal(result.clear, false);
});

test('the placer never ray-tests what could not cover a label: hidden subtrees, lines, glows', () => {
    const sceneRoot = node();
    const hiddenGroup = node({ parent: sceneRoot, visible: false });
    const hiddenWall = node({ parent: hiddenGroup, material: { opacity: 1, transparent: false } });
    const glow = node({ parent: sceneRoot, material: { opacity: 1, transparent: true, blending: 2 } });
    const line = node({ parent: sceneRoot, isLine: true, material: { opacity: 1 } });
    const wall = node({ parent: sceneRoot, material: { opacity: 1, transparent: false } });
    const box = { min: { x: -0.4, y: 0.85, z: 1.9 }, max: { x: 0.4, y: 1.12, z: 2.1 } };
    const walls = [hiddenWall, glow, line, wall].map((mesh) => ({ box, mesh }));
    const camera = node({
        getWorldPosition: (target) => target.set(EYE.x, EYE.y, EYE.z),
        getWorldDirection: (target) => target.set(FORWARD.x, FORWARD.y, FORWARD.z),
    });
    const labelObject = node({ parent: sceneRoot });
    const placer = placerWith(fakeThree(walls), { camera: () => camera, occluders: () => [sceneRoot] });
    placer.add('legend', { object3D: labelObject, width: 0.6, height: 0.2 });
    placer.setHome('legend', { x: 0, y: 1, z: 0 });
    placer.tick(0, 16);
    assert.ok(walls[3].rays > 0, 'the opaque wall is tested');
    assert.ok(placer.snapshot()[0].dx !== 0 || placer.snapshot()[0].dy !== 0, 'and it still moves the label');
    assert.deepEqual(walls.slice(0, 3).map((w) => w.rays || 0), [0, 0, 0], 'hidden, additive and line objects are skipped');
});
