'use strict';

/**
 * The dependencies view of Agent Flow (docs/agent-flow/dependencies-view.md,
 * #1548): what the dataset carries, and the pure model the stars stand on.
 * The drawing is covered by `run-agent-flow-harness.cjs --dependencies`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const { fileDependencies } = require(path.join(projectRoot, 'out', 'core', 'agent-flow', 'agentFlowMetrics.js'));

const plain = (value) => JSON.parse(JSON.stringify(value));

const runtime = (() => {
    const sandbox = {
        console, Date, Math, JSON, setTimeout: () => 1, clearTimeout() {},
        document: { readyState: 'complete', addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        fetch: async () => ({ ok: false }),
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
    return sandbox.CodeXRAgentFlowRuntime;
})();
const api = runtime.__testing;

const lot = { w: 0.2, d: 0.1, loc: 100 };
const fileState = (more = {}) => ({ visible: true, deleted: false, ...more, touches: { reads: 0, writes: 0, searches: 0, ...more.touches } });

test('the dataset says who uses whom: files of the city only, once each, in one order', () => {
    const index = new Map([['a.ts', 0], ['b.ts', 1], ['c.ts', 2]]);
    assert.deepEqual(fileDependencies(index, [['c.ts', 'a.ts'], ['b.ts', 'a.ts'], ['c.ts', 'a.ts'], ['a.ts', 'a.ts'], ['b.ts', 'gone.ts']]), [[1, 0], [2, 0]]);
    assert.deepEqual(fileDependencies(index, []), [], 'analysed, and nothing uses anything');
    assert.equal(fileDependencies(index, undefined), undefined, 'not analysed yet');
});

test('a file stands one level over the highest file it uses', () => {
    // 3 uses 2 and 0, 2 uses 1, 1 uses 0; 4 is on its own.
    const graph = api.dependencyGraph(5, [[3, 2], [3, 0], [2, 1], [1, 0], [3, 2], [1, 1]]);
    assert.deepEqual(plain(graph.level), [0, 1, 2, 3, -1]);
    assert.equal(graph.top, 3);
    assert.equal(graph.connected, 4);
    assert.equal(graph.pairs.length, 4, 'repeated and own dependencies are left out');
    assert.deepEqual(plain(graph.usedBy[0]), [1, 3]);
});

test('files that use each other in a circle share a level, and what uses them is over all of them', () => {
    const graph = api.dependencyGraph(5, [[1, 2], [2, 3], [3, 1], [3, 0], [4, 1]]);
    assert.deepEqual(plain(graph.level), [0, 1, 1, 1, 2]);
    assert.deepEqual(plain(graph.circular), [false, true, true, true, false]);
});

test('a chain of fifty thousand files does not overflow the stack', () => {
    const count = 50000;
    const graph = api.dependencyGraph(count, Array.from({ length: count - 1 }, (_, i) => [i, i + 1]));
    assert.equal(graph.level[0], count - 1);
    assert.equal(graph.level[count - 1], 0);
});

test('what a change reaches goes up through the users of its users, circles included', () => {
    const graph = api.dependencyGraph(5, [[1, 0], [2, 1], [1, 2], [3, 2]]);
    assert.deepEqual(plain(api.dependencyReach(graph, 0)).sort(), [1, 2, 3]);
    assert.deepEqual(plain(api.dependencyReach(graph, 3)), []);
});

test('every star is over its own lot, users over what they use; without dependencies it stays on the ground', () => {
    const files = [{ ...lot, x: 0.1, z: 0.2 }, { ...lot, x: 0.5, z: 0.6 }, { ...lot, x: 0.9, z: 0.3 }];
    const places = api.starPlaces(files, api.dependencyGraph(3, [[1, 0]]), [0, 0.02, 0.04]);
    assert.deepEqual([plain(places.x), plain(places.z)], [[0.1, 0.5, 0.9], [0.2, 0.6, 0.3]]);
    assert.equal(places.y[0], api.STAR.low);
    assert.ok(places.y[1] > places.y[0]);
    assert.equal(places.y[2], 0.04);
    assert.ok(places.r[2] < places.r[0]);
});

test('many levels share the room there is', () => {
    const count = 200;
    const files = Array.from({ length: count }, (_, i) => ({ ...lot, x: i, z: 0 }));
    const places = api.starPlaces(files, api.dependencyGraph(count, Array.from({ length: count - 1 }, (_, i) => [i + 1, i])), new Array(count).fill(0));
    assert.ok(Math.abs(Math.max(...places.y) - api.STAR.high) < 1e-9);
});

test('a star grows by area with its lines, inside its limits', () => {
    assert.equal(api.starRadiusAt(0.02, lot, 100), 0.02);
    assert.ok(Math.abs(api.starRadiusAt(0.02, lot, 400) - 0.04) < 1e-9);
    assert.ok(api.starRadiusAt(0.02, lot, 1e7) <= api.STAR.maxRadius * 1.25);
    assert.ok(api.starRadiusAt(0.02, lot, 0) > 0);
});

test('who uses a changed file and was never opened is marked; a search is not opening it', () => {
    // 1, 2, 3 and 4 use 0, which was changed.
    const graph = api.dependencyGraph(6, [[1, 0], [2, 0], [3, 0], [4, 0], [5, 1]]);
    const states = [fileState({ touches: { writes: 1 } }), fileState(), fileState({ touches: { reads: 1 } }), fileState({ touches: { searches: 1 } }), fileState({ deleted: true }), fileState()];
    assert.deepEqual(Object.keys(api.unreadUsers(graph, states)), ['1', '3']);
    states[0].touches.writes = 0;
    assert.deepEqual(Object.keys(api.unreadUsers(graph, states)), [], 'nothing changed, nobody has to know');
});

test('every dependency says what it has to: seen from the file looked at, and of a change', () => {
    const graph = api.dependencyGraph(5, [[1, 0], [2, 0], [2, 1], [3, 2], [4, 3]]);
    const states = [fileState({ touches: { writes: 1 } }), fileState({ touches: { reads: 1 } }), fileState(), fileState(), fileState({ visible: false })];
    assert.deepEqual(plain(api.dependencyRoles(graph, states, {})), ['reached', 'unread', 'plain', 'plain', 'gone']);
    assert.deepEqual(plain(api.dependencyRoles(graph, states, { 0: 'agent' })), ['usedBy', 'unread', 'plain', 'plain', 'gone']);
    assert.deepEqual(plain(api.dependencyRoles(graph, states, { 2: 'person' })), ['reached', 'uses', 'uses', 'usedBy', 'gone']);
});

test('the view is in the panel, and says why when there is nothing to show', () => {
    const view = api.sceneViews.find((entry) => entry.id === 'dependencies');
    assert.equal(view.label, 'Dependencies');
    assert.match(view.available({ dataset: { dependencies: null } }), /not ready/);
    assert.match(view.available({ dataset: { dependencies: [] } }), /No file/);
    assert.equal(view.available({ dataset: { dependencies: [[1, 0]] } }), '');
    assert.deepEqual(plain(view.toggles), ['trail', 'heat', 'blast']);
});
