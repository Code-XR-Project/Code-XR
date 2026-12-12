'use strict';

/**
 * Code Forecast v2 (#626, docs/forecast/README.md): the v2 fix labels, the
 * v2 features (and that they see nothing after the window boundary), the
 * boosted-stump model, the v1 + stumps blend, the per-project model choice
 * and what the dataset and the panel say about it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'forecast', ...parts));

const { isFixCommit, isFixMessage, forecastGitArgs } = out('forecastGitLog.js');
const { mineForecastHistory, planWindows, isTestPath } = out('forecastMiner.js');
const { fitStumps, predictStumps, stumpContributions, stumpBaseLogit, candidateThresholds, binOf } = out('forecastStumps.js');
const { sigmoid } = out('forecastModel.js');
const { buildForecastDataset, blendV2Learner, logisticV1Learner, selectModel, backtestLearner, SELECTION_MARGIN, FORECAST_DEFAULT_MODEL } = out('forecastBuilder.js');
const { FORECAST_FEATURES, FORECAST_FEATURES_V2 } = out('forecastModels.js');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const V2 = Object.fromEntries(FORECAST_FEATURES_V2.map((feature, index) => [feature.id, index]));

function commit(i, files, { author = `dev${i % 3}@x`, subject = `Work ${i}` } = {}) {
    return {
        hash: `c${i}`, time: 1_700_000_000 + i * 3600, author, subject,
        files: files.map((file) => ({ path: file, added: 5, deleted: 1, binary: false })), deleted: [],
    };
}

// ---- labels and git ----------------------------------------------------------

test('v2 fix labels add reverts to the subject keywords, and nothing from issue references alone', () => {
    for (const subject of ['Fix the crash', 'Revert "Add the panel"', 'revert: undo the cache', 'Rollback the parser change', 'fix(xr): label overlap']) {
        assert.equal(isFixCommit(subject), true, subject);
    }
    for (const subject of ['Add :has() selector, closes #20', 'Reverse the list order', 'Refactor the miner']) {
        assert.equal(isFixCommit(subject), false, subject);
    }
    assert.equal(isFixMessage('Revert "Add the panel"'), false, 'the v1 labels are unchanged');
});

test('the git command can be pinned to a revision', () => {
    const args = forecastGitArgs(100, 'abc123');
    assert.deepEqual(args.slice(-2), ['abc123', '--']);
    assert.ok(!forecastGitArgs(100).includes('--'), 'HEAD by default');
});

test('a fixed window size gives equal windows of that size, the rest as warm-up', () => {
    assert.deepEqual(planWindows(1000, { windowSize: 100 }), { windows: 9, windowSize: 100, warmup: 100 });
    assert.deepEqual(planWindows(5000, { windowSize: 100 }), { windows: 10, windowSize: 100, warmup: 4000 });
    assert.equal(planWindows(150, { windowSize: 100 }).windows, 0);
    assert.deepEqual(planWindows(952, {}), { windows: 10, windowSize: 86, warmup: 92 }, 'the product plan is unchanged');
});

test('test files are recognised by directory or file-name convention', () => {
    for (const file of ['test/a.js', 'src/__tests__/b.ts', 'pkg/foo_test.go', 'lib/foo.test.ts', 'tests/conftest.py', 'test_parser.py', 'src/FooSpec.scala'.replace('Spec', '.spec')]) {
        assert.equal(isTestPath(file), true, file);
    }
    for (const file of ['src/latest.ts', 'src/contest.py', 'src/attestation.go', 'lib/testimony.js']) {
        assert.equal(isTestPath(file), false, file);
    }
});

// ---- v2 features ---------------------------------------------------------------

/** 200 commits, windows of 20: a.ts and b.ts always change together; c.ts alone, by one author. */
function coupledHistory(count) {
    return Array.from({ length: count }, (_, i) => {
        if (i % 4 === 0) { return commit(i, ['src/a.ts', 'src/b.ts']); }
        if (i % 4 === 1) { return commit(i, ['lib/c.ts'], { author: 'solo@x', subject: i % 8 === 1 ? 'Fix c' : `Work ${i}` }); }
        if (i % 4 === 2) { return commit(i, ['src/d.ts', 'test/d.test.ts']); }
        return commit(i, ['src/e.ts']);
    });
}

