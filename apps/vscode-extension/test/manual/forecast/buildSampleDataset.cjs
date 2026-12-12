/**
 * Regenerates test/manual/forecast/sample-dataset.json, the Code Forecast
 * harness fixture: the real forecast of a Git repository (by default the one
 * this file is in), trimmed to a city that loads fast and stays readable.
 *
 *   npm run compile-tests
 *   node test/manual/forecast/buildSampleDataset.cjs [repository] [--full out.json] [--health-only]
 *
 * The trimmed sample keeps every storm and rain file, the next riskiest
 * files, and an even sample of the calm rest; ranks and top lists are
 * recomputed inside the sample, the probabilities and the back-test are the
 * real ones of the full run.
 *
 * --health-only recomputes the repository's forecast but only replaces the
 * sample's `health` block (#654), leaving the city as it is: the committed
 * city was built from a deeper history than a shallow clone can replay.
 */
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..', '..');
const { execFileSync } = require('node:child_process');
const { ForecastService } = require(path.join(projectRoot, 'out', 'core', 'forecast', 'forecastService.js'));
const { ForecastLogParser, forecastGitArgs } = require(path.join(projectRoot, 'out', 'core', 'forecast', 'forecastGitLog.js'));
const { attachCityClimate } = require(path.join(projectRoot, 'out', 'core', 'forecast', 'forecastClimate.js'));
const { findCoverageReport } = require(path.join(projectRoot, 'out', 'core', 'forecast', 'coverageFinder.js'));
const { readTestReferences } = require(path.join(projectRoot, 'out', 'core', 'forecast', 'testReferences.js'));

/** The sample's own city with a fresh climate (#988): the city stays, the climate is recomputed. */
function climateOnly(repository, target) {
    const git = (args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
    const parser = new ForecastLogParser();
    git(forecastGitArgs(5000)).split('\n').forEach((line) => parser.push(line));
    const commits = parser.finish();
    const tracked = new Set(git(['-c', 'core.quotePath=false', 'ls-files']).split('\n').filter(Boolean));
    const current = JSON.parse(fs.readFileSync(target, 'utf8'));
    current.files.forEach((file) => { delete file.climate; });
    const coverage = findCoverageReport([repository]);
    attachCityClimate(current, { commits, trackedFiles: tracked, coverage, coverageLabel: coverage ? path.relative(repository, coverage.report.file) : undefined, testReferences: readTestReferences(repository, tracked), externalRiskText: null });
    fs.writeFileSync(target, `${JSON.stringify(current)}\n`);
    const counts = {};
    current.climate.folders.forEach((folder) => { counts[folder.condition] = (counts[folder.condition] || 0) + 1; });
    console.log(`[forecast-sample] climate of ${current.files.length} files from ${commits.length} commits (tests: ${current.climate.tests.source}) -> ${target}`);
    console.log(JSON.stringify({ project: current.climate.project, folders: counts }, null, 1));
}

const KEEP_RISKY = 140;
const KEEP_CALM = 220;

function rank(files, key, rankKey) {
    files.slice().sort((a, b) => (b[key] - a[key]) || (a.path < b.path ? -1 : 1)).forEach((file, i) => { file[rankKey] = i + 1; });
}

function trim(dataset) {
    const files = dataset.files;
    const best = (file) => Math.min(file.rankChange, file.rankFix);
    const risky = files.filter((file) => file.weather === 'storm' || file.weather === 'rain' || best(file) <= KEEP_RISKY);
    const keep = new Set(risky.map((file) => file.path));
    const calm = files.filter((file) => !keep.has(file.path)).sort((a, b) => (a.path < b.path ? -1 : 1));
    const step = Math.max(1, Math.floor(calm.length / KEEP_CALM));
    calm.filter((_, i) => i % step === 0).slice(0, KEEP_CALM).forEach((file) => keep.add(file.path));
    const kept = files.filter((file) => keep.has(file.path)).map((file) => ({ ...file }));
    rank(kept, 'pChange', 'rankChange');
    rank(kept, 'pFix', 'rankFix');
    const top = (rankKey) => kept.slice().sort((a, b) => a[rankKey] - b[rankKey]).slice(0, 10).map((file) => file.path);
    return { ...dataset, files: kept, top: { change: top('rankChange'), fix: top('rankFix') }, sample: { of: files.length, kept: kept.length } };
}

async function main() {
    const args = process.argv.slice(2);
    const fullIndex = args.indexOf('--full');
    const fullOut = fullIndex >= 0 ? args.splice(fullIndex, 2)[1] : null;
    const healthIndex = args.indexOf('--health-only');
    const healthOnly = healthIndex >= 0 && args.splice(healthIndex, 1).length > 0;
    const climateIndex = args.indexOf('--climate-only');
    const climateOnlyMode = climateIndex >= 0 && args.splice(climateIndex, 1).length > 0;
    const repository = path.resolve(args[0] || projectRoot);
    if (climateOnlyMode) {
        climateOnly(repository, path.join(__dirname, 'sample-dataset.json'));
        return;
    }
    const service = new ForecastService({ root: repository, staticRoot: path.join(repository, '.no-analysis') });
    const dataset = await service.buildDataset();
    dataset.rootName = 'Code-XR';
    dataset.revision = 1;
    if (fullOut) { fs.writeFileSync(fullOut, JSON.stringify(dataset)); }
    const target = path.join(__dirname, 'sample-dataset.json');
    if (healthOnly) {
        const current = JSON.parse(fs.readFileSync(target, 'utf8'));
        fs.writeFileSync(target, `${JSON.stringify({ ...current, health: dataset.health })}\n`);
        console.log(`[forecast-sample] health of ${dataset.history.commits} commits (${dataset.health?.windows.length ?? 0} windows) -> ${target}`);
        return;
    }
    const sample = trim(dataset);
    fs.writeFileSync(target, `${JSON.stringify(sample)}\n`);
    console.log(`[forecast-sample] ${dataset.history.commits} commits, ${dataset.files.length} files -> ${sample.files.length} kept in ${target}`);
    console.log(JSON.stringify({ change: dataset.models?.change.backtest, fix: dataset.models?.fix.backtest }, null, 1));
}

main().catch((error) => { console.error(error); process.exit(1); });
