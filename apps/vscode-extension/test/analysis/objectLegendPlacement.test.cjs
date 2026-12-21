// Object legends (#1140): the hover/click card of a building, district or
// station is placed by the shared rules of CodeXRCommonRuntime (OBJECT_LEGEND,
// objectLegendHome, placer.labelOnRay) in every analysis, so it sits over its
// own object, never walks away from a viewer coming closer, and holds while
// the pointer rests on it. Agent Flow and the drill-down inspector (classic
// city) are the two adapters checked here.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const runtime = require(path.join(projectRoot, 'templates', 'components', 'common', 'codexrCommonRuntime.js'));
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message || ''} ${actual} ~ ${expected}`);

// A wall (axis-aligned box): a ray is blocked when it enters the box before reaching its point.
function boxBlocker(boxes) {
    return (eye, point) => boxes.some((box) => {
        let enter = 0;
        let leave = 1;
        for (const axis of ['x', 'y', 'z']) {
            const d = point[axis] - eye[axis];
            if (Math.abs(d) < 1e-9) {
                if (eye[axis] < box.min[axis] || eye[axis] > box.max[axis]) { return false; }
                continue;
            }
            let t1 = (box.min[axis] - eye[axis]) / d;
            let t2 = (box.max[axis] - eye[axis]) / d;
            if (t1 > t2) { [t1, t2] = [t2, t1]; }
            enter = Math.max(enter, t1);
            leave = Math.min(leave, t2);
            if (enter > leave) { return false; }
        }
        return enter < 0.999;
    });
}

test('an object legend\'s home is just over the object\'s own top', () => {
    const home = runtime.objectLegendHome({ x: 1, y: 0.4, z: -2 });
    assert.deepEqual(home, { x: 1, y: 0.4 + runtime.OBJECT_LEGEND.gap, z: -2 });
    assert.ok(runtime.OBJECT_LEGEND.gap > 0 && runtime.OBJECT_LEGEND.gap <= 0.1, 'a small gap: the card stands on its object, not over the skyline');
    near(runtime.objectLegendHome({ x: 0, y: 1, z: 0 }, { lift: 0.3 }).y, 1 + runtime.OBJECT_LEGEND.gap + 0.3, 'a centred card is lifted by half its height');
    assert.equal(runtime.objectLegendHome({ x: 0, y: Number.NaN, z: 0 }), null);
    assert.equal(runtime.objectLegendHome(null), null);
    assert.equal(runtime.OBJECT_LEGEND.candidates, 'near', 'covered, a card only steps aside by about its own size');
});

test('a ray finds a card it crosses, at its distance, and misses beside, behind or along it', () => {
    const eye = { x: 0, y: 1, z: 4 };
    // A 0.6 x 0.4 card centred at (0, 1, 0), facing the eye.
    const rect = { center: { x: 0, y: 1, z: 0 }, right: { x: 1, y: 0, z: 0 } };
    near(runtime.labelRayHit(eye, { x: 0, y: 0, z: -1 }, rect, 0.6, 0.4), 4, 'straight at it');
    near(runtime.labelRayHit(eye, { x: 0.25, y: 0.15, z: -4 }, rect, 0.6, 0.4), Math.hypot(0.25, 0.15, 4), 'near a corner, direction not normalised');
    assert.equal(runtime.labelRayHit(eye, { x: 0.5, y: 0, z: -4 }, rect, 0.6, 0.4), null, 'beside it');
    assert.equal(runtime.labelRayHit(eye, { x: 0, y: 0, z: 1 }, rect, 0.6, 0.4), null, 'behind the pointer');
    assert.equal(runtime.labelRayHit(eye, { x: 1, y: 0, z: 0 }, rect, 0.6, 0.4), null, 'along its plane');
});

// The approach (#1140): a short building behind a taller neighbour, the
// viewer walking up to it at eye height. The card's home is over the short
// roof; the neighbour covers it from afar.
const SHORT_TOP = { x: 0, y: 1.2, z: 0 };
const TALL = { min: { x: -0.3, y: 0.9, z: 0.5 }, max: { x: 0.3, y: 1.55, z: 0.9 } };
const CARD = { width: 0.6, height: 0.36, pivot: { x: 0.5, y: 0 } };

function approach(candidates) {
    const home = runtime.objectLegendHome(SHORT_TOP);
    let current = { dx: 0, dy: 0 };
    return [8, 6, 4, 3, 2.2, 1.6].map((distance) => {
        const eye = { x: 0, y: 1.5, z: distance };
        const [result] = runtime.solveLabelPlacements([{ id: 'legend', home, ...CARD, candidates, current }], {
            eye, forward: { x: 0, y: 0, z: -1 }, isBlocked: boxBlocker([TALL]), view: { x: 0.6, y: 0.4 },
        });
        current = { dx: result.dx, dy: result.dy };
        const center = { x: result.x, y: result.y + CARD.height / 2, z: result.z };
        return { distance, result, gap: Math.hypot(center.x - eye.x, center.y - eye.y, center.z - eye.z), fromHome: Math.hypot(result.x - home.x, result.y - home.y, result.z - home.z) };
    });
}

test('walking up to a building brings its card closer: it never steps further than about its size from its roof', () => {
    const walk = approach(runtime.OBJECT_LEGEND.candidates);
    assert.ok(walk.some((step) => step.result.dx || step.result.dy), 'the neighbour covers the card at some point, so the walk tests the rule');
    for (let i = 1; i < walk.length; i += 1) {
        assert.ok(walk[i].gap < walk[i - 1].gap, `closer at ${walk[i].distance} m (${walk[i].gap.toFixed(2)} m) than at ${walk[i - 1].distance} m (${walk[i - 1].gap.toFixed(2)} m)`);
    }
    walk.forEach((step) => {
        assert.ok(step.fromHome <= 1.2 * (CARD.height + 0.02) + 1e-9 && Math.abs(step.result.dx) <= 0.6, `at ${step.distance} m it stays by its roof (${step.fromHome.toFixed(2)} m from home)`);
    });
});

test('behind a wide cover the default ring climbs away from the roof; an object legend stays by it', () => {
    const wide = { min: { x: -0.9, y: 0.9, z: 0.5 }, max: { x: 0.9, y: 1.95, z: 0.9 } };
    const home = runtime.objectLegendHome(SHORT_TOP);
    const solveAt = (candidates) => runtime.solveLabelPlacements([{ id: 'legend', home, ...CARD, candidates }], {
        eye: { x: 0, y: 1.5, z: 6 }, forward: { x: 0, y: 0, z: -1 }, isBlocked: boxBlocker([wide]), view: { x: 0.6, y: 0.4 },
    })[0];
    const legacy = solveAt(null);
    assert.ok(legacy.dy >= 1.9, `the default ring takes it ${legacy.dy} card heights up, away from what it names`);
    const kept = solveAt(runtime.OBJECT_LEGEND.candidates);
    assert.ok(kept.dy <= 1.2 && Math.abs(kept.dx) <= 0.6, `the object legend stays by its roof (${kept.dx}, ${kept.dy})`);
});

// -- The placer: the pointer on a card (labelOnRay), on a stand-in three.js --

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

function placerWith(options) {
    const previous = globalThis.THREE;
    globalThis.THREE = { Vector3, Raycaster: class { constructor() { this.ray = { origin: new Vector3(), direction: new Vector3() }; } } };
    try {
        return runtime.createLabelPlacer({ now: () => 0, ...options });
    } finally {
        if (previous) { globalThis.THREE = previous; } else { delete globalThis.THREE; }
    }
}

test('placer.labelOnRay: the pointer on a shown card names it and its distance; hidden or filtered cards do not count', () => {
    const sceneRoot = node();
    const camera = node({ getWorldPosition: (target) => target.set(0, 1.5, 4), getWorldDirection: (target) => target.set(0, 0, -1) });
    const card = node({ parent: sceneRoot });
    const other = node({ parent: sceneRoot });
    const placer = placerWith({ camera: () => camera, occluders: () => [] });
    placer.add('legend:hover', { object3D: card, ...CARD, candidates: 'near' });
    placer.add('step-label', { object3D: other, width: 1, height: 0.2 });
    placer.setHome('legend:hover', runtime.objectLegendHome(SHORT_TOP));
    placer.setHome('step-label', { x: 3, y: 2, z: 0 });
    const origin = { x: 0, y: 1.5, z: 4 };
    // From the eye to the middle of the card (bottom edge at the home).
    const middle = { x: 0, y: SHORT_TOP.y + runtime.OBJECT_LEGEND.gap + CARD.height / 2, z: 0 };
    const toCard = { x: middle.x - origin.x, y: middle.y - origin.y, z: middle.z - origin.z };
    const hit = placer.labelOnRay(origin, toCard);
    assert.equal(hit.id, 'legend:hover');
    near(hit.distance, Math.hypot(toCard.x, toCard.y, toCard.z), 'its distance along the ray');
    assert.equal(placer.labelOnRay(origin, { x: 0, y: -0.5, z: -4 }), null, 'the ray under the card, on the building, finds no card');
    assert.equal(placer.labelOnRay(origin, toCard, ['legend:pinned']), null, 'only the ids asked for');
    card.visible = false;
    assert.equal(placer.labelOnRay(origin, toCard), null, 'a hidden card holds nothing');
    assert.equal(placer.candidatesOf('legend:hover'), 'near');
    assert.equal(placer.candidatesOf('step-label'), null);
});

// -- The drill-down inspector (classic city): the card over the building's own top --

function loadDrillDown() {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, clearTimeout: () => {},
        CodeXRAnalysisModeRuntime: { getState: () => ({ mode: 'single' }) },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(readAssembledRuntime('drill-down', 'drillDownRuntime.js'), sandbox, { filename: 'drillDownRuntime.js' });
    return { sandbox, t: sandbox.CodeXRDrillDownRuntime.__testing };
}

test('drill-down: a card stands over its building\'s own top, not over the top of the whole chart', () => {
    const { sandbox, t } = loadDrillDown();
    sandbox.THREE = { Vector3 };
    // A building 0.4 m tall whose centre is at (1, 1.2, -18): its top is at 1.4.
    const building = {
        object3D: { updateWorldMatrix() {}, localToWorld: (v) => v.set(v.x + 1, v.y + 1.2, v.z - 18) },
        getAttribute: (name) => (name === 'geometry' ? { height: 0.4, width: 0.2, depth: 0.2 } : null),
    };
    const top = t.topOf(building);
    assert.deepEqual({ ...top }, { x: 1, y: 1.4, z: -18 });
    const height = t.cardLayout(3, true, false).height;
    const home = t.cardHome(top, height);
    near(home.y - height / 2, 1.4 + runtime.OBJECT_LEGEND.gap, 'the card\'s bottom edge just over the roof');
    assert.equal(home.x, 1);
    assert.equal(t.HOVER.hold > 0, true, 'a preview the pointer rests on is checked again, not closed');
    assert.ok(t.cardPlacer(), 'the cards go through the shared placer');
});

test('drill-down: reaching for a card does not swap it for the building behind it', () => {
    const { sandbox, t } = loadDrillDown();
    sandbox.THREE = { Vector3, Raycaster: class { constructor() { this.ray = { origin: new Vector3(), direction: new Vector3() }; } } };
    const placer = t.cardPlacer();
    const scene = node();
    const cardObject = node({ parent: scene });
    placer.add('preview:file:a', { object3D: cardObject, width: 2.2, height: 1, pivot: { x: 0.5, y: 0.5 } });
    placer.setHome('preview:file:a', { x: 0, y: 2, z: -18 });
    t.refs.preview = { key: 'file:a', labelId: 'preview:file:a', element: {} };
    const cursorEl = (direction) => ({ components: { raycaster: { raycaster: { ray: { origin: { x: 0, y: 1.75, z: -10.75 }, direction } } } } });
    const atCard = cursorEl({ x: 0, y: 0.25, z: -7.25 });
    assert.equal(t.pointerOnCard(atCard), true, 'the pointer rests on the card: the buildings behind it do not take it');
    assert.equal(t.pointerOnCard(cursorEl({ x: 0, y: -0.5, z: -7.25 })), false, 'below the card');
    t.refs.preview = null;
});

// -- Behind taller neighbours (#1140 follow-up): drawn over the scene --------
// On its roof, a card had the neighbours between the viewer and it cut
// through its lower half and its button (Adrian's test, 2026-12-21). An
// object legend is drawn over the scene, keeps its spot (no building moves
// it), and takes the pointer before any building.

function material() { return { transparent: false, depthTest: true, depthWrite: true, needsUpdate: false }; }

/** An A-Frame entity's object3D (el.object3D === itself), and a mesh it owns. */
function entityNode(name) {
    const object = { name, children: [], visible: true, parent: null };
    object.el = { object3D: object };
    return object;
}
function ownMesh(owner, name) { return { name, isMesh: true, material: material(), children: [], el: owner.el, parent: owner }; }
function attach(parent, child) { child.parent = parent; parent.children.push(child); return child; }

/** A card as A-Frame builds it: a button's plane mesh lands after its label entity (components init once children load). */
function standInCard() {
    const card = entityNode('card');
    const panel = attach(card, entityNode('panel'));
    attach(panel, ownMesh(panel, 'panel mesh'));
    const button = attach(card, entityNode('button'));
    const label = attach(button, entityNode('button label'));
    attach(label, ownMesh(label, 'label mesh'));
    attach(button, ownMesh(button, 'button mesh'));
    return card;
}

function meshesOf(node, out = []) {
    if (node.isMesh) { out.push(node); }
    node.children.forEach((child) => meshesOf(child, out));
    return out;
}

test('drawOverScene: every mesh of a card paints after the scene, with no depth test, back to front', () => {
    const card = standInCard();
    const next = runtime.drawOverScene(card);
    const byName = Object.fromEntries(meshesOf(card).map((mesh) => [mesh.name, mesh]));
    assert.equal(byName['panel mesh'].renderOrder, runtime.OBJECT_LEGEND.renderOrder, 'from OBJECT_LEGEND.renderOrder, far above the city (0-3)');
    assert.ok(byName['panel mesh'].renderOrder < byName['button mesh'].renderOrder, 'the panel under the button');
    assert.ok(byName['button mesh'].renderOrder < byName['label mesh'].renderOrder, 'the button\'s plane under its own label, though A-Frame added it last');
    assert.equal(next, runtime.OBJECT_LEGEND.renderOrder + 3);
    meshesOf(card).forEach((mesh) => {
        assert.equal(mesh.material.depthTest, false, `${mesh.name}: no building in front cuts it`);
        assert.equal(mesh.material.depthWrite, false, mesh.name);
        assert.equal(mesh.material.transparent, true, `${mesh.name}: in the queue three.js draws after the opaque and see-through city`);
        assert.equal(mesh.material.needsUpdate, true, mesh.name);
        mesh.material.needsUpdate = false;
    });
    runtime.drawOverScene(card, 2000);
    assert.equal(byName['panel mesh'].renderOrder, 2000, 'a base of its own (the hover card over the pinned one)');
    assert.ok(meshesOf(card).every((mesh) => mesh.material.needsUpdate === false), 'applied again every frame, it recompiles nothing');
    // A material component reset (a button enabled again) is undone on the next call.
    byName['button mesh'].material.depthTest = true;
    byName['button mesh'].material.transparent = false;
    runtime.drawOverScene(card, 2000);
    assert.equal(byName['button mesh'].material.depthTest, false);
    assert.equal(byName['button mesh'].material.transparent, true);
    assert.equal(runtime.drawOverScene(null, 5), 5);
});

test('a card drawn over the scene keeps its home behind a taller neighbour; another label still moves it', () => {
    const home = runtime.objectLegendHome(SHORT_TOP);
    const context = { eye: { x: 0, y: 1.5, z: 3 }, forward: { x: 0, y: 0, z: -1 }, isBlocked: boxBlocker([TALL]), view: { x: 0.6, y: 0.4 } };
    const covered = runtime.solveLabelPlacements([{ id: 'legend', home, ...CARD, candidates: 'near' }], context)[0];
    assert.ok(covered.dx || covered.dy, 'depth-tested, the neighbour covers it and it steps aside');
    const anchored = runtime.solveLabelPlacements([{ id: 'legend', home, ...CARD, candidates: 'near', overScene: runtime.OBJECT_LEGEND.overScene }], context)[0];
    assert.deepEqual([anchored.dx, anchored.dy, anchored.clear], [0, 0, true], 'drawn over it, it stays on its roof');
    let rays = 0;
    runtime.solveLabelPlacements([{ id: 'legend', home, ...CARD, candidates: 'near', overScene: true }], { ...context, isBlocked: () => { rays += 1; return true; } });
    assert.equal(rays, 0, 'no ray is cast for it');
    const clash = runtime.solveLabelPlacements([
        { id: 'step', home, ...CARD, priority: 1 },
        { id: 'legend', home, ...CARD, candidates: 'near', overScene: true, priority: 10 },
    ], { ...context, isBlocked: () => false }).find((result) => result.id === 'legend');
    assert.ok(clash.dx || clash.dy, 'two labels on one spot are still parted');
});

test('buttonOnRay: the first shown button a ray crosses, whatever stands in front of it', () => {
    const button = (hit, visible = true) => {
        const mesh = { hit, visible, parent: null, updateWorldMatrix() {} };
        return { getObject3D: (name) => (name === 'mesh' ? mesh : null) };
    };
    const raycaster = { intersectObject: (mesh, recursive) => { assert.equal(recursive, false); return mesh.hit ? [{ distance: 4 }] : []; } };
    const missed = button(false);
    const hidden = button(true, false);
    const pressed = button(true);
    assert.equal(runtime.buttonOnRay(raycaster, [missed, hidden, pressed]), pressed);
    assert.equal(runtime.buttonOnRay(raycaster, [missed, hidden]), null, 'a hidden button takes nothing');
    assert.equal(runtime.buttonOnRay(null, [pressed]), null);
    assert.equal(runtime.buttonOnRay(raycaster, [{ getObject3D: () => null }]), null, 'a button not built yet');
});

test('drill-down: the cards are drawn over the chart, the preview over the pinned ones; a click on a card\'s button is the button\'s', () => {
    const { t } = loadDrillDown();
    const older = { el: { object3D: standInCard() } };
    const newer = { el: { object3D: standInCard() } };
    const preview = { el: { object3D: standInCard() } };
    t.refs.pinned = [older, newer];
    t.refs.preview = preview;
    [older, newer, preview].forEach((record) => t.drawCardOverScene(record.el));
    const lowest = (record) => Math.min(...meshesOf(record.el.object3D).map((mesh) => mesh.renderOrder));
    const highest = (record) => Math.max(...meshesOf(record.el.object3D).map((mesh) => mesh.renderOrder));
    assert.ok(lowest(older) >= runtime.OBJECT_LEGEND.renderOrder);
    assert.ok(highest(older) < lowest(newer) && highest(newer) < lowest(preview), 'older pinned, newer pinned, then the preview on top');
    assert.ok(meshesOf(preview.el.object3D).every((mesh) => mesh.material.depthTest === false));
    const stranger = { object3D: standInCard() };
    t.drawCardOverScene(stranger);
    assert.ok(meshesOf(stranger.object3D).every((mesh) => mesh.renderOrder === undefined), 'not a card of ours: left alone');

    const button = (hit) => ({ getObject3D: () => ({ hit, visible: true, parent: null }) });
    const close = button(false);
    const open = button(true);
    newer.el.querySelectorAll = (selector) => {
        assert.match(selector, /codexr-drill-down-button/);
        assert.match(selector, /babiaxraycasterclass/, 'only the enabled buttons');
        return [close, open];
    };
    const cursorEl = { components: { raycaster: { raycaster: { intersectObject: (mesh) => (mesh.hit ? [{ distance: 9 }] : []) } } } };
    assert.equal(t.cardButtonOnRay(cursorEl), open);
    assert.equal(t.cardButtonOnRay({ components: {} }), null);
    t.refs.pinned = [];
    t.refs.preview = null;
});
