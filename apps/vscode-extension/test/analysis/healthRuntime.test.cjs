'use strict';

/**
 * The health timeline in the scenes (#654): the shared health strip of the
 * common runtime, the forecast panel's Health card and the project-evolution
 * HUD's lookup of the frame's window. The pure models only; the drawing runs
 * in the forecast and project-evolution harnesses.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, requireAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const common = requireAssembledRuntime('common', 'codexrCommonRuntime.js');
const plain = (value) => JSON.parse(JSON.stringify(value));

const day = (iso) => Date.parse(`${iso}T12:00:00Z`);
const HEALTH = {
    model: 'replay-v1',
    trend: 'Truck factor went 3 -> 1 in the last 2 windows (worse)',
    windows: [
        { window: 0, startAt: day('2026-01-01'), endAt: day('2026-01-31'), truckFactor: 3, orphaned: 0, singleOwner: 2, storms: null, files: 10 },
        { window: 1, startAt: day('2026-02-01'), endAt: day('2026-02-28'), truckFactor: 2, orphaned: 2, singleOwner: 2, storms: 4, files: 11 },
        { window: 2, startAt: day('2026-03-01'), endAt: day('2026-03-31'), truckFactor: 1, orphaned: 2, singleOwner: 3, storms: 8, files: 12 },
    ],
};

function loadRuntime(source, filename, globalName) {
    const sandbox = { console, setTimeout() { return 1; }, clearTimeout() {}, CodeXRCommonRuntime: common };
    sandbox.window = sandbox;
    vm.runInNewContext(source, sandbox, { filename });
    return sandbox[globalName];
}

test('#654 the strip model: bars scaled per series, unknown values kept apart, the current window and its change', () => {
    const model = common.healthStripModel(HEALTH, 1);
    assert.deepEqual(model.map((series) => series.id), ['truckFactor', 'orphaned', 'storms']);
    const [truck, orphaned, storms] = model;
    assert.deepEqual(truck.bars, [1, 2 / 3, 1 / 3]);
    assert.equal(truck.current, 1);
    assert.equal(truck.value, '2 (-1)');
    assert.equal(orphaned.value, '2 (+2)');
    assert.deepEqual(storms.bars, [null, 0.5, 1], 'no model in the first window: an empty slot, not a zero');
    assert.equal(storms.value, '4', 'no earlier value to compare with');
    assert.equal(common.healthStripModel(HEALTH, 7)[0].value, '-', 'a window outside the timeline highlights nothing');
    assert.deepEqual(common.healthStripModel(null, 0)[0].bars, []);
    const flat = { windows: [0, 1].map((window) => ({ window, truckFactor: 0, orphaned: 0, storms: 0 })) };
    assert.deepEqual(common.healthStripModel(flat, 1)[0].bars, [0, 0], 'all zeros stay zero (no division by zero)');
});

test('#654 the window a moment falls in, like the host\'s healthWindowAt', () => {
    assert.equal(common.healthWindowAt(HEALTH, day('2025-12-01')), -1);
    assert.equal(common.healthWindowAt(HEALTH, day('2026-01-10')), 0);
    assert.equal(common.healthWindowAt(HEALTH, day('2026-02-28')), 1);
    assert.equal(common.healthWindowAt(HEALTH, day('2026-09-01')), 2, 'later than the last window: the last');
    assert.equal(common.healthWindowAt(HEALTH, NaN), -1);
    assert.equal(common.healthWindowAt(null, day('2026-01-10')), -1);
});

test('#654 the forecast panel\'s Health card: normalised block, title, trend, hint for older forecasts', () => {
    const runtime = loadRuntime(readAssembledRuntime('forecast', 'forecastRuntime.js'), 'forecastRuntime.js', 'CodeXRForecastRuntime');
    const { normalizeHealth, healthCardModel, normalizeDataset } = runtime.__testing;
    const health = plain(normalizeHealth(HEALTH));
    assert.equal(health.windows.length, 3);
    assert.equal(health.windows[0].storms, null);
    assert.equal(health.trend, HEALTH.trend);
    assert.equal(normalizeHealth({ windows: [{ window: 'x' }] }), null, 'a malformed block is dropped');
    assert.equal(normalizeHealth(undefined), null);
    const ready = { status: 'ready', history: { windowSize: 40 }, health };
    assert.deepEqual(plain(healthCardModel(ready)), { title: 'Health over 3 windows of 40 commits', trend: HEALTH.trend, current: 2, health });
    assert.equal(healthCardModel({ status: 'ready', history: {}, health: null }).trend, 'Recompute to see how the project\'s health moved.');
    assert.equal(healthCardModel({ status: 'insufficient-history' }).health, null);
    const dataset = normalizeDataset({ schemaVersion: 1, status: 'ready', files: [], health: HEALTH });
    assert.equal(dataset.health.windows.length, 3, 'the dataset keeps its health block');
    assert.equal(normalizeDataset({ schemaVersion: 1, status: 'ready', files: [] }).health, null, 'a forecast from before #654');
});

test('#654 the evolution HUD: the frame\'s window from its commit time or its day, the hint without a forecast', () => {
    const runtime = loadRuntime(readAssembledRuntime('project-evolution', 'projectEvolutionRuntime.js'), 'projectEvolutionRuntime.js', 'CodeXRProjectEvolutionRuntime');
    const { healthHudModel, healthOfDataset, frameTimeMs } = runtime.__testing;
    assert.equal(frameTimeMs({ source: { timestamp: 100 } }), 100000);
    assert.equal(frameTimeMs({ date: '2026-02-03' }), Date.parse('2026-02-03T23:59:59Z'));
    assert.ok(Number.isNaN(frameTimeMs({})));
    assert.deepEqual(plain(healthHudModel(HEALTH, { date: '2026-02-10' })), { line: `Health, window 2 of 3. ${HEALTH.trend}`, window: 1, visible: true });
    assert.equal(healthHudModel(HEALTH, { date: '2025-06-01' }).line.startsWith('Health, before the forecast\'s first window'), true);
    assert.deepEqual(plain(healthHudModel(null, { date: '2026-02-10' })), { line: 'Health: open the Code forecast once to see how the project\'s health moved.', window: -1, visible: false });
    assert.equal(healthOfDataset({ status: 'ready', health: HEALTH }), HEALTH);
    assert.equal(healthOfDataset({ status: 'ready', health: { windows: [] } }), null);
    assert.equal(healthOfDataset({ status: 'insufficient-history', health: HEALTH }), null);
    assert.equal(healthOfDataset(null), null);
});

test('while the Code forecast is paused, a movie does not ask to open it', () => {
    const read = (dir, file) => readAssembledRuntime(dir, file);
    const sandbox = { console, setTimeout() { return 1; }, clearTimeout() {}, CodeXRCommonRuntime: common };
    sandbox.window = sandbox;
    let paused = true;
    sandbox.CodeXRAnalysisModeRuntime = { isModePaused: (mode) => mode === 'forecast' && paused };
    vm.runInNewContext(read('project-evolution', 'projectEvolutionRuntime.js'), sandbox, { filename: 'projectEvolutionRuntime.js' });
    const { healthHudModel } = sandbox.CodeXRProjectEvolutionRuntime.__testing;
    assert.equal(healthHudModel(null, { date: '2026-02-10' }).line, '');
    paused = false;
    assert.match(healthHudModel(null, { date: '2026-02-10' }).line, /open the Code forecast/);
});

test('the evolution HUD fetches no forecast that the room does not have (no 404 on every load)', () => {
    const fetched = [];
    const sandbox = {
        console, setTimeout() { return 1; }, clearTimeout() {}, CodeXRCommonRuntime: common,
        fetch(url) { fetched.push(url); return Promise.resolve({ ok: true, json: () => Promise.resolve(null) }); },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(readAssembledRuntime('project-evolution', 'projectEvolutionRuntime.js'), sandbox, { filename: 'projectEvolutionRuntime.js' });
    const { healthDatasetUrl, requestHealth } = sandbox.CodeXRProjectEvolutionRuntime.__testing;
    // No forecast runtime loaded: the stable copy, as before.
    assert.equal(healthDatasetUrl(), '/forecast/forecast.json');
    // A forecast runtime whose room has no forecast yet: nothing to fetch.
    let entity = { status: 'idle', revision: 0, datasetUrl: null };
    sandbox.CodeXRForecastRuntime = { getState: () => ({ entity }) };
    assert.equal(healthDatasetUrl(), null);
    requestHealth();
    requestHealth();
    assert.deepEqual(fetched, [], 'no request while there is no forecast');
    // The forecast lands: its own revisioned dataset is read, once per showing.
    entity = { status: 'ready', revision: 3, datasetUrl: '/forecast/forecast-3.json' };
    requestHealth();
    requestHealth();
    assert.deepEqual(fetched, ['/forecast/forecast-3.json']);
});

test('the evolution HUD drops the health strip\'s empty space without a forecast, keeping its top edge', () => {
    const runtime = loadRuntime(readAssembledRuntime('project-evolution', 'projectEvolutionRuntime.js'), 'projectEvolutionRuntime.js', 'CodeXRProjectEvolutionRuntime');
    const { overlayBackgroundLayout } = runtime.__testing;
    const full = overlayBackgroundLayout(true);
    const compact = overlayBackgroundLayout(false);
    assert.deepEqual(plain(full), { height: 1.8, y: 0 });
    assert.ok(compact.height < full.height);
    assert.ok(Math.abs((compact.y + compact.height / 2) - (full.y + full.height / 2)) < 1e-9, 'same top edge');
    // The hint line (y -0.08, 0.15 tall) still sits on the panel.
    assert.ok(compact.y - compact.height / 2 <= -0.08 - 0.15);
});
