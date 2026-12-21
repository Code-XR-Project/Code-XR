'use strict';

/**
 * Learned failure prediction (epic #1033, docs/forecast/failure-prediction.md):
 * the leak-free sample export (#1035), the predictions contract and its merge
 * into a forecast (#1038), the training job's pure parts (#1037) and the
 * panel's fine-tuned view.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const repositoryRoot = path.resolve(projectRoot, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'forecast', ...parts));

const { mineForecastHistory, samplesFor } = out('forecastMiner.js');
const { exportFailureSamples, windowEnd } = out('forecastSamples.js');
const { buildForecastDataset } = out('forecastBuilder.js');
const { planFailureJob, parseFailurePredictions, mergeFailurePredictions, learnedRiskFor, commitsSinceHead, samplesToJsonl } = out('forecastLearned.js');
const { FAILURE_PREDICTOR_PACKAGES, FAILURE_BASE_MODEL, pipInstallArgs, parseTrainerLine, failureProjectFolder, venvPython, isModelReady } = out('failurePredictorJob.js');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const FILES = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'lib/d.py', 'lib/e.py', 'test/a.test.ts'];

function history(count) {
    const commits = [];
    for (let i = 0; i < count; i += 1) {
        const touched = [FILES[i % FILES.length], FILES[(i * 7 + 3) % FILES.length]];
        const subject = i % 5 === 0 ? `Fix crash number ${i}` : `Add feature ${i}`;
        commits.push({
            hash: `c${i}`, time: 1_700_000_000 + i * 3600, author: `dev${i % 3}@x`, subject,
            files: Array.from(new Set(touched)).map((file) => ({ path: file, added: 3 + (i % 4), deleted: 1, binary: false })), deleted: [],
        });
    }
    return commits;
}

const include = (file) => /\.(ts|py)$/.test(file);

// ---- the sample export (#1035) --------------------------------------------------

test('every exported record reads only commits up to its window boundary', () => {
    const full = history(400);
    const fullMining = mineForecastHistory(full, { include, windowSize: 30 });
    const fullRecords = exportFailureSamples(full, fullMining);
    // Cut the history right after window 4 closes. The cut history has its own (shorter) warm-up,
    // but with windows of 30 its boundaries fall on the same commits; from the full mining's
    // window 2 on, the 3-window features cover the same commits in both.
    const cut = windowEnd(fullMining, 4) + 1;
    const partial = full.slice(0, cut);
    const partialMining = mineForecastHistory(partial, { include, windowSize: 30 });
    const fullByKey = new Map(fullRecords.map((record) => [`${record.end}|${record.path}`, record]));
    let compared = 0;
    for (const record of exportFailureSamples(partial, partialMining)) {
        const twin = fullByKey.get(`${record.end}|${record.path}`);
        if (!twin) { continue; }
        assert.deepEqual(record.history, twin.history, `history of ${record.path} at ${record.end}`);
        assert.ok(record.history.every((touch) => touch.age >= 0), 'no touch after the boundary');
        if (twin.t >= 2) {
            assert.deepEqual(record.x, twin.x, `features of ${record.path} at ${record.end}`);
        }
        compared += 1;
    }
    assert.ok(compared > 20, `compared ${compared} records`);
});

test('the exported labels are exactly the ones the product trains on', () => {
    const commits = history(300);
    const mining = mineForecastHistory(commits, { include, windowSize: 30 });
    const records = exportFailureSamples(commits, mining);
    for (const t of [0, 3, mining.windows - 2]) {
        const fix = samplesFor(mining, [t], 'fix');
        const change = samplesFor(mining, [t], 'change');
        const mine = records.filter((record) => record.t === t);
        assert.deepEqual(mine.map((record) => record.yFix), fix.y);
        assert.deepEqual(mine.map((record) => record.yChange), change.y);
    }
    const present = records.filter((record) => record.t === mining.windows - 1);
    assert.ok(present.length > 0 && present.every((record) => record.yFix === null && record.yChange === null), 'the present has no labels yet');
    const sample = records.find((record) => record.history.length > 1);
    assert.ok(sample.history[0].age <= sample.history[1].age, 'newest first');
    assert.ok(sample.history.some((touch) => touch.fix === /fix/i.test(touch.subject)));
});

test('a job uses windows of 100 commits when the history allows it, else says why', () => {
    const planned = planFailureJob(history(900), { include, head: 'c899', scopePrefix: '' });
    assert.equal(planned.job.windowSize, 100);
    assert.deepEqual(planned.job.folds, [planned.job.windows - 4, planned.job.windows - 3, planned.job.windows - 2]);
    assert.ok(samplesToJsonl(planned.records).split('\n').filter(Boolean).every((line) => JSON.parse(line).path));
    const short = planFailureJob(history(300), { include, head: null, scopePrefix: '' });
    assert.ok(short.job, 'falls back to the product windows');
    assert.match(planFailureJob(history(40), { include, head: null, scopePrefix: '' }).error, /needs more history/);
});

// ---- predictions contract and merge (#1038) -------------------------------------

function dataset() {
    return buildForecastDataset({ commits: history(400), rootName: 'demo', scopePrefix: 'src', knowledge: false, now: 0 });
}

function predictionsFile() {
    return {
        schema: 1,
        model: { id: 'lm-lora', label: 'SmolLM2 + LoRA', base: 'smollm2', adapter: 'abc', examples: 900, epochs: 1, seconds: 60, trainedAt: 1 },
        head: 'c390',
        scopePrefix: '',
        windowSize: 100,
        backtest: { folds: [6, 7, 8], model: { fix: { p10: 0.5, r10: 0.2, auc: 0.8, ap: 0.4 }, change: { p10: 0.9, r10: 0.1, auc: 0.7, ap: 0.6 } }, naive: { fix: { p10: 0.4, r10: 0.1, auc: 0.7, ap: 0.3 }, change: { p10: 0.8, r10: 0.1, auc: 0.6, ap: 0.5 } } },
        files: [
            { path: 'src/a.ts', pFix: 0.9, pChange: 0.2 },
            { path: 'src/b.ts', pFix: 0.1, pChange: 0.8 },
            { path: 'lib/d.py', pFix: 0.5, pChange: 0.5 },
            { path: 'src/gone.ts', pFix: 0.99, pChange: 0.99 },
        ],
    };
}

test('the predictions file is validated before use', () => {
    assert.equal(parseFailurePredictions('not json'), null);
    assert.equal(parseFailurePredictions(JSON.stringify({ ...predictionsFile(), schema: 2 })), null);
    const parsed = parseFailurePredictions(JSON.stringify({ ...predictionsFile(), files: [{ path: 'x', pFix: 'high' }, { path: 'src/a.ts', pFix: 0.2, pChange: 0.1 }] }));
    assert.equal(parsed.files.length, 1, 'malformed entries are dropped');
});

test('learned predictions join the forecast by path and leave its own model untouched', () => {
    const before = dataset();
    const merged = mergeFailurePredictions(before, parseFailurePredictions(JSON.stringify(predictionsFile())), { scopePrefix: 'src', commitsSince: 10 });
    assert.deepEqual(merged.files.map((file) => [file.path, file.pFix, file.rankFix, file.weather]), before.files.map((file) => [file.path, file.pFix, file.rankFix, file.weather]));
    const a = merged.files.find((file) => file.path === 'a.ts');
    const b = merged.files.find((file) => file.path === 'b.ts');
    assert.deepEqual(a.learned, { pFix: 0.9, pChange: 0.2, rankFix: 1, rankChange: 2 });
    assert.equal(b.learned.rankChange, 1);
    assert.equal(merged.learned.files, 2, 'lib/ is outside the analysed folder and gone.ts is not in the city');
    assert.deepEqual(merged.learned.top.fix, ['a.ts', 'b.ts']);
    assert.equal(merged.learned.backtest.fix.auc, 0.8);
    assert.equal(merged.learned.backtest.naive.change.averagePrecision, 0.5);
    assert.equal(merged.learned.commitsSince, 10);
    assert.equal(before.learned, undefined, 'the input is not mutated');
});

test('one accessor gives every consumer the same risk of a file', () => {
    const merged = mergeFailurePredictions(dataset(), parseFailurePredictions(JSON.stringify(predictionsFile())), { scopePrefix: 'src' });
    assert.deepEqual(learnedRiskFor(merged, 'a.ts'), { pFix: 0.9, pChange: 0.2, source: 'lm-lora' });
    const c = merged.files.find((file) => file.path === 'c.ts');
    assert.deepEqual(learnedRiskFor(merged, 'c.ts'), { pFix: c.pFix, pChange: c.pChange, source: 'forecast' });
    assert.equal(learnedRiskFor(merged, 'nope.ts'), null);
    assert.equal(learnedRiskFor(null, 'a.ts'), null);
});

test('commitsSinceHead counts the commits after the trained one', () => {
    const commits = history(10);
    assert.equal(commitsSinceHead(commits, 'c7'), 2);
    assert.equal(commitsSinceHead(commits, 'c9'), 0);
    assert.equal(commitsSinceHead(commits, 'zzz'), null);
});

// ---- the training job (#1037) ----------------------------------------------------

test('the ML packages are pinned in one place and installed CPU-only on Linux', () => {
    const requirements = fs.readFileSync(path.join(repositoryRoot, 'backend', 'requirements-ml.txt'), 'utf8')
        .split(/\r?\n/).map((line) => line.replace(/#.*$/, '').trim()).filter(Boolean);
    assert.deepEqual(requirements, [...FAILURE_PREDICTOR_PACKAGES], 'backend/requirements-ml.txt and failurePredictorJob.ts agree');
    assert.ok(pipInstallArgs('linux').includes('https://download.pytorch.org/whl/cpu'));
    assert.ok(!pipInstallArgs('win32').includes('--extra-index-url'));
    assert.ok(!pipInstallArgs('darwin').includes('--extra-index-url'));
    assert.match(venvPython('/h', 'win32'), /Scripts[\\/]python\.exe$/);
    assert.match(venvPython('/h', 'linux'), /bin[\\/]python$/);
});

test('each repository gets its own folder, whatever the path spelling', () => {
    assert.equal(failureProjectFolder('/home', '/work/Repo'), failureProjectFolder('/home', '/work/repo/'));
    assert.notEqual(failureProjectFolder('/home', '/work/a'), failureProjectFolder('/home', '/work/b'));
});

test('the base model is pinned file by file and a tampered file is not ready', () => {
    assert.ok(FAILURE_BASE_MODEL.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256)));
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-model-'));
    try {
        assert.equal(isModelReady(folder), false);
        fs.writeFileSync(path.join(folder, 'config.json'), '{}');
        assert.equal(isModelReady(folder), false);
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
});

test('trainer progress lines become a fraction of the whole job', () => {
    const line = JSON.stringify({ event: 'progress', phase: 'final', step: 2, steps: 3, message: '[lm] step 50/100 loss 0.5' });
    const progress = parseTrainerLine(line, 3);
    assert.equal(progress.phase, 'final');
    assert.ok(Math.abs(progress.fraction - 0.5) < 1e-9);
    assert.equal(progress.message, 'Fine-tuning: step 50 of 100');
    assert.equal(parseTrainerLine('Loading weights', 3), null);
});

// ---- the panel ----------------------------------------------------------------------

function loadRuntime() {
    const vm = require('node:vm');
    const sandbox = { console, window: {}, document: { querySelector: () => null, addEventListener() {}, createElement: () => ({ setAttribute() {}, appendChild() {}, addEventListener() {} }) } };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    installCommonRuntime?.(sandbox);
    vm.runInContext(readAssembledRuntime('forecast', 'forecastRuntime.js'), sandbox);
    return sandbox.CodeXRForecastRuntime.__testing;
}

test('the panel lists the fine-tuned model with its own back-test, and a forecast without one is unchanged', () => {
    const { normalizeDataset, panelModel, learnedPanelModel, tooltipModel } = loadRuntime();
    const merged = mergeFailurePredictions(dataset(), parseFailurePredictions(JSON.stringify(predictionsFile())), { scopePrefix: 'src', commitsSince: 0 });
    const view = normalizeDataset(JSON.parse(JSON.stringify(merged)));
    const learned = learnedPanelModel(view, 'fix');
    assert.deepEqual(learned.rows.map((row) => row.path), ['a.ts', 'b.ts']);
    assert.equal(learned.metrics[1].value, '0.80  (naive 0.70)');
    assert.equal(learned.modelLine, 'Model: smollm2 + LoRA');
    const hybrid = JSON.parse(JSON.stringify(merged));
    hybrid.learned.model.kind = 'hybrid';
    assert.equal(learnedPanelModel(normalizeDataset(hybrid), 'fix').modelLine, 'Model: smollm2 + LoRA + process features');
    assert.match(learned.trained, /at the current commit\. Retrain/);
    const weaker = JSON.parse(JSON.stringify(view));
    weaker.learned.backtest.fix.averagePrecision = 0.1;
    weaker.learned.commitsSince = 1;
    assert.match(learnedPanelModel(weaker, 'fix').trained, /1 commit ago\. Ranks below the naive baseline here: prefer Forecast v2\.$/);
    assert.match(learned.subtitle, /next ~100 commits \(fine-tuned\)$/, 'the horizon is the job\'s window, not the forecast\'s');
    const plain = normalizeDataset(JSON.parse(JSON.stringify(dataset())));
    assert.equal(plain.learned, null);
    assert.deepEqual(learnedPanelModel(plain, 'fix'), panelModel(plain, 'fix'), 'no learned model: the usual panel');
    const card = tooltipModel(view.files.find((file) => file.path === 'a.ts'), view.files.length, 'fix');
    assert.ok(card.rows.some((row) => row.label === 'Fine-tuned' && row.value.startsWith('90%')));
    const calm = tooltipModel(plain.files[0], plain.files.length, 'fix');
    assert.ok(!calm.rows.some((row) => row.label === 'Fine-tuned'));
});
