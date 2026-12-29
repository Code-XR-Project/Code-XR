'use strict';

/**
 * The wake of Agent Flow (docs/agent-flow/wake.md, #1547): the plan, without
 * a scene. Which steps are stops, how high each turn floats, and how many
 * turns stay in sight.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
sandbox.window = sandbox;
installCommonRuntime(sandbox);
vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
const api = sandbox.CodeXRAgentFlowRuntime.__testing;
const plain = (value) => JSON.parse(JSON.stringify(value));

/** A session of one turn per list; a step is [kind, file or null, more]. */
function session(turns) {
    const steps = turns.flatMap((own, turn) => own.map(([kind, file, more = {}]) => ({ turn, kind, title: kind, files: file === null ? [] : [file], ...more })));
    return api.buildTimeline(api.normalizeDataset({
        files: ['a.ts', 'b.ts', 'c.ts'].map((name) => ({ path: name, loc: 10 })),
        steps: steps.map((step, seq) => ({ ...step, seq })),
        turns: turns.map((_, index) => ({ index, prompt: `Turn ${index}` })),
        actors: [{ id: 'main', label: 'Main' }, { id: 's', label: 'Sub', kind: 'subagent', parent: 0 }],
    }));
}

const read = (count) => Array.from({ length: count }, (_, i) => ['read', i % 3]);

test('steps of an agent in a row on one place are one stop, and each agent has its own line', () => {
    const timeline = session([[['read', 0], ['read', 1, { actor: 1 }], ['write', 0], ['execute', null], ['read', 2, { actor: 1 }], ['read', 0]]]);
    const stops = api.wakeStops(timeline, timeline.turns[0]);
    assert.deepEqual(plain(stops.map((stop) => [stop.actor, stop.steps, stop.from])), [
        [0, [0, 2], -1], [1, [1], -1], [0, [3], 0], [1, [4], 1], [0, [5], 2],
    ]);
});

test('waiting, sending a sub-agent and calling an MCP server are not stops', () => {
    const timeline = session([[['wait', null], ['delegate', null], ['mcp', null], ['think', null], ['read', 0]]]);
    assert.deepEqual(plain(api.wakeStops(timeline, timeline.turns[0]).map((stop) => stop.steps)), [[4]]);
});

test('a stop tells the most important thing done there so far, not what is still to come', () => {
    const timeline = session([[['read', 0], ['write', 0], ['read', 0], ['write', 0, { status: 'failed' }]]]);
    const [stop] = api.wakeStops(timeline, timeline.turns[0]);
    assert.deepEqual([0, 1, 2, 3].map((at) => api.wakeStopStep(timeline, stop, at).index), [0, 1, 1, 3]);
});

test('the older a turn, the higher and the fainter; the fourth is gone', () => {
    const timeline = session([read(9), read(9), read(9), read(9), read(9)]);
    const layers = plain(api.wakeLayers(timeline, 40, 4));
    assert.deepEqual(layers.map((layer) => layer.order), [2, 3, 4]);
    assert.ok(layers[0].y > layers[1].y && layers[1].y > layers[2].y);
    assert.ok(layers[0].opacity < layers[1].opacity && layers[1].opacity < layers[2].opacity);
    // The turns do not touch: the bottom of one is over the top of the next.
    assert.ok(layers[1].y - api.WAKE.turnHeight > layers[2].y);
    assert.equal(api.wakeLayers(timeline, -1, 0).length, 0, 'nothing before the first step');
});

test('the wake rises as the playhead moves, never past its room, however long the turn', () => {
    for (const count of [2, 9, 300]) {
        const timeline = session([read(count), read(1)]);
        const at = (index) => api.wakeLayers(timeline, index, 0)[0].y;
        assert.equal(at(0), 0, 'the first stop is born at the UFO');
        assert.ok(at(count - 1) > at(count - 2));
        assert.ok(at(count - 1) <= api.WAKE.turnHeight + 1e-9);
    }
});

test('a turn gives way to the next without a jump', () => {
    const timeline = session([read(9), read(9)]);
    let before = null;
    for (let share = 0; share <= 1.0001; share += 0.05) {
        const [layer] = api.wakeLayers(timeline, 9, share);
        if (before) { assert.ok(Math.abs(layer.y - before.y) < 0.05 && Math.abs(layer.opacity - before.opacity) < 0.05); }
        before = layer;
    }
});
