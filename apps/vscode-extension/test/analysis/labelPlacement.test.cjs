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
        // A clock that never moves: each check ends in the tick that starts it,
        // whatever the machine's load (the slicing tests pass their own clock).
        return runtime.createLabelPlacer({ now: () => 0, ...options });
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

// -- Close range (#651): a card beside the camera after a fly-to --

test('a label crossing the viewer\'s near plane is clipped there and still steps aside, not ignored', () => {
    // A wide plate behind the label, and a card whose left end is behind the eye.
    const results = runtime.solveLabelPlacements([
        label('plate', { priority: 0, home: { x: 1.5, y: 1, z: -2 }, width: 3, height: 0.8, right: { x: 1, y: 0, z: 0 } }),
        label('card', { priority: 10, home: { x: 0.6, y: 1, z: 3.6 }, width: 1.75, height: 0.6, right: { x: 0, y: 0, z: -1 } }),
    ], { eye: EYE, forward: FORWARD, isBlocked: () => false });
    const card = results.find((r) => r.id === 'card');
    assert.ok(card.dx !== 0 || card.dy !== 0, 'the half-behind card is placed, not left alone');
    assert.equal(card.clear, true);
    assert.equal(card.overlaps, 0);
});

test('with the viewport known, labels that only meet off screen keep their homes', () => {
    // Two plates far to the right of a narrow view, overlapping each other there.
    const items = () => [
        label('a', { priority: 0, home: { x: 3, y: 1, z: 0 } }),
        label('b', { priority: 10, home: { x: 3.1, y: 1, z: 0 } }),
    ];
    const blind = runtime.solveLabelPlacements(items(), { eye: EYE, forward: FORWARD, isBlocked: () => false });
    assert.ok(blind.find((r) => r.id === 'b').dx !== 0 || blind.find((r) => r.id === 'b').dy !== 0, 'without a viewport the clash counts');
    const seen = runtime.solveLabelPlacements(items(), { eye: EYE, forward: FORWARD, isBlocked: () => false, view: { x: 0.4, y: 0.25 } });
    assert.deepEqual(seen.map((r) => [r.id, r.dx, r.dy]), [['a', 0, 0], ['b', 0, 0]]);
});

test('a fixed plane is measured on its own axis: side by side along it, two plates seen from the side do not clash', () => {
    // Viewed from far off to the side, two plates facing +z sit next to each other.
    const eye = { x: 6, y: 1, z: 3 };
    const forward = { x: -6, y: 0, z: -3 };
    const items = (right) => [
        label('a', { priority: 0, home: { x: 0, y: 1, z: 0 }, width: 1, height: 0.3, right }),
        label('b', { priority: 10, home: { x: 1.4, y: 1, z: 0 }, width: 1, height: 0.3, right }),
    ];
    const facing = runtime.solveLabelPlacements(items(undefined), { eye, forward, isBlocked: () => false });
    assert.ok(facing.find((r) => r.id === 'b').dx !== 0 || facing.find((r) => r.id === 'b').dy !== 0, 'turned to the eye they would overlap');
    const fixed = runtime.solveLabelPlacements(items({ x: 1, y: 0, z: 0 }), { eye, forward, isBlocked: () => false });
    assert.deepEqual(fixed.map((r) => [r.id, r.dx, r.dy, r.clear]), [['a', 0, 0, true], ['b', 0, 0, true]]);
});

test('when no spot of the ring is clear, the ring is walked again at wider steps; custom lists are not', () => {
    // A tall wide wall of a label nearer than the ring reaches.
    const items = (extra) => [
        label('wall', { priority: 0, width: 6, height: 6, candidates: [[0, 0]] }),
        label('card', { priority: 10, home: { x: 0, y: 1, z: -0.01 }, width: 1, height: 0.5, ...extra }),
    ];
    const card = runtime.solveLabelPlacements(items({}), { eye: { x: 0, y: 1, z: 12 }, forward: FORWARD, isBlocked: () => false }).find((r) => r.id === 'card');
    assert.equal(card.clear, true, 'a wider spot clears the wall');
    assert.ok(Math.abs(card.dx) > 1.7 || card.dy > 4.8, `beyond the ring (${card.dx}, ${card.dy})`);
    const near = runtime.solveLabelPlacements(items({ candidates: 'near' }), { eye: { x: 0, y: 1, z: 12 }, forward: FORWARD, isBlocked: () => false }).find((r) => r.id === 'card');
    assert.equal(near.clear, false, 'a label kept near what it names does not jump away');
});

