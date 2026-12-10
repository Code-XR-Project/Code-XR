'use strict';

/**
 * Code Forecast core (docs/forecast/README.md, #618): the git log parser, the
 * window miner, the logistic regression, the ranking metrics, the dataset
 * builder and the service that writes the dataset the XR runtime draws.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'forecast', ...parts));

const { parseForecastLog, parseRenamePath, isFixMessage, forecastGitArgs } = out('forecastGitLog.js');
const { mineForecastHistory, planWindows, samplesFor, featuresAt } = out('forecastMiner.js');
const { fitLogistic, predictLogistic, contributions, sigmoid } = out('forecastModel.js');
const { precisionAtK, recallAtK, areaUnderCurve } = out('forecastMetrics.js');
const { buildForecastDataset, isForecastCodePath, weatherFor, MIN_FORECAST_WINDOWS } = out('forecastBuilder.js');
const { ForecastService, FORECAST_NO_GIT_MESSAGE } = out('forecastService.js');
const { FORECAST_FEATURES } = out('forecastModels.js');

const RS = '\x1e';
const US = '\x1f';
const commitLine = (hash, time, author, subject) => `${RS}${hash}${US}${time}${US}${author}${US}${subject}`;

/** A synthetic history: commit i touches the files `pick(i)` returns, with a fix subject when `fix(i)`. */
function history(count, pick, fix = () => false) {
    return Array.from({ length: count }, (_, i) => ({
        hash: `c${i}`,
        time: 1_700_000_000 + i * 3600,
        author: `dev${i % 3}@x`,
        subject: fix(i) ? `Fix crash ${i}` : `Work ${i}`,
        files: pick(i).map((file) => ({ path: file, added: 5, deleted: 1, binary: false })),
        deleted: [],
    }));
}

// ---- git log --------------------------------------------------------------

test('the log parser reads commits, numstat rows, renames, binaries and deletions', () => {
    const text = [
        commitLine('a1', '100', 'Ann@X', 'Add the city'),
        '',
        '10\t2\tsrc/a.ts',
        '-\t-\tmedia/logo.png',
        ' create mode 100644 src/a.ts',
        commitLine('b2', '200', 'bob@x', 'Fix the tooltip crash'),
        '',
        '3\t3\tsrc/{old => new}/b.ts',
        '1\t0\tlib/c.js => src/c.js',
        '0\t7\tsrc/gone.ts',
        ' delete mode 100644 src/gone.ts',
        ' rename src/{old => new}/b.ts (90%)',
    ].join('\n');
    const commits = parseForecastLog(text);
    assert.equal(commits.length, 2);
    assert.deepEqual(commits[0], {
        hash: 'a1', time: 100, author: 'ann@x', subject: 'Add the city', deleted: [],
        files: [
            { path: 'src/a.ts', added: 10, deleted: 2, binary: false },
            { path: 'media/logo.png', added: 0, deleted: 0, binary: true },
        ],
    });
    assert.deepEqual(commits[1].files.map((f) => [f.previousPath, f.path]), [['src/old/b.ts', 'src/new/b.ts'], ['lib/c.js', 'src/c.js'], [undefined, 'src/gone.ts']]);
    assert.deepEqual(commits[1].deleted, ['src/gone.ts']);
});

test('rename paths with empty brace sides join without double slashes', () => {
    assert.deepEqual(parseRenamePath('src/{ => core}/a.ts'), { path: 'src/core/a.ts', previousPath: 'src/a.ts' });
    assert.deepEqual(parseRenamePath('{src => apps/x/src}/a.ts'), { path: 'apps/x/src/a.ts', previousPath: 'src/a.ts' });
    assert.deepEqual(parseRenamePath('plain/path.ts'), { path: 'plain/path.ts' });
});

test('bug-fix commits are recognised by their message, and only those', () => {
    for (const subject of ['Fix the crash', 'fix(xr): label overlap', 'Fixes #12', 'hotfix', 'Bugfix in parser', 'Regression in the table']) {
        assert.equal(isFixMessage(subject), true, subject);
    }
    for (const subject of ['Add prefix support', 'Refactor the miner', 'Docs: suffixes', 'Debugger panel']) {
        assert.equal(isFixMessage(subject), false, subject);
    }
});

