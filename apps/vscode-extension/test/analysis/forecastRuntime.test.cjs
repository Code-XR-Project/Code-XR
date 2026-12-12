'use strict';

/**
 * Code Forecast browser runtime (templates/components/codexr/forecast/) and
 * its server bridge (#618): the pure parts of the runtime run in a bare vm
 * (no document: nothing mounts), driven with the committed sample forecast.
 * The scene itself is checked by test/runners/run-forecast-harness.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'forecast', 'sample-dataset.json'));

const runtimeSource = readAssembledRuntime('forecast', 'forecastRuntime.js');
// Values made in the vm realm: compare them as plain data.
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadRuntime() {
    const sandbox = { console, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'forecastRuntime.js' });
    return sandbox.CodeXRForecastRuntime;
}

test('the runtime parses and exposes its API without a document', () => {
    assert.doesNotThrow(() => new vm.Script(runtimeSource));
    const runtime = loadRuntime();
    for (const name of ['autoInit', 'applySharedState', 'applyDataset', 'requestRun', 'setTarget', 'focusFile', 'hoverFile', 'getState', 'destroy']) {
        assert.equal(typeof runtime[name], 'function', name);
    }
    assert.equal(runtime.__testing.MODE, 'forecast');
});

test('the treemap gives every file a lot inside the city, without overlaps', () => {
    const { layoutCity, CITY, normalizeDataset } = loadRuntime().__testing;
    const dataset = normalizeDataset(sample);
    const { lots, districts } = layoutCity(dataset.files, CITY);
    assert.equal(lots.length, dataset.files.length);
    assert.ok(districts.length > 10, 'folders become districts');
    const eps = 1e-9;
    for (const lot of lots) {
        assert.ok(lot && lot.w > 0 && lot.d > 0);
        assert.ok(lot.x - lot.w / 2 >= -CITY.width / 2 - eps && lot.x + lot.w / 2 <= CITY.width / 2 + eps);
        assert.ok(lot.z - lot.d / 2 >= -CITY.depth / 2 - eps && lot.z + lot.d / 2 <= CITY.depth / 2 + eps);
    }
    // Lots never overlap (sampled pairs: the full n^2 would be slow for nothing).
    for (let i = 0; i < lots.length; i += 7) {
        for (let j = i + 1; j < lots.length; j += 5) {
            const a = lots[i];
            const b = lots[j];
            const overlapX = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2);
            const overlapZ = Math.min(a.z + a.d / 2, b.z + b.d / 2) - Math.max(a.z - a.d / 2, b.z - b.d / 2);
            assert.ok(overlapX <= eps || overlapZ <= eps, `lots ${i} and ${j} overlap`);
        }
    }
});

test('squarify keeps areas proportional to the weights', () => {
    const { squarify } = loadRuntime().__testing;
    const rects = squarify([{ weight: 6 }, { weight: 3 }, { weight: 1 }], { x: 0, z: 0, w: 2, d: 1 });
    const areas = rects.map((r) => r.w * r.d);
    assert.deepEqual(plain(areas).map((a) => Math.round(a * 1000) / 1000), [1.2, 0.6, 0.2]);
});

test('a dataset is normalised defensively; a foreign one is refused', () => {
    const { normalizeDataset, normalizeEntity } = loadRuntime().__testing;
    assert.equal(normalizeDataset({ schemaVersion: 2, files: [] }), null);
    assert.equal(normalizeDataset(null), null);
    const dataset = normalizeDataset({ schemaVersion: 1, status: 'ready', files: [{ path: 'a.ts', pChange: 7, pFix: -1, weather: 'tornado' }, { nope: true }] });
    assert.equal(dataset.files.length, 1);
    assert.equal(dataset.files[0].pChange, 1);
    assert.equal(dataset.files[0].pFix, 0);
    assert.equal(dataset.files[0].weather, 'clear');
    assert.deepEqual(plain(normalizeEntity({ status: 'weird', datasetUrl: '' })), { status: 'idle', revision: 0, datasetUrl: null, briefingUrl: null, teamUrl: null, message: '' });
});

test('weather cells: every storm, the top rain files, a few overcast ones', () => {
    const { weatherCells, normalizeDataset } = loadRuntime().__testing;
    const files = normalizeDataset(sample).files;
    const cells = weatherCells(files);
    const storms = files.filter((f) => f.weather === 'storm').length;
    assert.equal(cells.filter((c) => c.kind === 'storm').length, storms);
    assert.ok(cells.filter((c) => c.kind === 'rain').length <= 18);
    assert.ok(cells.filter((c) => c.kind === 'cloud').length <= 8);
    assert.deepEqual(plain(weatherCells(files)), plain(cells), 'deterministic');
});

test('the panel model shows the top ten and the honest back-test of the chosen question', () => {
    const { panelModel, normalizeDataset } = loadRuntime().__testing;
    const dataset = normalizeDataset(sample);
    const fix = panelModel(dataset, 'fix');
    assert.equal(fix.rows.length, 10);
    assert.equal(fix.rows[0].path, sample.top.fix[0]);
    assert.ok(fix.rows.every((row, i) => i === 0 || row.p <= fix.rows[i - 1].p), 'sorted by probability');
    const labels = fix.metrics.map((m) => m.label);
    assert.deepEqual(plain(labels), ['Precision@10', 'AUC', 'Recall@10', 'Base rate', 'Lift at 10', 'Scored']);
    assert.match(fix.metrics[0].value, /^\d\.\d\d {2}\(naive \d\.\d\d\)$/);
    assert.match(fix.backtestTitle, /^Back-test: last 3 windows held out, \d+ real fixes$/);
    assert.match(fix.trained, /^Trained on \d+ commits \(\d+ windows of \d+\)/);
    const change = panelModel(dataset, 'change');
    assert.equal(change.rows[0].path, sample.top.change[0]);
    assert.equal(panelModel({ status: 'insufficient-history', message: 'too short', files: [] }, 'fix').subtitle, 'too short');
});

test('the hover card names the probabilities and the top reasons', () => {
    const { tooltipModel, normalizeDataset, describeReason } = loadRuntime().__testing;
    const files = normalizeDataset(sample).files;
    const top = files.find((f) => f.path === sample.top.fix[0]);
    const card = tooltipModel(top, files.length, 'fix');
    assert.equal(card.title, top.path.split('/').pop());
    assert.equal(card.rows[0].label, 'Bug-fix risk');
    assert.match(card.rows[0].value, new RegExp(`#1 of ${files.length}$`));
    assert.ok(card.rows.some((row) => row.label === 'Why (fix)'));
    assert.equal(describeReason({ value: 7, label: 'commits in the last 3 windows' }), '7 commits in the last 3 windows');
    assert.equal(describeReason({ value: 1234.6, label: 'lines' }), '1235 lines');
    assert.equal(tooltipModel(null), null);
});

test('the risk ramp runs from night slate to red', () => {
    const { riskColor } = loadRuntime().__testing;
    assert.equal(riskColor(0), '#26344a');
    assert.equal(riskColor(1), '#ef4444');
    assert.equal(riskColor(5), '#ef4444');
    assert.match(riskColor(0.5), /^#[0-9a-f]{6}$/);
});

test('the sample is the real forecast of Code-XR, trimmed, with its real back-test', () => {
    assert.equal(sample.schemaVersion, 1);
    assert.equal(sample.status, 'ready');
    assert.ok(sample.history.commits > 500, 'a real history');
    assert.ok(sample.models.change.backtest.folds >= 1);
    assert.ok(sample.sample.kept === sample.files.length && sample.sample.of > sample.files.length);
});

// ---- the server bridge ------------------------------------------------------

test('the bridge runs a forecast once, answers its state and reports failures to the requester', async () => {
    const { ForecastBridge } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'forecastBridge.js'));
    const sent = [];
    const context = { send: (message) => sent.push(message), local: true, role: 'host' };
    let entity = { entityKind: 'forecast', entityId: 'main', status: 'idle', revision: 0, datasetUrl: null };
    let runs = 0;
    const service = {
        getEntity: () => ({ ...entity }),
        run: async () => { runs += 1; entity = { ...entity, status: 'ready', revision: runs, datasetUrl: `/forecast/forecast-${runs}.json` }; return { ...entity }; },
    };
    const bridge = new ForecastBridge(() => service, () => 'unused');
    assert.equal(await bridge.handleMessage(context, { type: 'agent-flow-open' }), false);
    assert.equal(await bridge.handleMessage(context, { type: 'forecast-run', payload: {} }), true);
    assert.equal(runs, 1);
    await bridge.handleMessage(context, { type: 'forecast-run', payload: {} });
    assert.equal(runs, 1, 'a ready forecast is kept');
    assert.equal(sent.at(-1).type, 'forecast-state');
    await bridge.handleMessage(context, { type: 'forecast-run', payload: { force: true } });
    assert.equal(runs, 2, 'Recompute forces a new one');

    const guest = { send: (message) => sent.push(message), local: false, role: 'guest' };
    await bridge.handleMessage(guest, { type: 'forecast-run', payload: { force: true } });
    assert.equal(runs, 2, 'a remote guest cannot force a recompute');
    assert.equal(sent.at(-1).type, 'forecast-error');
    await bridge.handleMessage(guest, { type: 'forecast-run', payload: {} });
    assert.equal(sent.at(-1).type, 'forecast-state', 'a remote guest still gets the ready forecast');

    const failing = new ForecastBridge(() => ({ getEntity: () => ({ status: 'idle' }), run: async () => ({ status: 'error', message: 'no git' }) }), () => '');
    await failing.handleMessage(context, { type: 'forecast-run', payload: {} });
    assert.deepEqual(sent.at(-1), { type: 'forecast-error', payload: { message: 'no git' } });

    const absent = new ForecastBridge(() => null, () => 'Code forecast needs a folder or project analysis.');
    await absent.handleMessage(context, { type: 'forecast-state-request' });
    assert.deepEqual(sent.at(-1), { type: 'forecast-error', payload: { message: 'Code forecast needs a folder or project analysis.' } });
});

test('the host wiring gives a file analysis the reason, and a folder a service', () => {
    const { wireForecast, forecastAvailability, releaseForecast, FORECAST_FILE_REASON, FORECAST_NOT_ATTACHED } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'forecastHostWiring.js'));
    const disposables = [];
    const base = { enabled: true, sessionId: 's-forecast', staticRoot: '/tmp/x', publish: () => {}, disposables };
    assert.equal(wireForecast({ ...base, enabled: false, target: { targetType: 'directory', targetPath: '/p' } }), FORECAST_NOT_ATTACHED);
    const file = wireForecast({ ...base, target: { targetType: 'file', targetPath: '/p/a.ts' } });
    assert.deepEqual(forecastAvailability(file), { enabled: false, reason: FORECAST_FILE_REASON });
    const folder = wireForecast({ ...base, target: { targetType: 'directory', targetPath: '/p' } });
    assert.deepEqual(forecastAvailability(folder), { enabled: true, reason: null });
    assert.equal(disposables.length, 2);
    disposables.forEach((dispose) => dispose());
    assert.equal(releaseForecast(folder), FORECAST_NOT_ATTACHED);
});

// ---- Knowledge layer (#640) -------------------------------------------------

test('knowledge: the sample carries owners; an older dataset has no layer and says so', () => {
    const t = loadRuntime().__testing;
    const dataset = t.normalizeDataset(sample);
    assert.ok(dataset.knowledge && dataset.knowledge.authors.length > 0);
    assert.ok(dataset.files.every((file) => file.knowledge && file.knowledge.main >= 0 && file.knowledge.main < dataset.knowledge.authors.length));
    const old = JSON.parse(JSON.stringify(sample));
    delete old.knowledge;
    old.files.forEach((file) => { delete file.knowledge; });
    const legacy = t.normalizeDataset(old);
    assert.equal(legacy.knowledge, null);
    assert.equal(legacy.files[0].knowledge, null);
    assert.match(t.knowledgePanelModel(legacy, false, null).subtitle, /predates the Knowledge layer/);
    assert.equal(t.knowledgeColor(legacy.files[0], null), '#334155');
});

test('knowledge: banner text, initials by default, names on request', () => {
    const t = loadRuntime().__testing;
    const knowledge = {
        authors: [{ name: 'Ann Lee', initials: 'A.L.' }, { name: 'Jo Diaz', initials: 'J.D.' }, { name: 'Kim Wu', initials: 'K.W.' }],
        inactiveWindows: 3,
        truckFactor: { value: 2, authors: [0, 1], orphanedShare: 0.634 },
    };
    assert.deepEqual(plain(t.truckFactorText(knowledge, false)), { title: 'Truck factor 2', detail: 'If A.L. and J.D. left, 63% of files would have no active owner.' });
    assert.match(t.truckFactorText(knowledge, true).detail, /^If Ann Lee and Jo Diaz left/);
    knowledge.truckFactor = { value: 3, authors: [0, 1, 2], orphanedShare: 0.7 };
    assert.match(t.truckFactorText(knowledge, false).detail, /^If A\.L\., J\.D\. and K\.W\. left, 70%/);
    knowledge.truckFactor = { value: 0, authors: [], orphanedShare: 0.58 };
    assert.match(t.truckFactorText(knowledge, false).detail, /^58% of files already have no active owner/);
});

test('knowledge: colour by main owner (colour-blind-safe palette), ghosts greyed, a highlighted author dims the rest', () => {
    const t = loadRuntime().__testing;
    assert.equal(t.OWNER_PALETTE.length, 7);
    assert.equal(t.ownerColor(0), t.OWNER_PALETTE[0]);
    assert.equal(t.ownerColor(12), t.ownerColor(30), 'authors past the palette share one neutral colour');
    const file = { knowledge: { main: 1, orphaned: false, activeOwners: 1, owners: [{ author: 1, share: 1, doa: 1, significant: true }] } };
    assert.equal(t.knowledgeColor(file, null), t.OWNER_PALETTE[1]);
    assert.equal(t.knowledgeColor(file, 1), t.OWNER_PALETTE[1], 'the highlighted author keeps their colour');
    assert.notEqual(t.knowledgeColor(file, 0), t.OWNER_PALETTE[1], 'files the highlighted author does not know are dimmed');
    const ghost = { knowledge: { ...file.knowledge, orphaned: true } };
    assert.notEqual(t.knowledgeColor(ghost, null), t.OWNER_PALETTE[1]);
});

test('knowledge: the hover card lists owners with shares and the concentration; the panel ranks owners', () => {
    const t = loadRuntime().__testing;
    const dataset = t.normalizeDataset(sample);
    const file = dataset.files.find((candidate) => candidate.knowledge.owners.length >= 2);
    const card = t.knowledgeTooltipModel(file, dataset.knowledge, false);
    assert.equal(card.rows[0].label, 'Owners');
    assert.ok(card.rows[0].value.startsWith(dataset.knowledge.authors[file.knowledge.owners[0].author].initials));
    assert.ok(card.rows.some((row) => row.label === 'Knowledge'));
    const panel = t.knowledgePanelModel(dataset, false, 0);
    assert.equal(panel.rows[0].name, dataset.knowledge.authors[0].initials);
    assert.equal(panel.rows[0].focused, true);
    assert.equal(panel.rows[0].value, String(dataset.knowledge.authors[0].owned));
    assert.match(panel.backtestTitle, /^Truck factor \d+: /);
    assert.equal(panel.metrics[0].label, 'Truck factor');
});

test('#637 reveal (the editor\'s "Show in XR") switches to the forecast mode, or focuses the file when it is on show', () => {
    const changes = [];
    const sandbox = {
        console, setTimeout() { return 1; }, clearTimeout() {},
        CodeXRAnalysisModeRuntime: { changeAnalysis: (mode, options) => { changes.push([mode, options.reason]); return Promise.resolve(); } },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'forecastRuntime.js' });
    const runtime = sandbox.CodeXRForecastRuntime;
    const { state } = runtime.__testing;

    state.availability = 'disabled';
    assert.equal(runtime.reveal('src/a.ts'), false, 'a scene without a forecast does not switch');
    assert.deepEqual(changes, []);

    state.availability = 'enabled';
    assert.equal(runtime.reveal('src/a.ts'), true);
    assert.deepEqual(plain(changes), [['forecast', 'local-forecast-mode-option']]);
    assert.equal(state.focusPath, 'src/a.ts', 'the city opens with the file focused');

    state.active = true;
    assert.equal(runtime.reveal('src/b.ts'), true);
    assert.equal(changes.length, 1, 'already on show: no second switch');
    assert.equal(state.focusPath, 'src/b.ts');
});

test('#635 reveal with fly (the Code-XR IDE) flies once the city is drawn, and a plain reveal never does', () => {
    const sandbox = {
        console, setTimeout() { return 1; }, clearTimeout() {},
        CodeXRAnalysisModeRuntime: { changeAnalysis: () => Promise.resolve() },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'forecastRuntime.js' });
    const runtime = sandbox.CodeXRForecastRuntime;
    const { state } = runtime.__testing;
    state.availability = 'enabled';
    assert.equal(runtime.reveal('src/a.ts', { fly: true }), true);
    assert.equal(state.flyOnOpen, true, 'the flight waits for the city');
    assert.equal(runtime.reveal('src/a.ts'), true);
    assert.equal(state.flyOnOpen, false, 'a later plain reveal cancels it');
    assert.equal(runtime.reveal('', { fly: true }), true);
    assert.equal(state.flyOnOpen, false, 'nothing to fly to');
});