test('v2 features: ownership, fix density, co-change, sibling activity, test flag, decayed recency', () => {
    const mining = mineForecastHistory(coupledHistory(200), { windowSize: 20 });
    const rows = mining.snapshots[mining.windows - 1];
    const row = (file) => rows.find((entry) => entry.path === file).rawV2;
    assert.equal(row('lib/c.ts').length, FORECAST_FEATURES_V2.length);
    assert.equal(row('lib/c.ts')[V2.ownership], 1, 'one author owns c.ts');
    assert.ok(row('src/a.ts')[V2.ownership] < 1);
    assert.ok(Math.abs(row('lib/c.ts')[V2.fixDensity] - 0.5) < 0.02, 'half of c.ts commits are fixes');
    assert.equal(row('src/a.ts')[V2.coChangeMax], 1, 'b.ts changed in the last window and always with a.ts');
    assert.equal(row('src/a.ts')[V2.coChangePartners], 1);
    assert.equal(row('lib/c.ts')[V2.coChangeMax], 0, 'c.ts changes alone');
    assert.ok(row('src/a.ts')[V2.dirActivity] > 0, 'its siblings changed in the last window');
    assert.equal(row('lib/c.ts')[V2.dirActivity], 0, 'alone in lib/');
    assert.equal(row('test/d.test.ts')[V2.isTest], 1);
    assert.equal(row('src/d.ts')[V2.isTest], 0);
    assert.ok(row('src/a.ts')[V2.recency] > 0 && row('src/a.ts')[V2.recency] < 20);
    // The v1 features are the first eleven, unchanged.
    rows.forEach((entry) => assert.deepEqual(entry.rawV2.slice(0, FORECAST_FEATURES.length), entry.raw));
});

test('no leakage: every feature at a window boundary is the same whether or not later history exists', () => {
    const full = mineForecastHistory(coupledHistory(200), { windowSize: 20 });
    const cut = mineForecastHistory(coupledHistory(160), { windowSize: 20 });
    assert.equal(full.warmup, cut.warmup, 'same boundaries');
    for (let t = 0; t < cut.windows; t += 1) {
        const strip = (rows) => rows.map((row) => ({ path: row.path, raw: row.raw, rawV2: row.rawV2, xV2: row.xV2 }));
        assert.deepEqual(strip(full.snapshots[t]), strip(cut.snapshots[t]), `window ${t}`);
    }
});

// ---- stumps ----------------------------------------------------------------------

test('stump thresholds: midpoints between distinct values, thinned to quantiles; bins by threshold', () => {
    assert.deepEqual(candidateThresholds([1, 1, 2, 4], 10), [1.5, 3]);
    assert.deepEqual(candidateThresholds([3, 3, 3], 10), []);
    const many = candidateThresholds(Array.from({ length: 1000 }, (_, i) => i), 8);
    assert.ok(many.length <= 8 && many.every((value, i) => i === 0 || value > many[i - 1]));
    assert.equal(binOf([1.5, 3], 1), 0);
    assert.equal(binOf([1.5, 3], 2), 1);
    assert.equal(binOf([1.5, 3], 9), 2);
});

test('the stump ensemble learns a threshold, ignores a constant feature, and is deterministic', () => {
    const rows = Array.from({ length: 400 }, (_, i) => [i % 20, 7, (i * 7) % 13]);
    const y = rows.map((row) => (row[0] >= 12 ? 1 : 0));
    const model = fitStumps(rows, y);
    assert.ok(model.stumps > 0);
    assert.ok(predictStumps(model, [18, 7, 3]) > 0.9);
    assert.ok(predictStumps(model, [2, 7, 3]) < 0.1);
    assert.ok(model.tables[1].every((value) => value === 0), 'a constant feature never splits');
    assert.deepEqual(fitStumps(rows, y), model, 'same data, same model');
    const x = [15, 7, 5];
    const logit = stumpContributions(model, x).reduce((sum, value) => sum + value, stumpBaseLogit(model));
    assert.ok(Math.abs(sigmoid(logit) - predictStumps(model, x)) < 1e-12, 'contributions add up to the prediction');
});

test('the v2 blend is additive: intercept plus contributions is its prediction', () => {
    const mining = mineForecastHistory(coupledHistory(200), { windowSize: 20 });
    const rows = mining.snapshots.slice(0, -1).flat();
    const y = rows.map((row, i) => (row.path.startsWith('src/a') || i % 5 === 0 ? 1 : 0));
    const model = blendV2Learner().fit(rows, y);
    assert.equal(model.id, 'blend-v2');
    assert.equal(model.features.length, FORECAST_FEATURES_V2.length);
    for (const row of rows.slice(0, 20)) {
        const total = model.contributions(row).reduce((sum, value) => sum + value, model.intercept);
        assert.ok(Math.abs(sigmoid(total) - model.predict(row)) < 1e-12);
    }
    assert.ok(model.logistic, 'the logistic half is kept for the dataset coefficients');
});

// ---- choice and dataset ------------------------------------------------------------

