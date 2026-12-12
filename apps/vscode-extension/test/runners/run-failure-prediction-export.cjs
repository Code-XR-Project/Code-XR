/**
 * Failure-prediction experiment, step 1 (docs/forecast/failure-prediction.md):
 * mine the thirteen pinned repositories of the Code Forecast evaluation (#626)
 * exactly as the product does and write, per repository and horizon,
 *
 *   <out>/<repo>.<horizon>.samples.jsonl   one record per file per window (exportFailureSamples)
 *   <out>/<repo>.<horizon>.scores.jsonl    the TypeScript models' score for every test sample
 *   <out>/manifest.json                    repositories, pins, windows, folds
 *
 * The Python side (backend/src/failure_prediction/experiment.py) trains the
 * text and language models on the samples and compares them with these
 * scores on the same folds, so every model is judged on identical rows.
 *
 * Two training regimes are scored for the TypeScript models:
 *   rolling  the product's back-test: fold t trains on windows 0..t-1
 *   frozen   one fit on windows 0..t0-1 (t0 = first fold) scores all three folds,
 *            which is how the fine-tuned language model is trained (one run)
 *
 *   npm run compile-tests
 *   node test/runners/run-failure-prediction-export.cjs --out /tmp/fp-data [--only a,b] [--cache dir]
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (name) => require(path.join(projectRoot, 'out', 'core', 'forecast', name));

const { mineForecastHistory, samplesFor } = out('forecastMiner.js');
const { exportFailureSamples, FAILURE_SAMPLES_SCHEMA } = out('forecastSamples.js');
const { baselineScore, blendV2Learner, isForecastCodePath, logisticV1Learner, logisticV2FeaturesLearner, stumpsV2Learner, BACKTEST_FOLDS } = out('forecastBuilder.js');
const { REPOSITORIES, HORIZONS, ensureRepository, readHistory } = require('./run-forecast-eval.cjs');

const TARGETS = ['fix', 'change'];

function parseArgs(argv) {
    const options = { only: null, out: null, cache: process.env.FORECAST_EVAL_CACHE || path.join(os.homedir(), '.cache', 'codexr-forecast-eval') };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--only') { options.only = argv[++i].split(','); } else if (arg === '--out') { options.out = path.resolve(argv[++i]); } else if (arg === '--cache') { options.cache = path.resolve(argv[++i]); } else { throw new Error(`Unknown argument ${arg}`); }
    }
    if (!options.out) { throw new Error('--out <dir> is required'); }
    return options;
}

/** The back-test folds of a mining, exactly as backtestLearner picks them. */
function foldsOf(mining) {
    const k = mining.windows;
    const folds = [];
    for (let t = Math.max(2, k - 1 - BACKTEST_FOLDS); t <= k - 2; t += 1) { folds.push(t); }
    return folds;
}

function learners() {
    return [logisticV1Learner(), logisticV2FeaturesLearner(), stumpsV2Learner(), blendV2Learner()];
}

/** score lines for one target: {t, path, target, regime, model, score}. */
function scoreTarget(mining, target, folds, lines) {
    const range = (n) => Array.from({ length: n }, (_, w) => w);
    for (const t of folds) {
        const test = samplesFor(mining, [t], target);
        test.rows.forEach((row) => lines.push({ t, path: row.path, target, regime: 'any', model: 'naive', score: baselineScore(row, target) }));
    }
    for (const learner of learners()) {
        const frozenTrain = samplesFor(mining, range(folds[0]), target);
        const frozen = frozenTrain.y.some(Boolean) ? learner.fit(frozenTrain.rows, frozenTrain.y) : null;
        for (const t of folds) {
            const train = samplesFor(mining, range(t), target);
            const test = samplesFor(mining, [t], target);
            if (!train.rows.length || !test.rows.length || !train.y.some(Boolean)) { continue; }
            const rolling = learner.fit(train.rows, train.y);
            for (const row of test.rows) {
                lines.push({ t, path: row.path, target, regime: 'rolling', model: learner.id, score: round(rolling.predict(row)) });
                if (frozen) { lines.push({ t, path: row.path, target, regime: 'frozen', model: learner.id, score: round(frozen.predict(row)) }); }
            }
        }
    }
}

function round(value) {
    return Math.round(value * 1e9) / 1e9;
}

function writeJsonl(file, rows) {
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    fs.mkdirSync(options.out, { recursive: true });
    const manifest = { schema: FAILURE_SAMPLES_SCHEMA, folds: BACKTEST_FOLDS, horizons: HORIZONS.map((h) => h.id), fixLabels: 'subject-reverts', repositories: [] };
    const selected = REPOSITORIES.filter((repo) => !options.only || options.only.includes(repo.id));
    for (const repo of selected) {
        const started = Date.now();
        const dir = ensureRepository(repo, options.cache);
        const commits = await readHistory(dir, repo.sha);
        const entry = { id: repo.id, url: repo.url, sha: repo.sha, language: repo.language, role: repo.role, commits: commits.length, horizons: {} };
        for (const horizon of HORIZONS) {
            const mining = mineForecastHistory(commits, { include: isForecastCodePath, fixLabels: 'subject-reverts', ...horizon.miner });
            const folds = foldsOf(mining);
            const records = exportFailureSamples(commits, mining);
            writeJsonl(path.join(options.out, `${repo.id}.${horizon.id}.samples.jsonl`), records);
            const scores = [];
            TARGETS.forEach((target) => scoreTarget(mining, target, folds, scores));
            writeJsonl(path.join(options.out, `${repo.id}.${horizon.id}.scores.jsonl`), scores);
            entry.horizons[horizon.id] = { windows: mining.windows, windowSize: mining.windowSize, warmup: mining.warmup, folds, samples: records.length, fixCommits: mining.fixCommits };
        }
        manifest.repositories.push(entry);
        console.log(`[fp-export] ${repo.id}: ${commits.length} commits, ${entry.horizons.short.samples} short / ${entry.horizons.product.samples} product samples, ${((Date.now() - started) / 1000).toFixed(1)}s`);
    }
    fs.writeFileSync(path.join(options.out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

main().catch((error) => { console.error(error); process.exit(1); });
