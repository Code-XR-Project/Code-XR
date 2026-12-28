'use strict';

/**
 * The districts of the Agent Flow city (docs/agent-flow/districts.md, #1545):
 * one terrace per folder, a colour per branch of the tree, a street name and
 * the legend of the ground.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { layoutCity } = require(path.join(projectRoot, 'out', 'core', 'agent-flow', 'agentFlowLayout.js'));
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'sample-dataset.json'));

const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
sandbox.window = sandbox;
installCommonRuntime(sandbox);
vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
const api = sandbox.CodeXRAgentFlowRuntime.__testing;

const edges = (r) => ({ x0: r.x - r.w / 2, x1: r.x + r.w / 2, z0: r.z - r.d / 2, z1: r.z + r.d / 2 });
const overlap = (a, b) => {
    const p = edges(a);
    const q = edges(b);
    return Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > 1e-6 && Math.min(p.z1, q.z1) - Math.max(p.z0, q.z0) > 1e-6;
};
const parentOf = (districts, one) => districts.filter((d) => one.path.startsWith(`${d.path}/`)).sort((a, b) => b.depth - a.depth)[0];

/** `levels` folders deep, `width` folders and files on every level. */
function project(levels, width, at = '') {
    const files = Array.from({ length: width }, (_, i) => ({ path: `${at}f${i}.ts`, weight: 40 + i * 30 }));
    if (levels === 0) { return files; }
    return files.concat(...Array.from({ length: width }, (_, i) => project(levels - 1, width, `${at}d${i}/`)));
}

test('every folder stands one visible step above its parent, whatever the depth', () => {
    for (const [levels, width] of [[1, 6], [3, 2], [4, 3], [9, 1]]) {
        const { districts, files, plateHeight } = layoutCity(project(levels, width).concat({ path: 'root.ts', weight: 50 }));
        assert.ok(plateHeight >= 0.015, `${levels} levels: a step of ${plateHeight} m`);
        assert.ok(plateHeight * Math.max(...districts.map((d) => d.depth)) <= 0.17 + 1e-9, 'the whole hill stays low');
        for (const district of districts) {
            const parent = parentOf(districts, district);
            assert.ok(Math.abs(district.y - (parent ? parent.y + plateHeight : 0)) < 1e-9, district.path);
        }
        for (const [file, rect] of files) {
            const home = parentOf(districts, { path: file });
            assert.ok(Math.abs(rect.y - (home ? home.y + plateHeight : 0)) < 1e-9, `${file} stands on its folder's terrace`);
        }
    }
});

test('siblings leave a street between them and never overlap', () => {
    const { districts, files } = layoutCity(project(3, 3));
    for (const a of districts) {
        for (const b of districts) {
            if (a !== b && !a.path.startsWith(`${b.path}/`) && !b.path.startsWith(`${a.path}/`)) { assert.ok(!overlap(a, b), `${a.path} and ${b.path}`); }
        }
        for (const [file, rect] of files) {
            if (!file.startsWith(`${a.path}/`)) { assert.ok(!overlap(a, rect), `${file} is not in ${a.path}`); }
        }
    }
});

test('the ground of the folders does not take the city from the buildings', () => {
    const inputs = project(4, 4);
    const area = (layout) => [...layout.files.values()].reduce((sum, rect) => sum + rect.w * rect.d, 0);
    // The same files with no folder at all are the most the buildings could get.
    const flat = area(layoutCity(inputs.map((file) => ({ ...file, path: file.path.replaceAll('/', '_') }))));
    assert.ok(area(layoutCity(inputs)) > flat * 0.3, 'hundreds of folders still leave room');
});

const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
const treeOf = (paths) => api.districtTree(paths.map((entry) => ({ path: entry, depth: entry.split('/').length })));

test('a branch of the tree keeps its hue: siblings differ more than parent and child', () => {
    const tree = treeOf(['src', 'src/app', 'src/app/ui', 'src/core', 'test', 'docs', 'docs/api']);
    const hue = Object.fromEntries(tree.map((node) => [node.path, node.hue]));
    assert.ok(hueGap(hue.src, hue.test) > 60 && hueGap(hue.src, hue.docs) > 60 && hueGap(hue.test, hue.docs) > 40);
    assert.ok(hueGap(hue['src/app'], hue['src/core']) > 30);
    assert.ok(hueGap(hue['docs/api'], hue.docs) < 1, 'an only child keeps its parent\'s');
    assert.ok(hueGap(hue['src/app/ui'], hue['src/app']) < 1);
    assert.notEqual(api.districtPalette(200, 1).ground, api.districtPalette(200, 2).ground, 'and a level is lighter than the one below');
});

