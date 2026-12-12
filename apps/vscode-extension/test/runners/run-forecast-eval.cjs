/**
 * Code Forecast evaluation harness (#626, docs/forecast/README.md):
 * the same rolling-origin back-test the product runs, over a fixed list of
 * public repositories pinned at fixed commits, for the naive baseline, the v1
 * logistic regression, the v2 model (v1 logistic + boosted stumps on the v2
 * features) and two ablations (logistic on the v2 features, stumps alone). Writes Markdown + JSON.
 *
 *   npm run forecast:eval                       # compiles, then regenerates docs/forecast/eval/
 *   node test/runners/run-forecast-eval.cjs [--eval-only] [--only a,b] [--out dir] [--cache dir]
 *
 * The development repositories (the ones v2 was designed on) are listed in
 * the tables but never in a mean; --eval-only leaves them out. Clones are full (no --depth:
 * the history is the data) and bare, cached outside the repository in
 * ~/.cache/codexr-forecast-eval (or FORECAST_EVAL_CACHE / --cache). Needs
 * network only the first time, or when a pin is not in the cache yet.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..', '..');
const repositoryRoot = path.resolve(projectRoot, '..', '..');
const out = (name) => require(path.join(projectRoot, 'out', 'core', 'forecast', name));

const { ForecastLogParser, forecastGitArgs } = out('forecastGitLog.js');
const { mineForecastHistory } = out('forecastMiner.js');
const { backtestLearner, blendV2Learner, isForecastCodePath, logisticV1Learner, logisticV2FeaturesLearner, stumpsV2Learner, BACKTEST_FOLDS } = out('forecastBuilder.js');
const { FORECAST_MAX_COMMITS } = out('forecastService.js');

/**
 * The evaluation set, pinned on 2026-12-10 to the default branch heads of
 * that day. Five languages, 1.5k-10k non-merge commits; histories longer than
 * the product cap (5,000) are read the way the product reads them: the
 * newest 5,000.
 */
const REPOSITORIES = [
    { id: 'excalidraw', url: 'https://github.com/excalidraw/excalidraw', sha: '02fbf77ded170d9405ca7c4b94f30c4652d8278a', language: 'TypeScript', role: 'eval' },
    { id: 'axios', url: 'https://github.com/axios/axios', sha: '26fd9fd43a0c8690341a4254abcd60649c27e9c2', language: 'JavaScript', role: 'eval' },
    { id: 'fastify', url: 'https://github.com/fastify/fastify', sha: '7beeccfb44f6608aeb21e307e29acbb2a80c8504', language: 'JavaScript', role: 'eval' },
    { id: 'flask', url: 'https://github.com/pallets/flask', sha: '49943b5a94413a530761350f04e896f76e8d620e', language: 'Python', role: 'eval' },
    { id: 'requests', url: 'https://github.com/psf/requests', sha: '76dfda3dbbe33933fa68700320ad889a3b97aa6a', language: 'Python', role: 'eval' },
    { id: 'gin', url: 'https://github.com/gin-gonic/gin', sha: 'eb4d4b52e5a0cf794e915ac2a62f0b0e3c631fa8', language: 'Go', role: 'eval' },
    { id: 'gson', url: 'https://github.com/google/gson', sha: 'b222bd63834fe33649c621ecf25b8b1d1f9b0640', language: 'Java', role: 'eval' },
    { id: 'commons-lang', url: 'https://github.com/apache/commons-lang', sha: '30975d5750c33b38b6bf19d7c2d129360416fff5', language: 'Java', role: 'eval' },
    // Development set: v2 was designed and its settings chosen looking at these only.
    { id: 'code-xr', url: 'https://github.com/Code-XR-Project/Code-XR', sha: 'e86c25f3f412256922f6aaca4e128112f6dde7b1', language: 'TypeScript', role: 'dev' },
    { id: 'jsoup', url: 'https://github.com/jhy/jsoup', sha: 'd90d57521d931db7bf7ee464a4c0a1a9293db088', language: 'Java', role: 'dev' },
    { id: 'cobra', url: 'https://github.com/spf13/cobra', sha: 'adbc8813901bba65827259daa8e22ff94ec1f30e', language: 'Go', role: 'dev' },
    { id: 'httpx', url: 'https://github.com/encode/httpx', sha: 'e347fb5e93b91f7cf63a575f595f33db8d90fe20', language: 'Python', role: 'dev' },
    { id: 'ripgrep', url: 'https://github.com/BurntSushi/ripgrep', sha: '3e85c6c148fdce38a99ceeb9d2780dc7b03b4a4f', language: 'Rust', role: 'dev' },
];