test('model choice: best back-test AUC, the default within the margin or when nothing was scored', () => {
    const bt = (auc) => ({ auc });
    assert.equal(FORECAST_DEFAULT_MODEL, 'blend-v2');
    assert.equal(selectModel([{ id: 'logistic-v1', backtest: bt(0.70) }, { id: 'blend-v2', backtest: bt(0.65) }]).id, 'logistic-v1');
    assert.equal(selectModel([{ id: 'logistic-v1', backtest: bt(0.65 + SELECTION_MARGIN / 2) }, { id: 'blend-v2', backtest: bt(0.65) }]).id, 'blend-v2');
    assert.match(selectModel([{ id: 'logistic-v1', backtest: bt(0.651) }, { id: 'blend-v2', backtest: bt(0.65) }]).reason, /^default: within/);
    assert.equal(selectModel([{ id: 'logistic-v1', backtest: bt(0.6) }, { id: 'blend-v2', backtest: bt(0.7) }]).id, 'blend-v2');
    assert.equal(selectModel([{ id: 'logistic-v1', backtest: bt(null) }, { id: 'blend-v2', backtest: null }]).id, 'blend-v2');
});

function busyHistory() {
    const calm = Array.from({ length: 30 }, (_, i) => `src/calm${i}.ts`);
    return Array.from({ length: 300 }, (_, i) => {
        const files = i % 4 !== 3 ? ['src/busy.ts'] : [];
        if (i % 10 === 0) { files.push(calm[(i / 10) % calm.length]); }
        if (i < 2) { files.push(...calm); }
        return commit(i, files, { subject: i % 6 === 0 ? 'Fix crash' : `Work ${i}` });
    });
}

test('the dataset names its model, the candidates and the labels, and keeps the v1 fields', () => {
    const dataset = buildForecastDataset({ commits: busyHistory(), rootName: 'demo', now: 5 });
    assert.equal(dataset.schemaVersion, 1);
    assert.equal(dataset.fixLabels, 'subject-reverts');
    assert.equal(dataset.features.length, FORECAST_FEATURES_V2.length);
    for (const target of ['change', 'fix']) {
        const summary = dataset.models[target];
        assert.ok(['logistic-v1', 'blend-v2'].includes(summary.model));
        assert.equal(typeof summary.modelLabel, 'string');
        assert.equal(typeof summary.selection, 'string');
        assert.deepEqual(summary.candidates.map((candidate) => candidate.id), ['logistic-v1', 'blend-v2']);
        const chosen = summary.candidates.find((candidate) => candidate.id === summary.model);
        assert.equal(chosen.auc, summary.backtest.auc, 'the back-test shown is the chosen model\'s');
        assert.deepEqual(Object.keys(summary.coefficients), FORECAST_FEATURES.map((feature) => feature.id), 'v1 coefficients, as before');
        assert.ok(Object.keys(summary.importance).length >= FORECAST_FEATURES.length);
    }
    const busy = dataset.files.find((file) => file.path === 'src/busy.ts');
    assert.equal(busy.rankChange, 1);
    assert.ok(busy.reasons.change.every((reason) => FORECAST_FEATURES_V2.some((feature) => feature.id === reason.feature)));
    assert.deepEqual(buildForecastDataset({ commits: busyHistory(), rootName: 'demo', now: 5 }), dataset, 'deterministic');
    const v1Only = buildForecastDataset({ commits: busyHistory(), rootName: 'demo', now: 5, candidates: ['logistic-v1'] });
    assert.equal(v1Only.models.change.model, 'logistic-v1');
    const v1 = backtestLearner(mineForecastHistory(busyHistory(), { include: (file) => file.endsWith('.ts') }), 'change', logisticV1Learner());
    assert.equal(v1Only.models.change.backtest.auc, v1.auc, 'the product back-test is the evaluation back-test');
    const subjectOnly = buildForecastDataset({ commits: busyHistory(), rootName: 'demo', now: 5, miner: { fixLabels: 'subject' } });
    assert.equal(subjectOnly.fixLabels, 'subject');
});

test('the panel says which model the forecast uses and the other one\'s back-test', () => {
    const sandbox = { console, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(readAssembledRuntime('forecast', 'forecastRuntime.js'), sandbox, { filename: 'forecastRuntime.js' });
    const { panelModel, normalizeDataset } = sandbox.CodeXRForecastRuntime.__testing;
    const dataset = buildForecastDataset({ commits: busyHistory(), rootName: 'demo', now: 5 });
    const model = panelModel(normalizeDataset(JSON.parse(JSON.stringify(dataset))), 'fix');
    assert.match(model.modelLine, /^Model: (logistic regression \(v1\)|logistic \+ boosted stumps \(v2\))\. AUC (\d\.\d\d|-), v[12] (\d\.\d\d|-)$/);
    assert.ok(model.modelLine.length <= 66, 'one line on the panel');
    const legacy = JSON.parse(JSON.stringify(dataset));
    for (const target of ['change', 'fix']) {
        delete legacy.models[target].model; delete legacy.models[target].modelLabel; delete legacy.models[target].candidates;
    }
    assert.equal(panelModel(normalizeDataset(legacy), 'fix').modelLine, 'Model: logistic regression (v1)', 'a dataset from before #626');
});