test('a folder is named after what its parent does not say already', () => {
    const tree = treeOf(['src/core', 'src/core/a/b', 'src/core/a/b/c', 'src/corelib']);
    assert.deepEqual([...tree.map((node) => node.name)], ['src/core', 'a/b', 'c', 'src/corelib']);
    assert.deepEqual([...tree.map((node) => node.parent)], [-1, 0, 1, -1]);
});

/** A view as far as the ground needs it: the sample session, with its counters. */
function sampleView() {
    const dataset = api.normalizeDataset(JSON.parse(JSON.stringify(sample)));
    const timeline = api.buildTimeline(dataset);
    const districtTree = api.districtTree(dataset.districts);
    const outside = dataset.files.map((file) => api.isOutsideFile(file, dataset.districts));
    const ground = api.groundPlates({ plateHeight: dataset.plateHeight, files: dataset.files, outside, districts: dataset.districts }, districtTree);
    const at = (step) => ({
        dataset, files: dataset.files, outside, cityState: api.stateAt(dataset, step, timeline), city: { state: { ground, districtTree } },
    });
    return { dataset, at, last: timeline.count - 1 };
}
const row = (card, label) => card.rows.find((entry) => entry.label === label)?.value;

test('the card of a district counts its subfolders and reads the playhead', () => {
    const { at, last } = sampleView();
    const station = 'district:templates/components';
    const card = api.districtCardModel(at(last), station, true);
    assert.equal(card.title, 'templates/components');
    assert.equal(card.subtitle, 'Pinned  templates/components');
    assert.equal(row(card, 'Level'), '1 of 4');
    assert.equal(row(card, 'Subfolders'), '5');
    const inner = api.districtCardModel(at(last), 'district:templates/components/codexr', false);
    assert.equal(inner.title, 'codexr');
    assert.equal(row(inner, 'Inside'), 'components');
    assert.ok(Number(row(card, 'Files')) > Number(row(inner, 'Files')));
    assert.ok(Number(row(card, 'Writes')) > Number(row(api.districtCardModel(at(0), station, false), 'Writes')), 'the start of the session has fewer writes');
});

test('the strip of files outside the analysis answers too, without being a folder', () => {
    const { at, last } = sampleView();
    const card = api.districtCardModel(at(last), 'district::outside', false);
    assert.equal(card.title, 'Outside the analysis');
    assert.equal(row(card, 'Level'), undefined);
    assert.ok(Number(row(card, 'Files')) >= 1);
});

test('every terrace with room for it carries its name inside its front strip', () => {
    const { dataset, at } = sampleView();
    const view = at(0);
    const names = api.streetNames({ ground: view.city.state.ground, districtTree: view.city.state.districtTree, files: dataset.files });
    const written = names.map((name) => name.value);
    for (const folder of ['test/analysis', 'templates/components', 'codexr', 'history']) { assert.ok(written.includes(folder), folder); }
    for (const name of names) {
        for (const file of dataset.files) {
            const { x0, x1, z0, z1 } = edges(file);
            const under = name.x < x1 && name.x + 0.02 > x0 && name.z - name.height / 2 < z1 && name.z + name.height / 2 > z0;
            assert.ok(!under || Math.abs(file.baseY - name.y) > 0.01, `${name.value} is not under ${file.path}`);
        }
    }
});

test('the ground waits for the pointer to rest; buildings and stations do not', () => {
    const v = {};
    assert.equal(api.restedStation(v, 'district:src', 1000), null);
    assert.equal(api.restedStation(v, 'district:src', 1100), null);
    assert.equal(api.restedStation(v, null, 1150), null, 'leaving it starts again');
    assert.equal(api.restedStation(v, 'district:src', 1200), null);
    assert.equal(api.restedStation(v, 'district:src', 1500), 'district:src');
    assert.equal(api.restedStation(v, 'tower', 1501), 'tower');
});

test('a replay from before the terraces still tells its folders apart', () => {
    const old = JSON.parse(JSON.stringify(sample));
    delete old.plateHeight;
    old.districts.forEach((district) => { district.y = (district.depth - 1) * 0.014; });
    const dataset = api.normalizeDataset(old);
    assert.ok(Math.abs(api.plateHeightOf(dataset.districts) - 0.014) < 1e-9);
    assert.equal(new Set(api.districtTree(dataset.districts).map((node) => Math.round(node.hue))).size >= 8, true);
});
