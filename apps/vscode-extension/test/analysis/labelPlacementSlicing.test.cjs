// Time-sliced label placement (#675): the shared placer's overlap check is
// cut into small units and spread over several frames (a ~2 ms budget per
// tick), resuming where it stopped, with the same final placement as a
// check run in one go; labels added or removed mid-pass restart it.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const runtimePath = path.resolve(__dirname, '..', '..', 'templates', 'components', 'common', 'codexrCommonRuntime.js');
const runtime = require(runtimePath);

function seeded(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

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

/** A crowded scene: labels piled round a few homes, walls in front of some, every option the solver has. */
function crowdedScene(seed) {
    const random = seeded(seed);
    const boxes = [];
    for (let i = 0; i < 4; i += 1) {
        const x = (random() - 0.5) * 4;
        const y = 0.5 + random() * 2;
        boxes.push({ min: { x: x - 0.4, y: y - 0.2, z: 1.5 }, max: { x: x + 0.4, y: y + 0.2, z: 1.7 } });
    }
    const blockers = boxes.map(boxBlocker);
    const items = [];
    for (let i = 0; i < 24; i += 1) {
        const cluster = i % 5;
        items.push({
            id: `label-${i}`,
            home: { x: (cluster - 2) * 0.9 + (random() - 0.5) * 0.3, y: 0.6 + (i % 3) * 0.5 + random() * 0.2, z: -random() },
            width: 0.4 + random() * 0.5,
            height: 0.12 + random() * 0.1,
            priority: Math.floor(random() * 4) * 5,
            current: random() < 0.3 ? { dx: 0.6, dy: 0 } : undefined,
            candidates: random() < 0.2 ? 'near' : undefined,
            allowBelow: random() < 0.3,
        });
    }
    return {
        items,
        context: {
            eye: { x: 0.3, y: 1.4, z: 6 }, forward: { x: -0.05, y: -0.05, z: -1 }, view: { x: 0.75, y: 0.45 },
            isBlocked: (eye, point) => blockers.some((blocked) => blocked(eye, point)),
        },
    };
}

test('a solve cut after every unit of work, or at random, ends with exactly the one-go placement', () => {
    for (const seed of [1, 7, 42, 675]) {
        for (const maxRays of [Infinity, 320, 60]) {
            const { items, context } = crowdedScene(seed);
            const oneGo = runtime.solveLabelPlacements(items, { ...context, maxRays });
            assert.ok(oneGo.some((r) => r.dx || r.dy), `seed ${seed}: the scene makes the solver move labels (not vacuous)`);
            const everyUnit = runtime.createLabelSolve(items, { ...context, maxRays });
            let steps = 0;
            while (!everyUnit.step(() => true)) { steps += 1; }
            assert.ok(steps > items.length, `seed ${seed}: more units than labels (${steps})`);
            assert.equal(everyUnit.done, true);
            assert.deepEqual(everyUnit.results, oneGo, `seed ${seed}, rays ${maxRays}: sliced per unit`);
            const random = seeded(seed * 31);
            const atRandom = runtime.createLabelSolve(items, { ...context, maxRays });
            while (!atRandom.step(() => random() < 0.4)) { /* resumes where it stopped */ }
            assert.deepEqual(atRandom.results, oneGo, `seed ${seed}, rays ${maxRays}: sliced at random`);
        }
    }
});

test('an empty solve is done at once', () => {
    const solve = runtime.createLabelSolve([], { eye: { x: 0, y: 0, z: 1 }, forward: { x: 0, y: 0, z: -1 } });
    assert.equal(solve.done, true);
    assert.equal(solve.step(() => true), true);
    assert.deepEqual(solve.results, []);
});

// -- The placer, on a minimal stand-in for the three.js calls it makes --------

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

function placerScene(options) {
    const sceneRoot = node();
    const wall = node({ parent: sceneRoot, material: { opacity: 1, transparent: false } });
    const box = { min: { x: -0.8, y: 0.8, z: 1.9 }, max: { x: 0.8, y: 1.3, z: 2.1 } };
    wall.raycast = function (raycaster, hits) {
        const o = raycaster.ray.origin;
        const d = raycaster.ray.direction;
        const point = { x: o.x + d.x * raycaster.far, y: o.y + d.y * raycaster.far, z: o.z + d.z * raycaster.far };
        if (boxBlocker(box)(o, point)) { hits.push({ object: wall }); }
    };
    class Raycaster {
        constructor() { this.ray = { origin: new Vector3(), direction: new Vector3() }; this.near = 0; this.far = Infinity; }
    }
    const camera = node({
        getWorldPosition: (target) => target.set(0, 1, 4),
        getWorldDirection: (target) => target.set(0, 0, -1),
    });
    const previous = globalThis.THREE;
    globalThis.THREE = { Vector3, Raycaster };
    let placer;
    try {
        placer = runtime.createLabelPlacer({ camera: () => camera, occluders: () => [sceneRoot], easeMs: 0, ...options });
    } finally {
        if (previous) { globalThis.THREE = previous; } else { delete globalThis.THREE; }
    }
    const addLabel = (id, i) => {
        placer.add(id, { object3D: node({ parent: sceneRoot }), width: 0.5, height: 0.15, priority: i });
        placer.setHome(id, { x: (i % 3 - 1) * 0.3, y: 1 + (i % 2) * 0.05, z: 0 });
    };
    return { placer, addLabel };
}

/** A clock that moves 1 ms each time it is read: with a 2 ms budget a tick runs about two units. */
function steppingClock() {
    let t = 0;
    return () => { t += 1; return t; };
}

const placements = (placer) => placer.snapshot().map((s) => [s.id, s.dx, s.dy, s.clear]).sort();

test('the placer spreads one check over several ticks, resumes it, and applies it whole once it ends', () => {
    const reference = placerScene({ budgetMs: Infinity });
    const sliced = placerScene({ budgetMs: 2, now: steppingClock() });
    for (let i = 0; i < 8; i += 1) {
        reference.addLabel(`l${i}`, i);
        sliced.addLabel(`l${i}`, i);
    }
    reference.placer.tick(0, 16);
    assert.equal(reference.placer.stats().lastSlices, 1, 'an unbudgeted check ends in one tick');
    const expected = placements(reference.placer);
    assert.ok(expected.some(([, dx, dy]) => dx || dy), 'the wall and the pile move labels (not vacuous)');

    sliced.placer.tick(0, 16);
    assert.equal(sliced.placer.stats().running, true, 'after one tick the check is still running');
    assert.ok(placements(sliced.placer).every(([, dx, dy]) => !dx && !dy), 'nothing is applied before the check ends');
    let ticks = 1;
    while (sliced.placer.stats().running) {
        sliced.placer.tick(16 * ticks, 16);
        ticks += 1;
        assert.ok(ticks < 500, 'the check ends');
    }
    const stats = sliced.placer.stats();
    assert.equal(stats.passes, 1);
    assert.equal(stats.lastSlices, ticks, 'one slice per tick');
    assert.ok(ticks > 3, `spread over several ticks (${ticks})`);
    assert.deepEqual(placements(sliced.placer), expected, 'the same final placement as a check in one go');
});

test('a label added or removed mid-pass restarts the pass; a home or size change waits for the next one', () => {
    const reference = placerScene({ budgetMs: Infinity });
    const sliced = placerScene({ budgetMs: 2, now: steppingClock() });
    for (let i = 0; i < 6; i += 1) {
        reference.addLabel(`l${i}`, i);
        sliced.addLabel(`l${i}`, i);
    }
    sliced.placer.tick(0, 16);
    assert.equal(sliced.placer.stats().running, true);
    // Mid-pass: one label goes, another comes.
    sliced.placer.remove('l2');
    assert.equal(sliced.placer.stats().running, false, 'the pass in flight is dropped');
    assert.equal(sliced.placer.stats().restarts, 1);
    sliced.placer.tick(16, 16);
    sliced.addLabel('late', 9);
    assert.equal(sliced.placer.stats().restarts, 2);
    let t = 32;
    while (sliced.placer.stats().running || sliced.placer.stats().passes === 0) {
        sliced.placer.tick(t, 16);
        t += 16;
        assert.ok(t < 16 * 500, 'the check ends');
    }
    reference.placer.remove('l2');
    reference.addLabel('late', 9);
    reference.placer.tick(0, 16);
    assert.deepEqual(placements(sliced.placer), placements(reference.placer), 'the restarted pass places the labels as they are now');
    assert.ok(!sliced.placer.snapshot().some((s) => s.id === 'l2'));

    // A home that jumps mid-pass does not drop it: the pass ends, the next starts at once.
    const restarts = sliced.placer.stats().restarts;
    const passes = sliced.placer.stats().passes;
    sliced.placer.refresh();
    sliced.placer.tick(t, 16);
    assert.equal(sliced.placer.stats().running, true);
    sliced.placer.setHome('l0', { x: 2, y: 3, z: 0 });
    sliced.placer.setSize('l1', 0.6, 0.2);
    sliced.placer.refresh();
    assert.equal(sliced.placer.stats().running, true, 'still the same pass');
    while (sliced.placer.stats().passes === passes) { t += 16; sliced.placer.tick(t, 16); }
    assert.equal(sliced.placer.stats().restarts, restarts, 'no restart');
    t += 16;
    sliced.placer.tick(t, 16);
    assert.equal(sliced.placer.stats().running, true, 'the change starts the next pass on the following tick');
});

test('labels that keep coming and going cannot starve the check: after a few restarts it runs to its end', () => {
    const sliced = placerScene({ budgetMs: 2, now: steppingClock() });
    for (let i = 0; i < 6; i += 1) { sliced.addLabel(`l${i}`, i); }
    let t = 0;
    for (let i = 0; i < 400 && !sliced.placer.stats().passes; i += 1) {
        sliced.placer.tick(t, 16);
        t += 16;
        // A flickering label, every tick.
        if (sliced.placer.has('blink')) { sliced.placer.remove('blink'); } else { sliced.addLabel('blink', 7); }
    }
    assert.ok(sliced.placer.stats().passes >= 1, 'a pass finished');
    assert.ok(sliced.placer.stats().restarts >= 3);
});

test('settle() runs a whole check now, whatever the budget', () => {
    const reference = placerScene({ budgetMs: Infinity });
    const sliced = placerScene({ budgetMs: 2, now: steppingClock() });
    for (let i = 0; i < 8; i += 1) {
        reference.addLabel(`l${i}`, i);
        sliced.addLabel(`l${i}`, i);
    }
    reference.placer.tick(0, 16);
    sliced.placer.tick(0, 16);
    assert.equal(sliced.placer.stats().running, true);
    sliced.placer.settle();
    assert.equal(sliced.placer.stats().running, false);
    assert.deepEqual(placements(sliced.placer), placements(reference.placer));
});
