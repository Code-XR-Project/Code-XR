'use strict';

/**
 * The look of the Agent Flow buildings (docs/agent-flow/buildings.md): stable
 * per file, always inside the footprint, lights that follow the agent.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'sample-dataset.json'));

const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
sandbox.window = sandbox;
installCommonRuntime(sandbox);
vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
const { buildingLook, floorPlanScale, floorLight, floorEdges, twoTone, rooftopPlan, facadeGeometry, FACADE_LIGHT } = sandbox.CodeXRAgentFlowRuntime.__testing;

const towers = sample.files.map((file) => ({ file, look: buildingLook(file) }));

test('a file always gets the same building, wherever the layout puts it', () => {
    for (const { file, look } of towers) {
        assert.deepEqual({ ...buildingLook({ ...file, x: 9, z: 9, index: 0 }) }, { ...look });
        assert.ok(look.seed >= 0 && look.seed < 1);
    }
});

test('a real project gets every style, plan and profile', () => {
    const seen = (key) => new Set(towers.map(({ look }) => look[key]));
    assert.equal(seen('style').size, 5);
    assert.deepEqual([...seen('plan')].sort(), ['cut', 'round', 'square']);
    assert.deepEqual([...seen('profile')].sort(), ['crown', 'podium', 'stepped', 'straight']);
});

test('a small file is a plain house', () => {
    const look = buildingLook({ path: 'src/tiny.ts', w: 0.03, d: 0.04, h: 0.09, floors: [{}, {}] });
    assert.equal(look.plan, 'square');
    assert.equal(look.profile, 'straight');
});

test('a tower keeps its whole footprint at street level and only steps in going up', () => {
    for (const { file, look } of towers) {
        const count = file.floors?.length || 0;
        const scales = Array.from({ length: count }, (_, index) => floorPlanScale(look, index, count));
        if (count) { assert.equal(scales[0], 1); }
        scales.forEach((scale, index) => assert.ok(scale > 0.5 && scale <= (scales[index - 1] ?? 1)));
    }
    assert.equal(floorPlanScale(undefined, 3, 9), 1);
});

test('the geometry the pointer tests is the whole box, facing outwards', () => {
    class Attribute { constructor(array, size) { this.array = array; this.size = size; } }
    const T = {
        Float32BufferAttribute: Attribute,
        BufferGeometry: class {
            constructor() { this.attributes = {}; }
            setAttribute(name, value) { this.attributes[name] = value; }
            setIndex(index) { this.index = index; }
            computeVertexNormals() {}
        },
    };
    for (const strips of [1, 4]) {
        const { attributes, index } = facadeGeometry(T, strips);
        const at = (vertex) => Array.from(attributes.position.array.slice(vertex * 3, vertex * 3 + 3));
        const all = Array.from({ length: attributes.position.array.length / 3 }, (_, vertex) => at(vertex));
        for (const axis of [0, 2]) {
            assert.equal(Math.min(...all.map((point) => point[axis])), -0.5);
            assert.equal(Math.max(...all.map((point) => point[axis])), 0.5);
        }
        assert.deepEqual([...new Set(all.map((point) => point[1]))].sort(), [0, 1]);
        let volume = 0;
        for (let i = 0; i < index.length; i += 3) {
            const [a, b, c] = [at(index[i]), at(index[i + 1]), at(index[i + 2])];
            volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
        }
        assert.ok(Math.abs(volume - 1) < 1e-9, 'a closed unit box with every triangle facing out');
    }
    assert.equal(facadeGeometry(T, 1).index.length, 12 * 3, 'a square floor costs what the plain box did');
    assert.equal(facadeGeometry(T, 4, true).index.length, 4 * 4 * 6, 'the parapet is only walls');
});

test('two functions in a row never share a tone, on the wall nor on the glass', () => {
    assert.deepEqual([0, 1, 2, 3, 4].map(floorEdges), [1, 4, 0, 4, 0], 'street level once, then dark and light in turn');
    const brightness = (hex) => [1, 3, 5].reduce((sum, at) => sum + parseInt(hex.slice(at, at + 2), 16), 0);
    for (const hex of ['#334155', '#2b6777', '#7c4a24']) {
        assert.equal(twoTone(hex, 0), hex);
        assert.ok(brightness(twoTone(hex, 1)) < 0.85 * brightness(hex), `${hex}: the dark floor reads apart`);
    }
});

test('lights: where the agent is, where it has been, and the rest', () => {
    const none = { reads: 0, writes: 0 };
    const known = { floors: [{ reads: 1, writes: 0 }, none] };
    assert.equal(floorLight(known, 0, true, FACADE_LIGHT.now), FACADE_LIGHT.now);
    assert.equal(floorLight(known, 0, false, FACADE_LIGHT.now), FACADE_LIGHT.touched);
    assert.equal(floorLight(known, 1, false, FACADE_LIGHT.now), FACADE_LIGHT.rest, 'a function nobody opened stays dark');
    // Codex names files, not lines: the whole building answers.
    assert.equal(floorLight({ floors: [none, none] }, 1, false, FACADE_LIGHT.touched), FACADE_LIGHT.touched);
    assert.equal(floorLight(null, 0, false, FACADE_LIGHT.rest), FACADE_LIGHT.rest);
});

test('nothing stands on a small roof, and a helipad stands alone', () => {
    assert.equal(rooftopPlan('src/a.ts', 0.03).length, 0);
    const plans = towers.map(({ file }) => rooftopPlan(file.path, 0.2));
    assert.ok(plans.some((plan) => plan.length >= 3));
    for (const plan of plans) {
        assert.ok(plan.length <= 4);
        if (plan.some((item) => item.kind === 'helipad')) { assert.equal(plan.length, 1); }
        assert.equal(new Set(plan.map((item) => item.spot.join())).size, plan.length, 'one thing per spot');
    }
});
