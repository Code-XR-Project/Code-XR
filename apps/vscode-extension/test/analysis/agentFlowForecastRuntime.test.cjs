'use strict';

/**
 * Agent Flow's forecast weather (#633, docs/agent-flow/forecast-weather.md),
 * the runtime's pure side: the forecast block checked against the city, which
 * buildings get clouds, the risky edit at a playhead, the turn summary, the
 * card and the controller line, the cloud band, and the Director's urgent
 * close-up on a risky edit. The scene itself is the forecast section of the
 * Agent Flow harness.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'forecast-dataset.json'));
const runtimeDir = path.join(projectRoot, 'templates', 'components', 'codexr', 'agent-flow', 'agentFlowRuntime');

function runtime() {
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
    return sandbox.CodeXRAgentFlowRuntime.__testing;
}

const t = runtime();
const clone = (value) => JSON.parse(JSON.stringify(value));

function prepared(raw = sample) {
    const data = t.normalizeDataset(clone(raw));
    const timeline = t.buildTimeline(data);
    const forecast = t.normalizeForecast(data.forecast, data.files.length);
    return { data, timeline, forecast };
}

const fileIndex = (suffix) => sample.files.findIndex((file) => file.path.endsWith(suffix));
const TOOLTIPS = fileIndex('tooltipsAndSelection.js');
const PROJECTION = fileIndex('datasetProjection.js');

test('the forecast block survives normalisation and is checked against the city', () => {
    const { forecast } = prepared();
    assert.equal(forecast.status, 'ready');
    assert.equal(forecast.storms, 5);
    assert.equal(forecast.byFile[TOOLTIPS].weather, 'storm');
    const bad = t.normalizeForecast({ status: 'ready', files: [{ file: 9999, weather: 'storm' }, { file: 0, weather: 'clear' }, { file: 1, weather: 'rain' }] }, 3);
    assert.deepEqual(bad.files.map((entry) => entry.file), [1], 'out-of-city indexes and clear skies are dropped');
    assert.equal(t.normalizeForecast(null, 3), null);
    assert.equal(t.normalizeForecast({ status: 'weird' }, 3).status, 'unavailable');
    assert.equal(t.normalizeDataset({ files: [], steps: [] }).forecast, null, 'a dataset without one has none');
});

test('every storm gets a cloud, rain and clouds are capped, nothing without a ready forecast', () => {
    const { forecast } = prepared();
    const cells = t.forecastCells(forecast);
    assert.deepEqual(cells.filter((cell) => cell.kind === 'storm').map((cell) => cell.index)[0], TOOLTIPS, 'storms in fix-rank order');
    assert.deepEqual(
        ['storm', 'rain', 'cloud'].map((kind) => cells.filter((cell) => cell.kind === kind).length),
        [5, 6, 5],
    );
    const many = { status: 'ready', files: Array.from({ length: 40 }, (_, i) => ({ file: i, weather: i % 2 ? 'rain' : 'cloud', rankChange: i })) };
    const capped = t.forecastCells(t.normalizeForecast(many, 40));
    assert.equal(capped.filter((cell) => cell.kind === 'rain').length, t.FORECAST_SKY.maxRain);
    assert.equal(capped.filter((cell) => cell.kind === 'cloud').length, t.FORECAST_SKY.maxClouds);
    assert.equal(t.forecastCells(t.normalizeForecast({ status: 'loading' }, 3)).length, 0);
});

test('a write on a storm building is a risky edit; a read or a write on rain is not', () => {
    const { timeline, forecast } = prepared();
    const risky = sample.forecast.riskyEdits.map((edit) => edit.seq);
    timeline.steps.forEach((step, index) => {
        const risk = t.riskyEditAt(timeline, index, forecast);
        assert.equal(!!risk, risky.includes(step.seq), `step ${step.seq} (${step.kind})`);
    });
    const first = t.riskyEditAt(timeline, timeline.steps.findIndex((step) => step.seq === 15), forecast);
    assert.equal(first.file, TOOLTIPS);
    assert.equal(first.entry.pFix, 0.46);
    assert.equal(t.riskyEditAt(timeline, 15, null), null);
});

test('the turn summary counts the storm files touched so far in the playhead\'s turn', () => {
    const { timeline, forecast } = prepared();
    const at = (seq) => t.turnStormSummary(timeline, timeline.steps.findIndex((step) => step.seq === seq), forecast);
    assert.deepEqual(JSON.parse(JSON.stringify(at(14))), { turn: 1, touched: 1, written: 0, text: 'This turn touched 1 storm file' });
    assert.equal(at(16).text, 'This turn touched 2 storm files (2 written)');
    assert.equal(at(23).touched, 3, 'by the end of the turn: the two edited plus the test it read');
    const last = sample.forecast.turns.find((turn) => turn.turn === 1);
    assert.equal(at(23).touched, last.stormFiles.length, 'the end of the turn agrees with the server\'s count');
    assert.equal(at(24).touched, 1, 'a new turn starts from zero');
    assert.equal(t.turnStormSummary(timeline, -1, forecast), null, 'before the first step there is no turn');
});

test('the risky-edit card and the controller line', () => {
    const { data, timeline, forecast } = prepared();
    const index = timeline.steps.findIndex((step) => step.seq === 16);
    const risk = t.riskyEditAt(timeline, index, forecast);
    const card = t.riskCardModel(data.files, risk, t.turnStormSummary(timeline, index, forecast));
    assert.equal(card.title, 'datasetProjection.js');
    assert.equal(card.subtitle, 'Risky edit: 38% bug-fix risk, 3 recent fixes');
    assert.equal(card.accentColor, '#facc15');
    assert.deepEqual(JSON.parse(JSON.stringify(card.rows.slice(0, 4))), [
        { label: 'Bug-fix risk', value: '38%' }, { label: 'Change risk', value: '64%' },
        { label: 'Fix rank', value: '#2' }, { label: 'This turn', value: '2 storms' },
    ]);
    assert.deepEqual(clone(card.rows.slice(4).map((row) => row.label)), ['Fixes 3w', 'Commits 3w', 'Churn 3w'], 'reasons by their short name');
    assert.ok(card.rows.every((row) => row.label.length <= 12), 'labels fit the card cell (12 characters)');
    assert.ok([card.title, card.subtitle].concat(card.rows.map((row) => row.label + row.value)).every((value) => /^[\x20-\x7e]*$/.test(value)), 'ASCII only: the MSDF font has no middle dot');
    assert.equal(risk.file, PROJECTION);

    const summary = t.turnStormSummary(timeline, index, forecast);
    assert.equal(t.forecastPanelLine(forecast, summary), 'Forecast: 5 storms  -  This turn touched 2 storm files (2 written)');
    assert.equal(t.forecastPanelLine(t.normalizeForecast({ status: 'loading', message: 'Reading the Git history...' }, 3), null), 'Forecast: Reading the Git history...');
    assert.match(t.forecastPanelLine(t.normalizeForecast({ status: 'unavailable', message: 'Only 4 commits.' }, 3), null), /unavailable: Only 4 commits/);
    assert.equal(t.forecastPanelLine(null, null), '', 'no forecast on the server: no line');
});

test('v2 reasons get short names and readable values', () => {
    const { data, timeline, forecast } = prepared();
    const index = timeline.steps.findIndex((step) => step.seq === 15);
    const risk = t.riskyEditAt(timeline, index, forecast);
    risk.entry.reasons = [
        { feature: 'fixDensity', label: 'share of its commits that were bug fixes', value: 0.42 },
        { feature: 'churnTrend', label: 'churn trend', value: 1.234 },
        { feature: 'isTest', label: 'is a test file', value: 0 },
    ];
    const rows = clone(t.riskCardModel(data.files, risk, null).rows.slice(4));
    assert.deepEqual(rows, [{ label: 'Fix share', value: '42%' }, { label: 'Churn trend', value: '1.2' }, { label: 'Test file', value: 'no' }]);
});

test('the clouds fly in their own band, between the UFO lane and the legends', () => {
    assert.ok(t.SKY.cloudLift > t.SKY.ufoLift && t.SKY.cloudLift < t.SKY.legendLift);
    // The tallest puff (a storm's biggest, squashed) stays inside the band.
    const half = t.FORECAST_SKY.maxRadius * t.FORECAST_SKY.stormBoost * 0.85 * 0.36 + 0.012 + t.FORECAST_SKY.bobMetres;
    assert.ok(t.SKY.cloudLift - half > t.SKY.ufoLift + 0.02, 'above a cruising saucer');
    assert.ok(t.SKY.cloudLift + half < t.SKY.legendLift, 'below the legend cards');
});

test('the Director treats a risky edit as an urgent close-up, only while the forecast shows', () => {
    const { data, timeline, forecast } = prepared();
    const index = timeline.steps.findIndex((step) => step.seq === 15);
    t.state.toggles.forecast = true;
    const storms = t.forecastStorms(forecast);
    const shot = t.directorShotForStep(timeline, index, data.files, data.mcpServers, storms);
    assert.equal(shot.kind, 'closeup');
    assert.equal(shot.priority, t.DIRECTOR.urgent);
    assert.equal(shot.key, 'building:' + TOOLTIPS);
    assert.equal(shot.risky, true);
    assert.match(shot.label, /^Risky edit → main agent writing tooltipsAndSelection\.js \(46% bug-fix risk\)$/);
    t.state.toggles.forecast = false;
    assert.equal(t.forecastStorms(forecast), null);
    const plain = t.directorShotForStep(timeline, index, data.files, data.mcpServers, t.forecastStorms(forecast));
    assert.ok(plain.priority < t.DIRECTOR.urgent, 'forecast off: an ordinary write');
    t.state.toggles.forecast = true;
});

test('the part is in the manifest and allocates nothing in its frame loop', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'manifest.json'), 'utf8'));
    assert.ok(manifest.parts.includes('forecastWeather.js'));
    const source = fs.readFileSync(path.join(runtimeDir, 'forecastWeather.js'), 'utf8').replace(/\r\n/g, '\n');
    const body = (name) => {
        const start = source.indexOf(`function ${name}(`);
        const end = source.indexOf('\n  }\n', start);
        return source.slice(start, end);
    };
    for (const name of ['tickForecastWeather', 'placeForecastClouds', 'placeForecastRain', 'paintForecastClouds']) {
        assert.doesNotMatch(body(name), /new |\[\]|\{\s*\}|\.map\(|\.filter\(|function \(/, `${name} allocates per frame`);
    }
});