test('the git command reads oldest first, without merges, with renames and unquoted paths', () => {
    const args = forecastGitArgs(5000);
    for (const flag of ['log', '--no-merges', '--numstat', '--summary', '-M', '--reverse', '--max-count=5000']) {
        assert.ok(args.includes(flag), flag);
    }
    assert.ok(args.includes('core.quotePath=false'));
    assert.ok(args.some((arg) => arg.startsWith('diff.renameLimit=')));
});

// ---- miner ----------------------------------------------------------------

test('windows: equal commit counts, one window of warm-up, none for a short history', () => {
    assert.deepEqual(planWindows(952), { windows: 10, windowSize: 86, warmup: 92 });
    assert.deepEqual(planWindows(100), { windows: 5, windowSize: 16, warmup: 20 });
    assert.equal(planWindows(20).windows, 0);
});

test('features at the end of a window see only the past; the label is the next window', () => {
    // 6 windows of 15 (warm-up 15). hot.ts changes in every commit; cold.ts once at the start.
    const commits = history(105, (i) => (i === 0 ? ['src/hot.ts', 'src/cold.ts'] : ['src/hot.ts']), (i) => i % 5 === 0);
    const mining = mineForecastHistory(commits);
    assert.equal(mining.windows, 6);
    assert.equal(mining.snapshots.length, 6);
    const hot = mining.snapshots[2].find((row) => row.path === 'src/hot.ts');
    const cold = mining.snapshots[2].find((row) => row.path === 'src/cold.ts');
    const id = (name) => FORECAST_FEATURES.findIndex((f) => f.id === name);
    assert.equal(hot.raw[id('changesRecent')], 15);
    assert.equal(hot.raw[id('changes3w')], 45);
    assert.equal(hot.raw[id('fixesAll')], 12, 'fix commits up to the end of window 2 (commits 0..59, every 5th)');
    assert.equal(cold.raw[id('changesAll')], 1);
    assert.equal(cold.raw[id('idle')], 59, 'commits since its last change');
    assert.deepEqual(hot.x, hot.raw.map((v) => Math.log1p(v)));
    const { rows, y } = samplesFor(mining, [2], 'change');
    assert.deepEqual(rows.map((row) => row.path), ['src/cold.ts', 'src/hot.ts']);
    assert.deepEqual(y, [0, 1], 'only hot.ts changes in window 3');
});

test('a rename carries the history to the new path; a deletion takes the file out', () => {
    const commits = history(80, (i) => (i < 40 ? ['lib/a.ts', 'lib/b.ts'] : ['src/a.ts']));
    commits[40].files = [{ path: 'src/a.ts', previousPath: 'lib/a.ts', added: 0, deleted: 0, binary: false }];
    commits[41].deleted = ['lib/b.ts'];
    const mining = mineForecastHistory(commits);
    const last = mining.snapshots[mining.windows - 1];
    assert.deepEqual(last.map((row) => row.path), ['src/a.ts']);
    const changesAll = FORECAST_FEATURES.findIndex((f) => f.id === 'changesAll');
    assert.equal(last[0].raw[changesAll], 80, 'all 80 commits, under both names');
});

test('a bulk commit (mass move, reformat) applies its renames and counts nothing', () => {
    const many = Array.from({ length: 150 }, (_, i) => `src/f${i}.ts`);
    const commits = history(80, (i) => (i === 30 ? many : ['src/f1.ts']));
    const mining = mineForecastHistory(commits);
    assert.equal(mining.bulkCommits, 1);
    const row = mining.snapshots.at(-1).find((r) => r.path === 'src/f2.ts');
    const changesAll = FORECAST_FEATURES.findIndex((f) => f.id === 'changesAll');
    assert.equal(row.raw[changesAll], 0);
    assert.deepEqual(featuresAt(row.state, mining.windows - 1, 79).length, FORECAST_FEATURES.length);
});

// ---- model ----------------------------------------------------------------