const MODELS = [
    { id: 'naive', label: 'Naive' },
    { id: 'logistic-v1', label: 'v1 logistic' },
    { id: 'logistic-v2-features', label: 'Logistic, v2 features' },
    { id: 'stumps-v2', label: 'Stumps alone' },
    { id: 'blend-v2', label: 'v2 blend' },
];

function parseArgs(argv) {
    const options = { dev: true, only: null, out: path.join(repositoryRoot, 'docs', 'forecast', 'eval'), cache: process.env.FORECAST_EVAL_CACHE || path.join(os.homedir(), '.cache', 'codexr-forecast-eval') };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--eval-only') { options.dev = false; } else if (arg === '--only') { options.only = argv[++i].split(','); } else if (arg === '--out') { options.out = path.resolve(argv[++i]); } else if (arg === '--cache') { options.cache = path.resolve(argv[++i]); } else { throw new Error(`Unknown argument ${arg}`); }
    }
    return options;
}

function git(args, cwd) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr };
}

/** A full bare clone holding the pinned commit (fetched once, then read offline). */
function ensureRepository(repo, cache) {
    const dir = path.join(cache, `${repo.url.replace(/^https:\/\/github\.com\//, '').replace('/', '_')}.git`);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(cache, { recursive: true });
        console.log(`[forecast-eval] cloning ${repo.url} (full history, bare)`);
        const cloned = git(['clone', '--quiet', '--bare', repo.url, dir], cache);
        if (!cloned.ok) { throw new Error(`clone of ${repo.url} failed: ${cloned.stderr}`); }
    }
    if (!git(['cat-file', '-e', `${repo.sha}^{commit}`], dir).ok) {
        console.log(`[forecast-eval] fetching ${repo.id} for ${repo.sha.slice(0, 10)}`);
        git(['fetch', '--quiet', 'origin', repo.sha], dir);
        if (!git(['cat-file', '-e', `${repo.sha}^{commit}`], dir).ok) { throw new Error(`${repo.id}: pinned commit ${repo.sha} not found`); }
    }
    if (git(['rev-parse', '--is-shallow-repository'], dir).stdout.trim() === 'true') {
        throw new Error(`${repo.id}: ${dir} is shallow; delete it and run again`);
    }
    return dir;
}

function readHistory(dir, sha) {
    return new Promise((resolve, reject) => {
        const parser = new ForecastLogParser();
        const child = spawn('git', forecastGitArgs(FORECAST_MAX_COMMITS, sha), { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
        let rest = '';
        let stderr = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            const lines = (rest + chunk).split('\n');
            rest = lines.pop();
            lines.forEach((line) => parser.push(line));
        });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', (code) => {
            if (code !== 0) { reject(new Error(`git log failed (${code}): ${stderr}`)); return; }
            if (rest) { parser.push(rest); }
            resolve(parser.finish());
        });
    });
}

function learnersFor() {
    return [logisticV1Learner(), logisticV2FeaturesLearner(), stumpsV2Learner(), blendV2Learner()];
}

/** Every model's back-test on one target, plus the naive baseline (the same folds and labels for all). */
function evaluateTarget(mining, target) {
    const results = {};
    let shared = null;
    for (const learner of learnersFor()) {
        const bt = backtestLearner(mining, target, learner);
        if (!bt) { continue; }
        shared = shared || { folds: bt.folds, samples: bt.samples, positives: bt.positives, baseRate: bt.baseRate };
        results.naive = results.naive || { precisionAt10: bt.baseline.precisionAt10, recallAt10: bt.baseline.recallAt10, auc: bt.baseline.auc };
        results[learner.id] = { precisionAt10: bt.precisionAt10, recallAt10: bt.recallAt10, auc: bt.auc };
    }
    return shared ? { ...shared, models: results } : null;
}

