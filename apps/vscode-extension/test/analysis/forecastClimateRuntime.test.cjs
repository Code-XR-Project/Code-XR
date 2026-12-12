'use strict';

/**
 * The Climate layer of the Code Forecast runtime (#988, docs/forecast/climate.md):
 * its pure parts in a bare vm, on the committed sample (which carries the
 * climate built by test/manual/forecast/buildSampleDataset.cjs --climate-only).
 * The scene itself is checked by run-forecast-harness.cjs --climate.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'forecast', 'sample-dataset.json'));

const runtimeSource = readAssembledRuntime('forecast', 'forecastRuntime.js');
const plain = (value) => JSON.parse(JSON.stringify(value));

function testing() {
    const sandbox = { console, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'forecastRuntime.js' });
    return sandbox.CodeXRForecastRuntime.__testing;
}

test('the sample carries a climate and the runtime normalises it, file by file', () => {
    const t = testing();
    const dataset = t.normalizeDataset(sample);
    assert.ok(dataset.climate, 'climate block');
    assert.ok(Object.keys(dataset.climate.folders).length > 10);
    assert.ok(['forecast-fix', 'external'].includes(dataset.climate.risk.id));
    assert.ok(dataset.files.every((file) => file.climate && ['storm-fog', 'storm', 'fog', 'sun', 'fair'].includes(file.climate.condition)));
    // Hostile values are clamped, unknown conditions become fair.
    const copy = JSON.parse(JSON.stringify(sample));
    copy.climate.folders[0].storm = 7;
    copy.climate.folders[0].condition = 'hail';
    copy.files[0].climate.fog = -3;
    const odd = t.normalizeDataset(copy);
    const folder = odd.climate.folders[copy.climate.folders[0].path];
    assert.equal(folder.storm, 1);
    assert.equal(folder.condition, 'fair');
    assert.equal(odd.files[0].climate.fog, 0);
});

test('a dataset from before the climate still opens, with no climate', () => {
    const t = testing();
    const copy = JSON.parse(JSON.stringify(sample));
    delete copy.climate;
    copy.files.forEach((file) => { delete file.climate; });
    const dataset = t.normalizeDataset(copy);
    assert.equal(dataset.climate, null);
    assert.ok(dataset.files.every((file) => file.climate === null));
    const model = t.climatePanelModel(dataset, [], null);
    assert.equal(model.rows.length, 0);
    assert.match(model.subtitle, /predates the city climate/);
});

/** A toy city: root folders a (two sub-folders) and b, as layoutCity would give them. */
const DISTRICTS = [
    { x: 0, z: 0, w: 4, d: 2, depth: 0, name: 'a', path: 'a' },
    { x: -1, z: 0, w: 2, d: 2, depth: 1, name: 'x', path: 'a/x' },
    { x: 1, z: 0, w: 2, d: 2, depth: 1, name: 'y', path: 'a/y' },
    { x: 3, z: 0, w: 0.5, d: 0.5, depth: 0, name: 'b', path: 'b' },
];

test('the districts are cut into comparable sizes within the budget', () => {
    const t = testing();
    const climate = { folders: { 'a/x': { condition: 'storm', storm: 0.9, fog: 0, sun: 0, reasons: ['Storm: 3x'] }, b: { condition: 'sun', storm: 0, fog: 0, sun: 0.9, reasons: [] } } };
    const cells = t.climateCells(DISTRICTS, climate);
    assert.deepEqual(plain(cells.map((cell) => [cell.district.path, cell.condition])), [['a/x', 'storm'], ['a/y', 'fair'], ['b', 'sun']], 'the big folder is split, a known-nothing district stays fair');
    // A budget too small for the split keeps the folder whole.
    assert.deepEqual(plain(t.climateCells(DISTRICTS, climate, { maxCells: 2 }).map((cell) => cell.district.path)), ['a', 'b']);
    assert.equal(t.cellOfPath(cells, 'a/x/deep/file.ts').district.path, 'a/x');
    assert.equal(t.cellOfPath(cells, 'c/file.ts'), null);
    // The sample: a readable number of cells, never more than the budget.
    const dataset = t.normalizeDataset(sample);
    const sampleCells = t.climateCells(t.layoutCity(dataset.files, t.CITY).districts, dataset.climate);
    assert.ok(sampleCells.length >= 5 && sampleCells.length <= t.CLIMATE.maxCells, String(sampleCells.length));
    assert.ok(t.notableCells(sampleCells).length <= t.CLIMATE.labels);
});