test('the logistic regression learns a separable signal and is deterministic', () => {
    // y = 1 when x0 > 0.5, x1 is noise; deterministic pseudo-noise.
    const rows = [];
    const y = [];
    for (let i = 0; i < 400; i += 1) {
        const x0 = (i * 37 % 100) / 100;
        const x1 = (i * 53 % 97) / 97;
        rows.push([x0, x1]);
        y.push(x0 > 0.5 ? 1 : 0);
    }
    const model = fitLogistic(rows, y);
    assert.ok(model.weights[0] > 2, `strong positive weight on the signal (${model.weights[0]})`);
    assert.ok(Math.abs(model.weights[1]) < 0.5 * model.weights[0], 'little weight on the noise');
    assert.ok(predictLogistic(model, [0.9, 0.5]) > 0.8);
    assert.ok(predictLogistic(model, [0.1, 0.5]) < 0.2);
    assert.deepEqual(fitLogistic(rows, y), model, 'same data, same coefficients');
    const parts = contributions(model, [0.9, 0.5]);
    assert.ok(Math.abs(sigmoid(parts[0] + parts[1] + model.intercept) - predictLogistic(model, [0.9, 0.5])) < 1e-12, 'contributions add up to the logit');
});

test('L2 shrinks the weights and a constant feature gets none', () => {
    const rows = Array.from({ length: 200 }, (_, i) => [i % 2, 3]);
    const y = rows.map(([a]) => a);
    const loose = fitLogistic(rows, y, { lambda: 0 });
    const tight = fitLogistic(rows, y, { lambda: 500 });
    assert.ok(Math.abs(tight.weights[0]) < Math.abs(loose.weights[0]));
    assert.equal(loose.weights[1], 0);
});

// ---- metrics --------------------------------------------------------------

test('precision and recall at k, and the AUC with ties', () => {
    const items = [
        { id: 'a', score: 0.9, label: 1 },
        { id: 'b', score: 0.8, label: 0 },
        { id: 'c', score: 0.7, label: 1 },
        { id: 'd', score: 0.1, label: 0 },
    ];
    assert.equal(precisionAtK(items, 2), 0.5);
    assert.equal(recallAtK(items, 1), 0.5);
    assert.equal(areaUnderCurve(items), 0.75);
    assert.equal(areaUnderCurve([{ id: 'a', score: 1, label: 1 }, { id: 'b', score: 1, label: 0 }]), 0.5, 'a tie is a coin flip');
    assert.equal(areaUnderCurve([{ id: 'a', score: 1, label: 1 }]), null, 'one class only: undefined');
    assert.equal(recallAtK([{ id: 'a', score: 1, label: 0 }], 10), 0);
});

// ---- builder --------------------------------------------------------------

test('a short history gives a clear message instead of a forecast', () => {
    const dataset = buildForecastDataset({ commits: history(30, () => ['src/a.ts']), rootName: 'demo' });
    assert.equal(dataset.status, 'insufficient-history');
    assert.match(dataset.message, /needs more history: 30 commit\(s\) found/);
    assert.equal(dataset.files.length, 0);
    assert.equal(dataset.models, null);
    assert.equal(MIN_FORECAST_WINDOWS, 4);
});

test('the dataset ranks a file that keeps changing first, back-tests honestly and explains itself', () => {
    // busy.ts changes in most commits, each calm file once in 300 commits.
    const calm = Array.from({ length: 30 }, (_, i) => `src/calm${i}.ts`);
    const commits = history(300, (i) => {
        const files = i % 4 !== 3 ? ['src/busy.ts'] : [];
        if (i % 10 === 0) { files.push(calm[(i / 10) % calm.length]); }
        if (i < 2) { files.push(...calm); }
        return files;
    }, (i) => i % 6 === 0);
    commits.forEach((commit) => commit.files.push({ path: 'README.md', added: 1, deleted: 0, binary: false }));
    const metrics = new Map([['busy.ts', { loc: 400, complexity: 12 }]]);
    const dataset = buildForecastDataset({ commits, rootName: 'demo', scopePrefix: 'src', metrics, lineCounts: new Map([['calm0.ts', 33]]), now: 5, head: 'abc' });
    assert.equal(dataset.status, 'ready');
    assert.equal(dataset.files.length, 31, 'README.md is not a source file; the scope prefix is stripped');
    assert.ok(dataset.files.every((file) => !file.path.startsWith('src/')));
    const busy = dataset.files.find((file) => file.path === 'busy.ts');
    assert.equal(busy.rankChange, 1);
    assert.equal(busy.loc, 400);
    assert.equal(busy.complexity, 12);
    assert.equal(dataset.files.find((file) => file.path === 'calm0.ts').loc, 33, 'line counts when there is no analysis');
    assert.equal(dataset.top.change[0], 'busy.ts');
    assert.ok(busy.reasons.change.length > 0 && busy.reasons.change.every((reason) => reason.contribution > 0));
    const bt = dataset.models.change.backtest;
    assert.equal(bt.folds, 3);
    assert.ok(bt.auc > 0.5, `the back-test beats chance (${bt.auc})`);
    assert.ok(bt.precisionAt10 >= 0 && bt.precisionAt10 <= 1);
    assert.equal(dataset.history.head, 'abc');
    assert.equal(dataset.metricsSource, 'analysis');
    assert.deepEqual(buildForecastDataset({ commits, rootName: 'demo', scopePrefix: 'src', metrics, now: 5, head: 'abc', lineCounts: new Map([['calm0.ts', 33]]) }), dataset, 'deterministic');
});