async function evaluateRepository(repo, cache) {
    const started = Date.now();
    const dir = ensureRepository(repo, cache);
    const commits = await readHistory(dir, repo.sha);
    const read = Date.now();
    const result = { id: repo.id, url: repo.url, sha: repo.sha, language: repo.language, role: repo.role, commits: commits.length };
    for (const horizon of HORIZONS) {
        const entry = {};
        for (const fixLabels of ['subject-reverts', 'subject']) {
            const mining = mineForecastHistory(commits, { include: isForecastCodePath, fixLabels, ...horizon.miner });
            const last = mining.snapshots[mining.windows - 1] || [];
            Object.assign(entry, { windows: mining.windows, windowSize: mining.windowSize, files: last.length });
            Object.assign(result, { authors: mining.authors, bulkCommits: mining.bulkCommits });
            result[fixLabels === 'subject' ? 'fixCommits_subject' : 'fixCommits_v2'] = mining.fixCommits;
            if (fixLabels === 'subject-reverts') {
                entry.change = evaluateTarget(mining, 'change');
                entry.fix = evaluateTarget(mining, 'fix');
            } else {
                entry.fixSubject = evaluateTarget(mining, 'fix');
            }
        }
        result[horizon.id] = entry;
    }
    console.log(`[forecast-eval] ${repo.id}: ${commits.length} commits, ${result.product.files} files, git ${((read - started) / 1000).toFixed(1)}s, models ${((Date.now() - read) / 1000).toFixed(1)}s`);
    return result;
}

const METRICS = ['precisionAt10', 'recallAt10', 'auc'];
/**
 * Two horizons: the product's (the history read, cut into 10 equal windows,
 * so a window is up to ~450 commits on a long history) and a short one of
 * 100 commits, where "will it change" is far from a given.
 */
const HORIZONS = [
    { id: 'product', label: 'product horizon (10 equal windows)', miner: {} },
    { id: 'short', label: 'short horizon (windows of 100 commits)', miner: { windowSize: 100 } },
];
const KEYS = ['change', 'fix', 'fixSubject'];

function summarise(results, key) {
    const rows = results.filter((entry) => entry[key]);
    const mean = {};
    for (const model of MODELS) {
        mean[model.id] = {};
        for (const metric of METRICS) {
            const values = rows.map((entry) => entry[key].models[model.id]?.[metric]).filter((value) => typeof value === 'number');
            mean[model.id][metric] = values.length ? round(values.reduce((a, b) => a + b, 0) / values.length, 4) : null;
        }
    }
    const baseRates = rows.map((entry) => entry[key].baseRate);
    const wins = {};
    for (const [a, b] of [['blend-v2', 'logistic-v1'], ['blend-v2', 'naive'], ['logistic-v1', 'naive']]) {
        wins[`${a} vs ${b}`] = Object.fromEntries(METRICS.filter((metric) => metric !== 'recallAt10').map((metric) => {
            let win = 0; let tie = 0; let loss = 0;
            for (const entry of rows) {
                const x = entry[key].models[a]?.[metric]; const y = entry[key].models[b]?.[metric];
                if (typeof x !== 'number' || typeof y !== 'number') { continue; }
                if (Math.abs(x - y) < 1e-9) { tie += 1; } else if (x > y) { win += 1; } else { loss += 1; }
            }
            return [metric, { win, tie, loss }];
        }));
    }
    return { repositories: rows.length, baseRate: round(baseRates.reduce((a, b) => a + b, 0) / Math.max(1, baseRates.length), 4), mean, wins };
}

function round(value, digits) {
    const scale = 10 ** digits;
    return Math.round(value * scale) / scale;
}

const f = (value, digits = 3) => (typeof value === 'number' ? value.toFixed(digits) : '-');

