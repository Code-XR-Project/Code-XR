'use strict';

/**
 * Architecture smells overlay in the dependency-graph runtime (#624): how the
 * host's report is projected onto the table the scene actually draws, and
 * that the harness fixture still matches the core's answer.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(root, 'test', 'helpers', 'runtimeAssembly.cjs'));
const { computeArchitectureSmells } = require(path.join(root, 'out', 'core', 'dependencies', 'architectureSmells.js'));
const fixturePath = path.join(root, 'test', 'manual', 'xr-mode-dependency-smells.json');

function helpers() {
    const context = {};
    vm.runInNewContext(readAssembledRuntime('dependency-graph', 'dependencyGraphRuntime.js'), context);
    return context.CodeXRDependencyGraphRuntime.__testing;
}
const LIMITS = { cycleEdges: 100, sdpEdges: 100, rings: 100 };

test('the harness fixture carries exactly the report the core computes', () => {
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    const { architectureSmells, ...dataset } = fixture;
    assert.deepEqual(JSON.parse(JSON.stringify(computeArchitectureSmells(dataset))), architectureSmells);
});

test('the projector follows the folder-box rules of the directory scope', () => {
    const { smellProjector } = helpers();
    const dataset = { nodes: [
        { id: 'a', kind: 'file', relativePath: 'app.ts' },
        { id: 'b', kind: 'file', relativePath: 'ui/panel.ts' },
        { id: 'c', kind: 'file', relativePath: 'ui/deep/list.ts' },
        { id: 'd', kind: 'file', relativePath: 'core/model.ts' },
    ] };
    const atRoot = smellProjector(dataset, { kind: 'directory', relativePath: '' }, new Set(['a', 'scope:directory:ui', 'scope:directory:core']));
    assert.equal(atRoot.project('a'), 'a');
    assert.equal(atRoot.project('c'), 'scope:directory:ui');
    assert.equal(atRoot.project('d'), 'scope:directory:core');
    const inUi = smellProjector(dataset, { kind: 'directory', relativePath: 'ui' }, new Set(['b', 'scope:directory:ui/deep', 'scope:parent:ui']));
    assert.equal(inUi.project('b'), 'b');
    assert.equal(inUi.project('c'), 'scope:directory:ui/deep');
    assert.equal(inUi.project('a'), 'scope:parent:ui');
    assert.equal(inUi.path('c'), 'ui/deep/list.ts');
});

test('projected smells: folded edges vanish, duplicates merge, rings keep the biggest fan-in, caps hold', () => {
    const { smellProjector, projectSmells } = helpers();
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    const rendered = new Set(['file:app.ts', 'scope:directory:core', 'scope:directory:ui', 'scope:directory:api',
        'scope:directory:util', 'scope:directory:feature']);
    const projector = smellProjector(fixture, { kind: 'directory', relativePath: '' }, rendered);
    const model = JSON.parse(JSON.stringify(projectSmells(fixture.architectureSmells.smells, projector, LIMITS)));
    // ui/panel -> ui/list stays inside the ui box; theme -> client and client -> panel cross boxes.
    assert.deepEqual(model.cycleEdges.map((edge) => `${edge.source}>${edge.target}`).sort(),
        ['scope:directory:api>scope:directory:ui', 'scope:directory:ui>scope:directory:api']);
    assert.deepEqual(model.sdpEdges.map((edge) => `${edge.source}>${edge.target}`), ['scope:directory:core>scope:directory:util']);
    const rings = model.rings.map((ring) => `${ring.kind}:${ring.nodeId}`).sort();
    assert.deepEqual(rings, ['cycle:scope:directory:api', 'cycle:scope:directory:core', 'cycle:scope:directory:ui', 'hub:scope:directory:util']);
    assert.ok(model.byNode['scope:directory:util'].some((smell) => smell.kind === 'hub'));
    const capped = projectSmells(fixture.architectureSmells.smells, projector, { cycleEdges: 1, sdpEdges: 0, rings: 2 });
    assert.equal(capped.cycleEdges.length, 1);
    assert.equal(capped.sdpEdges.length, 0);
    assert.equal(capped.rings.length, 2);
});

test('focus helpers: the common folder and the module a smell reveals', () => {
    const { commonDirectory, smellPrimaryNode } = helpers();
    assert.equal(commonDirectory(['ui/panel.ts', 'ui/deep/list.ts']), 'ui');
    assert.equal(commonDirectory(['ui/panel.ts', 'api/client.ts']), '');
    assert.equal(commonDirectory(['app.ts']), '');
    assert.equal(smellPrimaryNode({ kind: 'cycle', loop: ['x', 'y', 'x'], nodeIds: ['y', 'x'] }), 'x');
    assert.equal(smellPrimaryNode({ kind: 'sdp-violation', edges: [{ source: 's', target: 't' }], nodeIds: ['s', 't'] }), 's');
    assert.equal(smellPrimaryNode({ kind: 'hub', nodeIds: ['h'] }), 'h');
});
