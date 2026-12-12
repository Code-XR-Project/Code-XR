'use strict';

/**
 * Alternative futures browser runtime (templates/components/codexr/futures/,
 * #1006): the pure parts of the runtime run in a bare vm (no document:
 * nothing mounts), driven with the committed sample datasets
 * (test/manual/futures/buildSampleDataset.cjs). The scene itself is checked
 * by test/runners/run-futures-harness.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'futures', 'sample-dataset.json'));
const running = require(path.join(projectRoot, 'test', 'manual', 'futures', 'sample-dataset-running.json'));
const none = require(path.join(projectRoot, 'test', 'manual', 'futures', 'sample-dataset-none.json'));

const runtimeSource = readAssembledRuntime('futures', 'futuresRuntime.js');
const plain = (value) => JSON.parse(JSON.stringify(value));
const TABLE = { width: 6.514, depth: 4.118 };

function loadRuntime(extra = {}) {
    const sandbox = { console, setTimeout() { return 1; }, clearTimeout() {}, ...extra };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'futuresRuntime.js' });
    return sandbox.CodeXRFuturesRuntime;
}

test('the runtime parses and exposes its API without a document', () => {
    assert.doesNotThrow(() => new vm.Script(runtimeSource));
    const runtime = loadRuntime();
    for (const name of ['autoInit', 'applySharedState', 'applyDataset', 'focusCity', 'focusOverview', 'hoverFile', 'adopt', 'discard', 'getState', 'destroy']) {
        assert.equal(typeof runtime[name], 'function', name);
    }
    assert.equal(runtime.__testing.MODE, 'futures');
});

test('the row of cities fits the table for 1 to 5 cities, without overlaps, every city the same size', () => {
    const { slotLayout } = loadRuntime().__testing;
    for (let count = 1; count <= 5; count += 1) {
        const layout = plain(slotLayout(count));
        assert.equal(layout.slots.length, count);
        const left = layout.slots[0].x - layout.size / 2;
        const right = layout.slots.at(-1).x + layout.size / 2;
        assert.ok(left >= -TABLE.width / 2 && right <= TABLE.width / 2, `${count} cities stay on the table`);
        assert.ok(Math.abs(left + right) < 1e-9, 'the row is centred');
        for (let i = 1; i < count; i += 1) {
            assert.ok(layout.slots[i].x - layout.slots[i - 1].x >= layout.size, 'no two cities overlap');
        }
        assert.ok(layout.slots[0].z + layout.size / 2 <= TABLE.depth / 2, 'inside the table in depth');
        assert.ok(layout.maxHeight > 0.1 && layout.maxHeight <= 0.5);
    }
    assert.ok(slotLayout(5).size < slotLayout(2).size, 'more futures, smaller cities');
});

test('a lot of the shared ground plan lands at the same place in every slot', () => {
    const { slotLayout, placeLot, normalizeDataset } = loadRuntime().__testing;
    const dataset = normalizeDataset(sample);
    const layout = slotLayout(dataset.cities.length);
    const lot = dataset.lots[dataset.paths.indexOf('src/pricing.ts')];
    const placed = layout.slots.map((slot) => plain(placeLot(lot, slot, layout.size)));
    placed.forEach((entry, i) => {
        assert.ok(Math.abs((entry.x - layout.slots[i].x) - (placed[0].x - layout.slots[0].x)) < 1e-9);
        assert.equal(entry.z, placed[0].z);
        assert.equal(entry.w, placed[0].w);
    });
});

test('a dataset is normalised defensively; a foreign one is refused', () => {
    const { normalizeDataset, normalizeEntity } = loadRuntime().__testing;
    assert.equal(normalizeDataset(null), null);
    assert.equal(normalizeDataset({ schemaVersion: 2, paths: [], lots: [], cities: [] }), null);
    assert.equal(normalizeDataset({ ...sample, schemaVersion: 1 }), null, 'schema 1 (no shorthand) is refused');
    assert.equal(normalizeDataset({ schemaVersion: 2, paths: ['a'], lots: [], cities: [{ id: 'base' }] }), null, 'lots must match the paths');
    const dataset = normalizeDataset({ schemaVersion: 2, paths: ['a.ts'], lots: [{ x: 0, z: 0, w: 1, d: 1, depth: 0 }], cities: [{ id: 'base', kind: 'base', buildings: [{ color: 'red', height: 7 }] }, null] });
    assert.equal(dataset.cities.length, 1);
    assert.equal(dataset.cities[0].buildings[0].color, '#3e4a5c', 'a colour that is not a hex falls back');
    assert.equal(dataset.cities[0].buildings[0].height, 1);
    const lot = { x: 0, z: 0, w: 1, d: 1, depth: 0 };
    const expanded = normalizeDataset({ schemaVersion: 2, paths: ['a.ts', 'b.ts'], lots: [lot, lot], shorthandColors: { unchanged: '#111111', pending: 'bad' },
        cities: [{ id: 'A', kind: 'future', buildings: ['unchanged', 'pending'] }, { id: 'base', kind: 'base', buildings: [{ color: '#7b8ba3', height: 0.5, before: { loc: 9, complexity: 2 } }, null] }] });
    assert.deepEqual(plain(expanded.cities[0].buildings[0]), { state: 'unchanged', tone: 'unchanged', color: '#111111', height: 0.5, ghost: false, before: { loc: 9, complexity: 2 }, after: { loc: 9, complexity: 2 }, additions: 0, deletions: 0, oldPath: null }, 'the shorthand stands for the base building, whatever the order of the cities');
    assert.equal(expanded.cities[0].buildings[1], null, 'a shorthand with no base building draws nothing');
    const capped = normalizeDataset({ ...sample, cities: [...sample.cities, ...sample.cities] });
    assert.equal(capped.cities.length, 5, 'the base and at most four futures');
    assert.deepEqual(plain(normalizeEntity({ status: 'weird', datasetUrl: '' })), { status: 'idle', revision: 0, datasetUrl: null, sessionId: null, message: '' });
    assert.equal(normalizeEntity({ status: 'none', datasetUrl: '/futures/futures-1.json' }).status, 'none');
});

test('plaques carry the numbers, the tests mark and the Suggested badge', () => {
    const { plaqueModel, normalizeDataset } = loadRuntime().__testing;
    const dataset = normalizeDataset(sample);
    const models = dataset.cities.map((city) => plain(plaqueModel(city, dataset)));
    assert.equal(models[0].title, 'Base');
    assert.equal(models[0].badge, '');
    const suggested = dataset.cities.findIndex((city) => city.suggested);
    assert.equal(models[suggested].badge, 'SUGGESTED');
    assert.equal(models.filter((model) => model.badge).length, 1);
    assert.equal(models[1].title, 'A · Minimal change');
    assert.equal(models[1].tests, 'pass');
    assert.ok(models[1].lines.length <= 5);
    const adopted = normalizeDataset({ ...sample, session: { ...sample.session, adoptedFutureId: 'B', status: 'adopted' } });
    assert.equal(plaqueModel(adopted.cities[2], adopted).badge, 'ADOPTED');
    const live = normalizeDataset(running);
    assert.equal(plaqueModel(live.cities[3], live).status, 'agent working');
});

test('the hover card names the city and the before -> after metrics of the file there', () => {
    const { tooltipModel, normalizeDataset } = loadRuntime().__testing;
    const dataset = normalizeDataset(sample);
    const file = dataset.paths.indexOf('src/pricing.ts');
    const card = plain(tooltipModel(dataset, 1, file));
    assert.equal(card.title, 'pricing.ts');
    assert.equal(card.subtitle, 'src/pricing.ts');
    assert.deepEqual(card.rows.slice(0, 4), [
        { label: 'City', value: 'A · Minimal change' },
        { label: 'Change', value: 'Edited' },
        { label: 'Complexity', value: '18 -> 19  (+1)' },
        { label: 'LOC', value: '140 -> 147  (+7)' },
    ]);
    assert.deepEqual(card.rows[4], { label: 'Lines', value: '+9 / -2' });
    const added = plain(tooltipModel(dataset, 2, dataset.paths.indexOf('src/discounts.ts')));
    assert.equal(added.rows[1].value, 'New file');
    assert.equal(added.rows[2].value, 'new: 5');
    assert.equal(tooltipModel(dataset, 0, dataset.paths.indexOf('src/discounts.ts')), null, 'no building in the base');
});

test('the panel: one row per city, Adopt only when every future is ready, criteria and the suggestion', () => {
    const { panelModel, normalizeDataset } = loadRuntime().__testing;
    const model = plain(panelModel(normalizeDataset(sample), null));
    assert.deepEqual(model.rows.map((row) => row.id), ['base', 'A', 'B', 'C']);
    assert.equal(model.rows[0].adoptLabel, '', 'the base cannot be adopted');
    assert.deepEqual(model.rows.slice(1).map((row) => [row.adoptLabel, row.adoptable]), [['Adopt A', true], ['Adopt B', true], ['Adopt C', true]]);
    assert.match(model.rows[1].numbers, /^Complexity \+1  LOC \+7  1 file  \+9\/-2  tests pass$/);
    assert.equal(model.criteria.length, 5);
    assert.match(model.criteria[0], /^Least complexity added: /);
    assert.match(model.suggestion, /^Balanced choice: /);
    assert.match(model.session, /^Session 1 of 1/);
    assert.equal(model.canDiscard, true);
    const live = plain(panelModel(normalizeDataset(running), null));
    assert.ok(live.rows.slice(1).every((row) => !row.adoptable), 'nothing is adoptable while a future runs');
    assert.equal(live.canDiscard, false);
    assert.equal(live.rows[3].numbers, 'Editing test/discount.test.ts');
    const empty = plain(panelModel(normalizeDataset(none), null));
    assert.equal(empty.rows.length, 1);
    assert.match(empty.session, /Start Alternative futures from the IDE or VS Code/);
});

test('Adopt and Discard all take two presses: the first arms, the second sends', () => {
    const sent = [];
    const connection = { sendMessage: (type, payload) => { sent.push({ type, payload }); return true; }, onMessage: () => () => {}, isOfflineExport: () => false };
    const runtime = loadRuntime({ CodeXRCollaborationRuntime: { getClient: () => connection } });
    const t = runtime.__testing;
    runtime.applyDataset(t.normalizeDataset(sample));
    t.adoptRow(1);
    assert.deepEqual(plain(runtime.getState().confirm), { action: 'adopt', id: 'A' });
    assert.equal(sent.length, 0, 'the first press only arms');
    assert.equal(plain(t.panelModel(t.state.dataset, t.state.confirm)).rows[1].adoptLabel, 'Confirm A?');
    t.adoptRow(1);
    assert.deepEqual(plain(sent), [{ type: 'futures-adopt', payload: { futureId: 'A' } }]);
    assert.equal(runtime.getState().confirm, null);
    // Arming B, then pressing C: C arms, nothing is sent.
    t.adoptRow(2);
    t.adoptRow(3);
    assert.equal(sent.length, 1);
    assert.deepEqual(plain(runtime.getState().confirm), { action: 'adopt', id: 'C' });
    // An armed action expires.
    t.state.confirm.until = Date.now() - 1;
    t.adoptRow(3);
    assert.equal(sent.length, 1, 'an expired confirmation arms again');
    t.discardAll();
    t.discardAll();
    assert.deepEqual(plain(sent.at(-1)), { type: 'futures-discard', payload: {} });
    // Nothing to adopt while futures run.
    runtime.applyDataset(t.normalizeDataset(running));
    t.adoptRow(1);
    t.adoptRow(1);
    assert.equal(sent.length, 2);
    assert.equal(runtime.getState().statusError, true);
});

test('older / newer sessions send futures-select (null goes back to the newest)', () => {
    const sent = [];
    const connection = { sendMessage: (type, payload) => { sent.push({ type, payload }); return true; }, isOfflineExport: () => false };
    const runtime = loadRuntime({ CodeXRCollaborationRuntime: { getClient: () => connection } });
    const t = runtime.__testing;
    const sessions = [{ id: 'f2', task: 'new' }, { id: 'f1', task: 'old' }];
    runtime.applyDataset(t.normalizeDataset({ ...sample, session: { ...sample.session, id: 'f2' }, sessions }));
    t.stepSession(-1);
    assert.equal(sent.length, 0, 'nothing newer than the newest');
    t.stepSession(1);
    assert.deepEqual(plain(sent.at(-1)), { type: 'futures-select', payload: { sessionId: 'f1' } });
    runtime.applyDataset(t.normalizeDataset({ ...sample, session: { ...sample.session, id: 'f1' }, sessions }));
    t.stepSession(-1);
    assert.deepEqual(plain(sent.at(-1)), { type: 'futures-select', payload: { sessionId: null } });
});