test('building colours: storm violet, sunshine warm, fog grey, dimmed outside a focused district', () => {
    const t = testing();
    const base = { storm: 0, fog: 0, sun: 0, condition: 'fair', isTest: false };
    const lum = (hex) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) & 255) + ((n >> 8) & 255) + (n & 255); };
    const fair = t.climateColor({ climate: base });
    const storm = t.climateColor({ climate: { ...base, storm: 1 } });
    const sun = t.climateColor({ climate: { ...base, sun: 1 } });
    const fog = t.climateColor({ climate: { ...base, fog: 1 } });
    assert.notEqual(storm, fair);
    assert.ok(parseInt(storm.slice(5, 7), 16) > parseInt(storm.slice(1, 3), 16), 'storm leans blue-violet');
    assert.ok(parseInt(sun.slice(1, 3), 16) > parseInt(fair.slice(1, 3), 16), 'sun leans warm');
    assert.ok(lum(fog) > lum(fair), 'fog greys the roof');
    assert.ok(lum(t.climateColor({ climate: { ...base, sun: 1 } }, true)) < lum(sun), 'dimmed');
});

test('the hover card gives the district sky and why, then the file signals', () => {
    const t = testing();
    const dataset = t.normalizeDataset(sample);
    const cells = t.climateCells(t.layoutCity(dataset.files, t.CITY).districts, dataset.climate);
    const file = dataset.files.find((entry) => !entry.climate.isTest && t.cellOfPath(cells, entry.path)?.climate);
    const model = t.climateTooltipModel(file, t.cellOfPath(cells, file.path), dataset.climate);
    const labels = model.rows.map((row) => row.label);
    assert.equal(labels[0], 'District');
    assert.equal(labels[1], 'Why');
    for (const label of ['This file', 'Failure risk', 'Knowledge', 'Tests']) { assert.ok(labels.includes(label), label); }
    assert.ok(model.rows.every((row) => !/@/.test(row.value)), 'no email in the scene');
    assert.match(t.climateTooltipModel(file, null, null).rows[0].value, /recompute/);
});

test('the panel lists the most urgent districts first and names both sources', () => {
    const t = testing();
    const dataset = t.normalizeDataset(sample);
    const cells = t.climateCells(t.layoutCity(dataset.files, t.CITY).districts, dataset.climate);
    const model = t.climatePanelModel(dataset, cells, null);
    const order = { 'Storm in fog': 0, Storm: 1, Fog: 2, Fair: 3, Sun: 4 };
    const ranks = model.rows.map((row) => order[row.value]);
    assert.deepEqual(ranks, ranks.slice().sort((a, b) => a - b), 'severity order');
    assert.match(model.modelLine, /^Storms: /);
    assert.match(model.trained, /^Sun: /);
    assert.match(model.backtestTitle, /^Project: (Storm in fog|Storm|Fog|Sun|Fair)/);
    assert.equal(model.metrics.length, 6);
});

test('lightning for the whole sky stays far under three flashes a second', () => {
    const t = testing();
    for (let n = 0; n < 200; n += 1) {
        for (const storms of [1, 2, 4, 9]) {
            assert.ok(t.climateFlashGap(n, storms) >= t.CLIMATE.flashGapMs, 'never closer than the gap');
        }
    }
    assert.ok(1000 / t.CLIMATE.flashGapMs < 1, 'under one flash a second');
});

test('every row of the hover card fits its width: long reasons break at a comma', () => {
    const { climateTooltipModel, CLIMATE } = testing();
    assert.equal(CLIMATE.cardChars, 44);
    const climate = {
        risk: { label: 'a very long external predictor name that goes on and on' },
        tests: { source: 'history' },
    };
    const file = {
        path: 'src/core/cart.ts',
        climate: { condition: 'storm', risk: 0.4, riskRank: 1, isTest: false, orphaned: false, activeOwners: 1, tests: { source: 'history', score: 1, referencedByTest: true, testCoChange: 1 } },
    };
    const cell = { district: { path: 'src/core' }, climate: { condition: 'storm', reasons: [
        'Storm: 2.6x the average failure risk, 1 storm file',
        'Fog: 10 of 10 files known by one person (C.)',
        'Sun: 7 of 10 files named by a test, 93% co-changed',
    ] } };
    const model = climateTooltipModel(file, cell, climate);
    for (const row of model.rows) { assert.ok(row.value.length <= CLIMATE.cardChars, `${row.label}: "${row.value}" (${row.value.length})`); }
    assert.ok(model.rows.length <= 10, 'within the card\'s rows');
    assert.ok(model.rows.some((row) => row.value.includes('93% co-changed')), 'a three-reason district keeps every reason');
    assert.deepEqual(plain(model.rows.slice(1, 3).map((row) => row.value)), ['Storm: 2.6x the average failure risk,', '   1 storm file']);
    assert.equal(model.rows.find((row) => row.label === 'Tests').value, 'a test names it, 100% co-changed with tests');
});