test('weather follows the probabilities relative to the project base rates', () => {
    const context = { meanChange: 0.2, meanFix: 0.05, fileCount: 100 };
    assert.equal(weatherFor({ pChange: 0.9, pFix: 0.3, rankChange: 1, rankFix: 1 }, context), 'storm');
    assert.equal(weatherFor({ pChange: 0.9, pFix: 0.3, rankChange: 1, rankFix: 11 }, context), 'rain', 'a storm is a top-10 fix risk');
    assert.equal(weatherFor({ pChange: 0.25, pFix: 0.01, rankChange: 40, rankFix: 50 }, context), 'cloud');
    assert.equal(weatherFor({ pChange: 0.05, pFix: 0.01, rankChange: 90, rankFix: 90 }, context), 'clear');
    assert.equal(isForecastCodePath('src/a.min.js'), false);
    assert.equal(isForecastCodePath('src/A.TS'), true);
    assert.equal(isForecastCodePath('Makefile'), false);
});

// ---- service --------------------------------------------------------------

function fakeGit(commits, files) {
    const log = [];
    for (const commit of commits) {
        log.push(commitLine(commit.hash, String(commit.time), commit.author, commit.subject), '');
        for (const file of commit.files) { log.push(`${file.added}\t${file.deleted}\t${file.path}`); }
    }
    return {
        calls: [],
        async lines(cwd, args, onLine) {
            this.calls.push(args.join(' '));
            if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') { onLine(cwd); return; }
            if (args[0] === 'rev-parse') { onLine('headsha'); return; }
            if (args.includes('log')) { log.forEach(onLine); return; }
            if (args.includes('ls-files')) { files.forEach(onLine); return; }
            throw new Error(`unexpected git ${args.join(' ')}`);
        },
    };
}

test('the service writes the dataset under the static root and publishes the entity', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forecast-root-'));
    const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'forecast-static-'));
    fs.writeFileSync(path.join(root, 'a.ts'), 'one\ntwo\nthree\n');
    const commits = history(120, (i) => (i % 2 ? ['a.ts'] : ['b.ts']), (i) => i % 7 === 0);
    const git = fakeGit(commits, ['a.ts', 'b.ts']);
    const service = new ForecastService({ root, staticRoot, git, now: () => 42 });
    const seen = [];
    service.onEntity((entity) => seen.push(entity.status));
    const entity = await service.run();
    assert.deepEqual(seen, ['loading', 'ready']);
    assert.equal(entity.datasetUrl, '/forecast/forecast-1.json');
    const dataset = JSON.parse(fs.readFileSync(path.join(staticRoot, 'forecast', 'forecast-1.json'), 'utf8'));
    assert.equal(dataset.status, 'ready');
    assert.equal(dataset.revision, 1);
    assert.equal(dataset.files.find((file) => file.path === 'a.ts').loc, 3);
    assert.ok(fs.existsSync(path.join(staticRoot, 'forecast', 'forecast.json')), 'a stable name for agents');
    assert.equal((await service.run()).revision, 2, 'a recompute is a new revision');
    service.dispose();
});

test('without Git the service reports why instead of a forecast', async () => {
    const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'forecast-static-'));
    const git = { async lines() { throw new Error('fatal: not a git repository'); } };
    const service = new ForecastService({ root: staticRoot, staticRoot, git });
    const entity = await service.run();
    assert.equal(entity.status, 'error');
    assert.equal(entity.message, FORECAST_NO_GIT_MESSAGE);
    assert.equal(entity.datasetUrl, null);
});
