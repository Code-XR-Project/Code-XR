'use strict';

/**
 * Architecture smells core (#624, docs/dependency-graph/ARCHITECTURE_SMELLS.md):
 * Tarjan SCCs, instability, hubs, SDP violations and the deterministic order
 * the scene and the IDE both rely on.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const {
    computeArchitectureSmells,
    stronglyConnectedComponents,
    buildModuleGraph,
    moduleStability,
    shortestLoop,
    hubThreshold,
    compareSmells,
    HUB_MINIMUM_FAN_IN,
} = require(path.join(projectRoot, 'out', 'core', 'dependencies', 'architectureSmells.js'));

function file(id) {
    return { id, kind: 'file', label: `${id}.ts`, relativePath: `src/${id}.ts`, external: false };
}
function dataset(edgeList, extraNodes = []) {
    const ids = new Set(extraNodes);
    edgeList.forEach(([source, target]) => { ids.add(source); ids.add(target); });
    return {
        nodes: [...ids].map(file),
        edges: edgeList.map(([source, target, kind], index) => ({ id: `e${index}`, source, target, kind: kind || 'import' })),
    };
}
function components(edgeList, extra) {
    const graph = buildModuleGraph(dataset(edgeList, extra));
    return stronglyConnectedComponents(graph.ids, graph.out)
        .map((component) => component.join(','))
        .sort();
}

test('SCC: a DAG has only singleton components', () => {
    assert.deepEqual(components([['a', 'b'], ['b', 'c'], ['a', 'c']]), ['a', 'b', 'c']);
});

test('SCC: two disjoint cycles and a bridge between them', () => {
    assert.deepEqual(
        components([['a', 'b'], ['b', 'a'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['e', 'c']]),
        ['a,b', 'c,d,e'],
    );
});

test('SCC: nested cycles collapse into one component', () => {
    // a->b->c->a and b->d->b share b: one tangle of four.
    assert.deepEqual(components([['a', 'b'], ['b', 'c'], ['c', 'a'], ['b', 'd'], ['d', 'b'], ['d', 'x']]), ['a,b,c,d', 'x']);
});

test('SCC: a self-loop is its own component and a low-severity smell', () => {
    const report = computeArchitectureSmells(dataset([['a', 'a'], ['a', 'b']]));
    const cycles = report.smells.filter((smell) => smell.kind === 'cycle');
    assert.equal(cycles.length, 1);
    assert.equal(cycles[0].severity, 'low');
    assert.deepEqual(cycles[0].nodeIds, ['a']);
    assert.equal(report.summary.cycles, 0, 'a self-loop is not counted as a multi-module cycle');
});

test('SCC: a 5000-module chain closing on itself does not overflow the stack', () => {
    const edges = [];
    for (let index = 0; index < 5000; index += 1) { edges.push([`m${index}`, `m${(index + 1) % 5000}`]); }
    const graph = buildModuleGraph(dataset(edges));
    const result = stronglyConnectedComponents(graph.ids, graph.out);
    assert.equal(result.length, 1);
    assert.equal(result[0].length, 5000);
});

test('shortestLoop finds the shortest loop through the anchor, deterministically', () => {
    const graph = buildModuleGraph(dataset([['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a'], ['b', 'a']]));
    assert.deepEqual(shortestLoop('a', new Set(['a', 'b', 'c', 'd']), graph.out), ['a', 'b', 'a']);
});

test('instability is Ce / (Ca + Ce) over distinct project modules', () => {
    const data = dataset([['a', 'b'], ['a', 'b', 'call'], ['a', 'c'], ['c', 'b']]);
    data.nodes.push({ id: 'ext', kind: 'external', label: 'lodash', external: true });
    data.edges.push({ id: 'x', source: 'b', target: 'ext', kind: 'import' });
    data.edges.push({ id: 'y', source: 'b', target: 'c', kind: 'contains' });
    const stability = moduleStability(buildModuleGraph(data));
    assert.deepEqual(stability.a, { ca: 0, ce: 2, instability: 1 });
    assert.deepEqual(stability.b, { ca: 2, ce: 0, instability: 0 }, 'externals and contains do not count');
    assert.deepEqual(stability.c, { ca: 1, ce: 1, instability: 0.5 });
});

test('SDP: a stable module depending on a less stable one is flagged with its gap', () => {
    // core is depended on by 3 (I=0.25 with one dep), util depends on 3 others (unstable).
    const edges = [['x1', 'core'], ['x2', 'core'], ['x3', 'core'], ['core', 'util'], ['util', 'y1'], ['util', 'y2'], ['util', 'y3']];
    const report = computeArchitectureSmells(dataset(edges));
    const sdp = report.smells.filter((smell) => smell.kind === 'sdp-violation');
    assert.equal(sdp.length, 1);
    assert.equal(sdp[0].id, 'sdp:core|util');
    assert.equal(sdp[0].metrics.sourceInstability, 0.25);
    assert.equal(sdp[0].metrics.targetInstability, 0.75);
    assert.equal(sdp[0].metrics.gap, 0.5);
    assert.equal(sdp[0].severity, 'medium');
    assert.match(sdp[0].explanation, /less stable/);
});

test('SDP: edges inside a cycle are left to the cycle smell', () => {
    const report = computeArchitectureSmells(dataset([['a', 'b'], ['b', 'a'], ['c', 'a'], ['d', 'a'], ['b', 'e'], ['b', 'f']]));
    assert.ok(!report.smells.some((smell) => smell.id === 'sdp:a|b' || smell.id === 'sdp:b|a'));
});

test('hubs use a Tukey fence floored at the minimum fan-in', () => {
    assert.equal(hubThreshold([1, 1, 1, 2]), HUB_MINIMUM_FAN_IN);
    assert.equal(hubThreshold([1, 1, 2, 2, 3, 3, 4, 4, 10, 10, 10]), 15);
    const edges = [];
    for (let index = 0; index < 8; index += 1) { edges.push([`user${index}`, 'shared']); }
    const report = computeArchitectureSmells(dataset(edges));
    const hub = report.smells.find((smell) => smell.kind === 'hub');
    assert.equal(hub.id, 'hub:shared');
    assert.equal(hub.metrics.fanIn, 8);
    assert.equal(hub.edges.length, 8);
});

test('cycle smells carry members, every inner edge, a closed loop and a severity by size', () => {
    const report = computeArchitectureSmells(dataset([['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a'], ['c', 'a']]));
    const cycle = report.smells.find((smell) => smell.kind === 'cycle');
    assert.deepEqual(cycle.nodeIds, ['a', 'b', 'c', 'd']);
    assert.equal(cycle.edges.length, 5);
    assert.equal(cycle.severity, 'high');
    assert.equal(cycle.loop[0], cycle.loop[cycle.loop.length - 1]);
    assert.equal(report.summary.cycles, 1);
    assert.equal(report.summary.modulesInCycles, 4);
});

test('the report is identical whatever order the dataset lists nodes and edges in', () => {
    const edges = [['a', 'b'], ['b', 'a'], ['c', 'd'], ['d', 'e'], ['e', 'c'], ['x1', 'core'], ['x2', 'core'], ['x3', 'core'],
        ['core', 'util'], ['util', 'y1'], ['util', 'y2'], ['util', 'y3'], ['a', 'core']];
    const forward = dataset(edges);
    const backward = { nodes: forward.nodes.slice().reverse(), edges: forward.edges.slice().reverse() };
    assert.deepEqual(computeArchitectureSmells(backward), computeArchitectureSmells(forward));
    const report = computeArchitectureSmells(forward);
    const sorted = report.smells.slice().sort(compareSmells);
    assert.deepEqual(report.smells.map((smell) => smell.id), sorted.map((smell) => smell.id));
    assert.deepEqual(report.smells.slice(0, 2).map((smell) => smell.nodeIds.length), [3, 2], 'bigger cycles rank first');
});

test('best-effort call edges never make a cycle on their own', () => {
    const report = computeArchitectureSmells(dataset([['a', 'b'], ['b', 'a', 'call']]));
    assert.equal(report.smells.filter((smell) => smell.kind === 'cycle').length, 0);
    assert.ok(!report.relationKinds.includes('call'));
});