test('with the viewport known, a label never steps out of sight to clear a clash: it stays home, and leaves a held spot gone out of sight', () => {
    // A wide plate over the label's home, seen through a narrow view: every clear spot is off screen.
    const view = { x: 0.24, y: 0.07 };
    const items = (extra) => [
        label('plate', { priority: 0, width: 1.6, height: 0.6, candidates: [[0, 0]] }),
        label('card', { priority: 10, ...extra }),
    ];
    const blind = runtime.solveLabelPlacements(items(), { eye: EYE, forward: FORWARD, isBlocked: () => false }).find((r) => r.id === 'card');
    assert.equal(blind.clear, true, 'without a viewport it moves to a clear spot');
    const seen = runtime.solveLabelPlacements(items(), { eye: EYE, forward: FORWARD, isBlocked: () => false, view }).find((r) => r.id === 'card');
    assert.deepEqual([seen.dx, seen.dy, seen.clear], [0, 0, false], 'in sight there is none: it stays home, and the caller sees it is not clear');
    const back = runtime.solveLabelPlacements(items({ current: { dx: blind.dx, dy: blind.dy } }), { eye: EYE, forward: FORWARD, isBlocked: () => false, view }).find((r) => r.id === 'card');
    assert.deepEqual([back.dx, back.dy], [0, 0], 'a held spot now out of sight is given up for home');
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

// --- The viewport in a headset (N10-5). In a WebXR session three.js copies
// the XR camera's projection into the user camera and rewrites its fov, but
// leaves its aspect at the desktop canvas's, and the eyes' frustum is
// off-centre: the placer reads the view off the projection matrix there. ---

// three.js Matrix4.makePerspective, column-major, from the near-plane edges.
function perspective(left, right, top, bottom, near = 0.1, far = 100) {
    const e = new Array(16).fill(0);
    e[0] = 2 * near / (right - left);
    e[5] = 2 * near / (top - bottom);
    e[8] = (right + left) / (right - left);
    e[9] = (top + bottom) / (top - bottom);
    e[10] = -(far + near) / (far - near);
    e[11] = -1;
    e[14] = -2 * far * near / (far - near);
    return e;
}
const close = (a, b) => Math.abs(a - b) < 1e-9;

test('labelViewFromProjection: a centred projection gives the same view as fov/aspect', () => {
    const fov = 80;
    const aspect = 1.6;
    const tanY = Math.tan(fov * Math.PI / 360);
    const near = 0.1;
    const view = runtime.labelViewFromProjection(perspective(-tanY * aspect * near, tanY * aspect * near, tanY * near, -tanY * near, near));
    assert.ok(close(view.x, tanY * aspect) && close(view.y, tanY), 'half-extents match the desktop formula');
    assert.ok(close(view.minX, -view.x) && close(view.maxX, view.x));
    assert.ok(close(view.minY, -view.y) && close(view.maxY, view.y));
});

test('labelViewFromProjection: an off-centre (headset) projection keeps each edge where it is', () => {
    // Quest-like union frustum: wider outward on the left, more below than above.
    const n = 0.1;
    const view = runtime.labelViewFromProjection(perspective(-1.2 * n, 0.9 * n, 0.8 * n, -1.1 * n, n));
    assert.ok(close(view.minX, -1.2) && close(view.maxX, 0.9), `x edges ${view.minX}..${view.maxX}`);
    assert.ok(close(view.minY, -1.1) && close(view.maxY, 0.8), `y edges ${view.minY}..${view.maxY}`);
});

test('labelViewFromProjection: rejects what is not a perspective matrix', () => {
    assert.equal(runtime.labelViewFromProjection(null), null);
    assert.equal(runtime.labelViewFromProjection([1, 0, 0]), null);
    const ortho = perspective(-1, 1, 1, -1);
    ortho[11] = 0;
    assert.equal(runtime.labelViewFromProjection(ortho), null, 'orthographic');
    const flat = perspective(-1, 1, 1, -1);
    flat[0] = 0;
    assert.equal(runtime.labelViewFromProjection(flat), null, 'degenerate');
});

test('an off-centre view counts a clash on its wide side that a centred view of the same height would call off screen', () => {
    // Two plates ~0.75 tan to the right: outside x 0.4, inside an edge at 1.0.
    const items = () => [
        label('a', { priority: 0, home: { x: 3, y: 1, z: 0 } }),
        label('b', { priority: 10, home: { x: 3.1, y: 1, z: 0 } }),
    ];
    const opts = (view) => ({ eye: EYE, forward: FORWARD, isBlocked: () => false, view });
    const centred = runtime.solveLabelPlacements(items(), opts({ x: 0.4, y: 0.25 }));
    assert.deepEqual(centred.map((r) => [r.id, r.dx, r.dy]), [['a', 0, 0], ['b', 0, 0]], 'centred: off screen, left alone');
    const offCentre = runtime.solveLabelPlacements(items(), opts({ x: 1, y: 0.25, minX: -0.4, maxX: 1, minY: -0.25, maxY: 0.25 }));
    const b = offCentre.find((r) => r.id === 'b');
    assert.ok(b.dx !== 0 || b.dy !== 0, 'off-centre: the plates are in sight, the clash counts');
    // And the mirror: the same edges flipped put them off screen again.
    const mirrored = runtime.solveLabelPlacements(items(), opts({ x: 1, y: 0.25, minX: -1, maxX: 0.4, minY: -0.25, maxY: 0.25 }));
    assert.deepEqual(mirrored.map((r) => [r.id, r.dx, r.dy]), [['a', 0, 0], ['b', 0, 0]], 'the narrow side is honoured, not the half-extent');
});

test('createLabelPlacer reads the headset projection only while the XR session presents', () => {
    // Desktop camera: fov 50 at aspect 0.6 -> about 0.28 x 0.47 tan, so two
    // plates ~0.75 tan to the right are off screen and keep their homes. The
    // headset projection (what three.js copies into the camera) reaches 1.0
    // on the right: there they are in sight and must not overlap.
    const n = 0.1;
    const run = (presenting) => {
        const previous = globalThis.document;
        globalThis.document = { querySelector: (sel) => (sel === 'a-scene' ? { renderer: { xr: { isPresenting: presenting } } } : null) };
        try {
            const sceneRoot = node();
            const camera = node({
                fov: 50, aspect: 0.6, zoom: 1,
                projectionMatrix: { elements: perspective(-1.2 * n, 1.0 * n, 0.8 * n, -1.1 * n, n) },
                getWorldPosition: (target) => target.set(EYE.x, EYE.y, EYE.z),
                getWorldDirection: (target) => target.set(FORWARD.x, FORWARD.y, FORWARD.z),
            });
            const placer = placerWith(fakeThree([]), { camera: () => camera, occluders: () => [sceneRoot] });
            placer.add('a', { object3D: node({ parent: sceneRoot }), width: 0.6, height: 0.2, priority: 0 });
            placer.add('b', { object3D: node({ parent: sceneRoot }), width: 0.6, height: 0.2, priority: 10 });
            placer.setHome('a', { x: 3, y: 1, z: 0 });
            placer.setHome('b', { x: 3.1, y: 1, z: 0 });
            placer.tick(0, 16);
            const b = placer.snapshot().find((s) => s.id === 'b');
            return b.dx !== 0 || b.dy !== 0;
        } finally {
            if (previous) { globalThis.document = previous; } else { delete globalThis.document; }
        }
    };
    assert.equal(run(false), false, 'desktop: fov/aspect view, the plates are off screen');
    assert.equal(run(true), true, 'XR: the projection view sees them, the clash counts');
});