function table(results, key, summary) {
    const header = ['Repository', 'Lang', 'Base rate', ...MODELS.map((model) => `${model.label} P@10 / R@10 / AUC`)];
    const lines = [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`];
    for (const entry of results.filter((item) => item[key])) {
        const cells = MODELS.map((model) => {
            const m = entry[key].models[model.id] || {};
            return `${f(m.precisionAt10, 2)} / ${f(m.recallAt10, 3)} / ${f(m.auc)}`;
        });
        lines.push(`| ${entry.id}${entry.role === 'dev' ? ' (dev)' : ''} | ${entry.language} | ${f(entry[key].baseRate)} | ${cells.join(' | ')} |`);
    }
    if (summary) {
        const cells = MODELS.map((model) => {
            const m = summary.mean[model.id];
            return `**${f(m.precisionAt10, 2)} / ${f(m.recallAt10, 3)} / ${f(m.auc)}**`;
        });
        lines.push(`| **Mean (${summary.repositories} eval repos)** | | ${f(summary.baseRate)} | ${cells.join(' | ')} |`);
    }
    return lines.join('\n');
}

function winsLine(summary) {
    return Object.entries(summary.wins).map(([pair, metrics]) => `- ${pair}: ${Object.entries(metrics).map(([metric, w]) => `${metric === 'auc' ? 'AUC' : 'P@10'} ${w.win} wins, ${w.tie} ties, ${w.loss} losses`).join('; ')}`).join('\n');
}

/** The rows of one horizon, shaped like a repository entry with change / fix / fixSubject on top. */
function project(repositories, horizon) {
    return repositories.map((entry) => ({ ...entry, ...entry[horizon] }));
}

function markdown(report) {
    const evalRows = report.repositories.filter((entry) => entry.role === 'eval');
    const devRows = report.repositories.filter((entry) => entry.role === 'dev');
    const all = [...evalRows, ...devRows];
    const sections = [];
    for (const horizon of HORIZONS) {
        const rows = project(all, horizon.id);
        const summary = report.summary[horizon.id];
        sections.push(
            `## ${horizon.label[0].toUpperCase()}${horizon.label.slice(1)}`,
            '',
            '### Change: will the file change in the next window?',
            '',
            table(rows, 'change', summary.change),
            '',
            winsLine(summary.change),
            '',
            '### Bug fix: will a fix commit touch the file in the next window? (v2 labels: subject keywords plus reverts)',
            '',
            table(rows, 'fix', summary.fix),
            '',
            winsLine(summary.fix),
            '',
            '### Bug fix with the v1 labels (subject keywords only)',
            '',
            table(rows, 'fixSubject', summary.fixSubject),
            '',
            winsLine(summary.fixSubject),
            '',
        );
    }
    const history = ['| Repository | Lang | Pinned commit | Commits read | Windows x size (product / short) | Files (last window) | Authors | Fix commits (v2 / v1 labels) | Bulk commits |', '|---|---|---|---|---|---|---|---|---|'];
    for (const entry of all) {
        history.push(`| [${entry.id}](${entry.url})${entry.role === 'dev' ? ' (dev)' : ''} | ${entry.language} | \`${entry.sha.slice(0, 10)}\` | ${entry.commits} | ${entry.product.windows} x ${entry.product.windowSize} / ${entry.short.windows} x ${entry.short.windowSize} | ${entry.product.files} | ${entry.authors} | ${entry.fixCommits_v2} / ${entry.fixCommits_subject} | ${entry.bulkCommits} |`);
    }
    return [
        '# Code Forecast evaluation',
        '',
        `Generated by \`npm run forecast:eval\` (apps/vscode-extension/test/runners/run-forecast-eval.cjs). Protocol: rolling origin, last ${BACKTEST_FOLDS} windows held out, `
        + `metrics averaged over the folds, then over the repositories (macro mean). P@10 and R@10 are precision and recall of the top 10 files of each held-out window; AUC ranks every file. `
        + 'Mean rows cover the evaluation repositories only; the development repositories (dev) are where v2 was designed and are listed for reference.',
        '',
        '## Repositories',
        '',
        history.join('\n'),
        '',
        ...sections,
    ].join('\n');
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const started = Date.now();
    const selected = REPOSITORIES.filter((repo) => (options.only ? options.only.includes(repo.id) : (repo.role === 'eval' || options.dev)));
    const repositories = [];
    for (const repo of selected) {
        repositories.push(await evaluateRepository(repo, options.cache));
    }
    const evalRows = repositories.filter((entry) => entry.role === 'eval');
    const report = {
        protocol: { folds: BACKTEST_FOLDS, topK: 10, maxCommits: FORECAST_MAX_COMMITS, horizons: HORIZONS, fixLabels: { fix: 'subject-reverts', fixSubject: 'subject' } },
        repositories,
        summary: Object.fromEntries(HORIZONS.map((horizon) => [horizon.id, Object.fromEntries(KEYS.map((key) => [key, summarise(project(evalRows, horizon.id), key)]))])),
    };
    fs.mkdirSync(options.out, { recursive: true });
    fs.writeFileSync(path.join(options.out, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);
    fs.writeFileSync(path.join(options.out, 'results.md'), markdown(report));
    console.log(`[forecast-eval] ${repositories.length} repositories in ${((Date.now() - started) / 1000).toFixed(0)}s -> ${options.out}`);
    console.log(markdown(report).split('\n').filter((line) => line.startsWith('| **Mean') || line.startsWith('#')).join('\n'));
}

if (require.main === module) {
    main().catch((error) => { console.error(error); process.exit(1); });
}

// The failure-prediction export (run-failure-prediction-export.cjs) reads the same pinned repositories the same way.
module.exports = { REPOSITORIES, HORIZONS, ensureRepository, readHistory };
