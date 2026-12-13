'use strict';

/**
 * City climate (#988, docs/forecast/climate.md): coverage readers, test
 * evidence from the history, the swappable risk source and the fusion into
 * one sky per district. Synthetic inputs, deterministic.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', ...parts));

const { parseLcov, parseCobertura, parseJacoco, parseIstanbul, parseCoverageReport } = out('forecast', 'coverageParsers.js');
const { findCoverageReport } = out('forecast', 'coverageFinder.js');
const { testStem, sourceStems, testStemsOf, testCoChange, historyTestScore, matchCoverage, testEvidence, referencedStems, projectTestShare } = out('forecast', 'testEvidence.js');
const { forecastRiskSource, externalRiskSource, chooseRiskSource } = out('forecast', 'riskSources.js');
const { buildCityClimate, climateCondition, fileStorm, fileFog, fileSun } = out('forecast', 'cityClimate.js');
const { attachCityClimate } = out('forecast', 'forecastClimate.js');
const { EXTERNAL_RISK_FILE } = out('forecast', 'climateModels.js');
const { buildForecastDataset } = out('forecast', 'forecastBuilder.js');

// ---- Coverage readers ---------------------------------------------------------

test('LCOV: LF/LH per record, DA rows when they are missing', () => {
    const text = [
        'TN:', 'SF:/repo/src/a.ts', 'DA:1,1', 'DA:2,0', 'LF:10', 'LH:8', 'end_of_record',
        'SF:src/b.ts', 'DA:1,3', 'DA:2,0', 'DA:3,1', 'DA:4,0', 'end_of_record',
        'SF:empty.ts', 'end_of_record',
    ].join('\n');
    assert.deepEqual(parseLcov(text), [
        { path: '/repo/src/a.ts', covered: 8, total: 10 },
        { path: 'src/b.ts', covered: 2, total: 4 },
    ]);
});

test('Cobertura: lines per class, summed per file, methods not counted twice, sources returned', () => {
    const xml = `<?xml version="1.0"?>
<coverage line-rate="0.5"><sources><source>/repo/pkg</source></sources><packages><package name="pkg"><classes>
  <class name="A" filename="mod/a.py" line-rate="0.5"><methods><method name="f"><lines><line number="1" hits="1"/></lines></method></methods>
    <lines><line number="1" hits="1"/><line number="2" hits="0"/></lines></class>
  <class name="A2" filename="mod/a.py"><lines><line number="9" hits="4"/></lines></class>
  <class name="B" filename="mod/b.py" line-rate="0.25"/>
</classes></package></packages></coverage>`;
    const parsed = parseCobertura(xml);
    assert.deepEqual(parsed.sources, ['/repo/pkg']);
    assert.deepEqual(parsed.entries, [
        { path: 'mod/a.py', covered: 2, total: 3 },
        { path: 'mod/b.py', covered: 25, total: 100 },
    ]);
    assert.equal(parseCoverageReport('coverage.xml', xml).format, 'cobertura');
});

test('JaCoCo: LINE counter per source file under its package path', () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd"><report name="demo">
<package name="com/acme"><class name="com/acme/Foo"/><sourcefile name="Foo.java"><counter type="INSTRUCTION" missed="9" covered="1"/><counter type="LINE" missed="1" covered="3"/></sourcefile></package></report>`;
    assert.deepEqual(parseJacoco(xml), [{ path: 'com/acme/Foo.java', covered: 3, total: 4 }]);
    assert.equal(parseCoverageReport('jacoco.xml', xml).format, 'jacoco');
});

test('Istanbul: statements of coverage-final.json, lines of coverage-summary.json', () => {
    const final = JSON.stringify({ '/repo/src/a.js': { path: '/repo/src/a.js', s: { 0: 1, 1: 0, 2: 5, 3: 0 }, statementMap: {} } });
    assert.deepEqual(parseIstanbul(final), { entries: [{ path: '/repo/src/a.js', covered: 2, total: 4 }], format: 'istanbul' });
    const summary = JSON.stringify({ total: { lines: { total: 9, covered: 9 } }, '/repo/src/b.js': { lines: { total: 20, covered: 15 } } });
    assert.deepEqual(parseIstanbul(summary), { entries: [{ path: '/repo/src/b.js', covered: 15, total: 20 }], format: 'istanbul-summary' });
    assert.equal(parseIstanbul('{not json'), null);
    assert.equal(parseCoverageReport('notes.txt', 'hello'), null);
});

test('reports are matched to the city by their longest unambiguous suffix', () => {
    const files = ['src/a.ts', 'src/x/index.ts', 'src/y/index.ts', 'lib/util.py'];
    const matched = matchCoverage([
        { path: '/home/me/repo/src/a.ts', covered: 3, total: 4 },
        { path: 'C:\\work\\repo\\src\\x\\index.ts', covered: 1, total: 2 },
        { path: 'index.ts', covered: 1, total: 1 },
        { path: 'util.py', covered: 1, total: 1 },
        { path: 'pkg/lib/util.py', covered: 5, total: 10 },
    ], files);
    assert.deepEqual(Object.fromEntries(matched), {
        'src/a.ts': { covered: 3, total: 4 },
        'src/x/index.ts': { covered: 1, total: 2 },
        'lib/util.py': { covered: 5, total: 10 },
    });
});

test('the finder takes the newest readable report and returns its roots', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-climate-'));
    try {
        fs.mkdirSync(path.join(dir, 'coverage'));
        fs.writeFileSync(path.join(dir, 'coverage', 'lcov.info'), 'SF:src/a.ts\nLF:4\nLH:4\nend_of_record\n');
        fs.writeFileSync(path.join(dir, 'coverage.xml'), 'garbage');
        const old = Date.now() / 1000 - 3600;
        fs.utimesSync(path.join(dir, 'coverage', 'lcov.info'), old, old);
        const found = findCoverageReport([dir]);
        assert.equal(found.report.format, 'lcov', 'the newer but unreadable coverage.xml is skipped');
        assert.ok(found.roots.includes(path.resolve(dir)));
        assert.equal(findCoverageReport([path.join(dir, 'missing')]), null);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ---- Test evidence from the history --------------------------------------------

test('test files are paired with the source file they are named after', () => {
    assert.equal(testStem('src/foo.test.ts'), 'foo');
    assert.equal(testStem('tests/test_parser.py'), 'parser');
    assert.equal(testStem('src/test/java/com/acme/FooTest.java'), 'foo');
    assert.equal(testStem('pkg/store_test.go'), 'store');
    assert.equal(testStem('spec/widget.spec.js'), 'widget');
    assert.deepEqual(sourceStems('src/parser/index.ts'), ['index', 'parser']);
    const stems = testStemsOf(['src/foo.test.ts', 'src/foo.ts', 'tests/test_bar.py']);
    assert.deepEqual(Array.from(stems).sort(), ['bar', 'foo']);
});

function commit(i, files) {
    return { hash: `c${i}`, time: 1_700_000_000 + i * 3600, author: 'a@x', name: 'A', subject: `w ${i}`, deleted: [], files: files.map((file) => ({ path: file, added: 2, deleted: 1, binary: false })) };
}

test('test co-change counts commits that also touched a test, ignoring bulk commits', () => {
    const bulk = Array.from({ length: 80 }, (_, i) => `gen/f${i}.ts`).concat(['src/a.ts', 'src/a.test.ts']);
    const counts = testCoChange([commit(1, ['src/a.ts', 'src/a.test.ts']), commit(2, ['src/a.ts']), commit(3, ['src/b.ts']), commit(4, bulk)]);
    assert.deepEqual(counts.get('src/a.ts'), { commits: 2, withTests: 1 });
    assert.deepEqual(counts.get('src/b.ts'), { commits: 1, withTests: 0 });
    assert.equal(counts.has('src/a.test.ts'), false, 'tests are not production files');
    assert.deepEqual(historyTestScore(true, { commits: 10, withTests: 4 }), { score: 1, source: 'history', pairedTest: true, testCoChange: 0.4, commits: 10 });
    assert.deepEqual(historyTestScore(false, { commits: 10, withTests: 4 }), { score: 0.25, source: 'history', pairedTest: false, testCoChange: 0.4, commits: 10 }, 'co-change alone never makes sunshine');
    assert.deepEqual(historyTestScore(false, { commits: 10, withTests: 4 }, { referenced: true }), { score: 1, source: 'history', pairedTest: false, referencedByTest: true, testCoChange: 0.4, commits: 10 });
    assert.deepEqual(historyTestScore(true, { commits: 1, withTests: 0 }), { score: 0.775, source: 'history', pairedTest: true, commits: 1 });
    // Where nearly every commit touches a test, co-change is graded against the project's own share.
    assert.equal(historyTestScore(true, { commits: 10, withTests: 5 }, { projectShare: 1 }).score, 0.775);
    assert.equal(projectTestShare([commit(1, ['a.ts', 'a.test.ts']), commit(2, ['b.ts'])]), 0.5);
});

test('a test names the files it imports, requires or reads by path', () => {
    const stems = referencedStems([
        "import { parse } from '../src/parser';",
        "const store = require('./lib/store.js');",
        "const fixture = path.join(root, 'data', 'sample-dataset.json');",
        'from mypkg.engine import Engine',
        'import com.acme.Widget;',
        "assert.equal(name, 'hello world');",
    ].join('\n'));
    for (const stem of ['parser', 'store', 'sample-dataset', 'engine', 'widget']) { assert.ok(stems.has(stem), stem); }
    assert.equal(stems.has('hello world'), false);
});

test('test evidence prefers a coverage report and leaves test files out', () => {
    const files = ['src/a.ts', 'src/a.test.ts', 'src/b.ts'];
    const coverage = { report: { format: 'lcov', file: 'lcov.info', modifiedAt: 1, entries: [{ path: 'src/a.ts', covered: 9, total: 10 }] }, roots: [] };
    const withReport = testEvidence({ files, commits: [], coverage });
    assert.equal(withReport.source, 'coverage');
    assert.equal(withReport.byFile.get('src/a.ts').coverage, 0.9);
    assert.equal(withReport.byFile.get('src/b.ts').coverage, 0, 'a file the report never loaded has no coverage');
    assert.equal(withReport.byFile.get('src/a.test.ts'), null);
    const fromHistory = testEvidence({ files, commits: [commit(1, ['src/a.ts', 'src/a.test.ts'])], trackedFiles: files });
    assert.equal(fromHistory.source, 'history');
    assert.equal(fromHistory.byFile.get('src/a.ts').pairedTest, true);
    assert.equal(fromHistory.byFile.get('src/b.ts').pairedTest, false);
    const referenced = testEvidence({ files, commits: [], trackedFiles: files, testReferences: new Set(['b']) });
    assert.equal(referenced.byFile.get('src/b.ts').referencedByTest, true);
});

// ---- Risk sources -----------------------------------------------------------

const RISK_FILES = [
    { path: 'src/a.ts', pFix: 0.4, reasons: { fix: [{ label: 'bug-fix commits ever', value: 7 }] } },
    { path: 'src/b.ts', pFix: 0.05 },
];

test('the forecast is the default risk source, with its reasons', () => {
    const source = forecastRiskSource(RISK_FILES);
    assert.equal(source.info.id, 'forecast-fix');
    assert.deepEqual(source.risk.get('src/a.ts'), { p: 0.4, reasons: ['7 bug-fix commits ever'] });
});

test('an external predictions file replaces the forecast for the files it names', () => {
    const text = JSON.stringify({ schemaVersion: 1, model: 'fine-tuned v1', files: [{ path: './src/B.ts', pFailure: 0.9, reasons: ['touched by 3 reverted commits'] }, { path: 'gone.ts', pFailure: 0.5 }, { path: 'src/a.ts', pFailure: 7 }] });
    const chosen = chooseRiskSource(RISK_FILES, text);
    assert.equal(chosen.info.id, 'external');
    assert.equal(chosen.info.label, 'fine-tuned v1');
    assert.equal(chosen.info.path, EXTERNAL_RISK_FILE);
    assert.equal(chosen.info.files, 1);
    assert.deepEqual(chosen.risk.get('src/b.ts'), { p: 0.9, reasons: ['touched by 3 reverted commits'] });
    assert.equal(chosen.risk.get('src/a.ts').p, 0.4, 'an invalid or missing entry keeps the forecast');
});

test('an unusable predictions file falls back to the forecast and says why', () => {
    for (const [text, why] of [['{oops', /not valid JSON/], [JSON.stringify({ files: [] }), /schemaVersion/], [JSON.stringify({ schemaVersion: 1, files: [{ path: 'x.ts', pFailure: 0.2 }] }), /none of the city's files/]]) {
        const chosen = chooseRiskSource(RISK_FILES, text);
        assert.equal(chosen.info.id, 'forecast-fix');
        assert.match(chosen.info.rejected, why);
    }
    assert.equal('rejected' in externalRiskSource(JSON.stringify({ schemaVersion: 1, model: 'm', files: [{ path: 'src/a.ts', pFailure: 0.1 }] }), ['src/a.ts']), false);
    assert.equal(chooseRiskSource(RISK_FILES, null).info.rejected, undefined);
});

// ---- The fusion ------------------------------------------------------------

test('conditions: storms win, fog joins them, sunshine needs calm', () => {
    assert.equal(climateCondition(0.9, 0.9, 0), 'storm-fog');
    assert.equal(climateCondition(0.6, 0.1, 1), 'storm');
    assert.equal(climateCondition(0.1, 0.5, 1), 'fog');
    assert.equal(climateCondition(0.1, 0.1, 0.8), 'sun');
    assert.equal(climateCondition(0.3, 0.1, 0.8), 'fair', 'no sunshine under a gathering storm');
    assert.equal(climateCondition(0, 0, 0.2), 'fair');
    assert.ok(fileStorm(0.5, 1, 0.1) >= 0.6);
    assert.ok(fileStorm(0.5, 20, 0.1) <= 0.5, 'outside the top ten a file is never a full storm');
    assert.equal(fileStorm(0.1, 1, 0.1), 0);
    assert.equal(fileFog({ main: 0, orphaned: true, activeOwners: 0 }, false), 1);
    assert.equal(fileFog({ main: 0, orphaned: false, activeOwners: 1 }, false), 0.75);
    assert.equal(fileFog({ main: 0, orphaned: false, activeOwners: 1 }, true), 0, 'a solo project is not foggy for having one author');
    assert.equal(fileFog({ main: 0, orphaned: false, activeOwners: 3 }, false), 0);
    assert.equal(fileSun({ score: 0.9, source: 'coverage' }), 1);
    assert.equal(fileSun({ score: 0.3, source: 'coverage' }), 0);
    assert.equal(fileSun(null), 0);
});

/**
 * Four districts: risky/ (the two storm files), lonely/ (one person knows
 * it), tested/ (high coverage), plain/ (nothing stands out), and dark/
 * (risky AND known by one person).
 */
function cityInput(overrides = {}) {
    const files = [];
    const add = (folder, count, risk, owners, coverage) => {
        for (let i = 0; i < count; i += 1) {
            files.push({ path: `${folder}/f${i}.ts`, loc: 100, risk, owners, coverage });
        }
    };
    add('risky', 2, 0.6, 3, 0.5);
    add('lonely', 4, 0.04, 1, 0.5);
    add('tested', 4, 0.04, 3, 0.95);
    add('plain', 8, 0.04, 2, 0.5);
    add('dark', 2, 0.55, 1, 0.1);
    files.push({ path: 'tested/f0.test.ts', loc: 50, risk: 0.01, owners: 3, coverage: null });
    const risk = new Map(files.map((file) => [file.path, { p: file.risk, reasons: [] }]));
    const tests = new Map(files.map((file) => [file.path, file.coverage === null ? null : { score: file.coverage, source: 'coverage', coverage: file.coverage }]));
    return {
        files: files.map((file) => ({ path: file.path, loc: file.loc, knowledge: { main: file.owners === 1 ? 1 : 0, orphaned: false, activeOwners: file.owners } })),
        risk: { info: { id: 'forecast-fix', label: 'Code Forecast bug-fix risk', files: files.length }, risk },
        tests,
        testsInfo: { source: 'coverage', label: 'LCOV coverage report', report: 'coverage/lcov.info', files: 0 },
        authors: { initials: ['A.L.', 'B.D.', 'C.M.'], active: 3 },
        ...overrides,
    };
}

test('each district gets the sky of what stands out in it, with reasons', () => {
    const { climate, files } = buildCityClimate(cityInput());
    const byPath = Object.fromEntries(climate.folders.map((folder) => [folder.path, folder]));
    assert.equal(byPath.risky.condition, 'storm');
    assert.match(byPath.risky.reasons[0], /^Storm: .*x the average failure risk, 2 storm files$/);
    assert.equal(byPath.lonely.condition, 'fog');
    assert.match(byPath.lonely.reasons[0], /^Fog: 4 of 4 files known by one person \(B\.D\.\)$/);
    assert.equal(byPath.tested.condition, 'sun');
    assert.match(byPath.tested.reasons[0], /^Sun: 95% line coverage$/);
    assert.equal(byPath.plain.condition, 'fair');
    assert.deepEqual(byPath.plain.reasons, ['Fair: no signal stands out from the rest of the project']);
    assert.equal(byPath.dark.condition, 'storm-fog');
    assert.equal(byPath.tested.files, 5, 'test files count as files of the district');
    assert.equal(files.get('tested/f0.test.ts').isTest, true);
    assert.equal(files.get('tested/f0.test.ts').sun, 0, 'a test file is not itself tested');
    assert.equal(files.get('risky/f0.ts').condition, 'storm');
    assert.equal(climate.risk.id, 'forecast-fix');
    assert.equal(climate.tests.files, 20);
    assert.equal(climate.knowledge.solo, false);
    for (const folder of climate.folders) {
        for (const key of ['storm', 'fog', 'sun']) { assert.ok(folder[key] >= 0 && folder[key] <= 1, `${folder.path}.${key}`); }
    }
});

test('a solo project has no fog for single ownership, only for orphaned files', () => {
    const input = cityInput({ authors: { initials: ['A.L.'], active: 1 } });
    const { climate } = buildCityClimate(input);
    assert.equal(climate.knowledge.solo, true);
    assert.ok(climate.folders.every((folder) => folder.fog === 0));
});

test('without knowledge, tests or risk the sky is fair, never an error', () => {
    const { climate } = buildCityClimate({
        files: [{ path: 'a/x.ts', loc: 10 }, { path: 'b/y.ts', loc: 10 }],
        risk: { info: { id: 'forecast-fix', label: 'r', files: 0 }, risk: new Map() },
        tests: new Map(),
        testsInfo: { source: 'none', label: 'no test evidence found', files: 0 },
        authors: null,
    });
    assert.ok(climate.folders.every((folder) => folder.condition === 'fair'));
    assert.equal(climate.project.condition, 'fair');
    assert.equal(climate.knowledge.available, false);
});

// ---- Attached to a real forecast -----------------------------------------------

function history() {
    // 150 commits: core/ is fixed often by Ann alone; ui/ is shared and tested; tools/ is quiet.
    const ann = ['ann@x.org', 'Ann Lee'];
    const bob = ['bob@x.org', 'Bob Diaz'];
    return Array.from({ length: 150 }, (_, i) => {
        const who = i % 3 === 0 ? ann : bob;
        let files;
        let subject = `Work ${i}`;
        if (i % 3 === 0) { files = ['src/core/engine.ts', 'src/core/parser.ts']; if (i % 2 === 0) { subject = `Fix crash ${i}`; } }
        else if (i % 3 === 1) { files = ['src/ui/view.ts', 'src/ui/view.test.ts']; }
        else { files = i % 5 === 0 ? ['src/tools/build.ts'] : ['src/ui/panel.ts', 'src/ui/panel.test.ts']; }
        return { hash: `c${i}`, time: 1_700_000_000 + i * 3600, author: who[0], name: who[1], subject, deleted: [], files: files.map((file) => ({ path: file, added: 3, deleted: 1, binary: false })) };
    });
}

test('attachCityClimate adds the climate block and each file\'s climate to a forecast', () => {
    const commits = history();
    const tracked = new Set(commits.flatMap((c) => c.files.map((f) => f.path)));
    const dataset = buildForecastDataset({ commits, rootName: 'demo', trackedFiles: tracked, now: 1_800_000_000_000 });
    assert.equal(dataset.status, 'ready');
    attachCityClimate(dataset, { commits, trackedFiles: tracked, coverage: null, externalRiskText: null });
    assert.equal(dataset.climate.model, 'climate-v1');
    assert.equal(dataset.climate.tests.source, 'history');
    assert.ok(dataset.files.every((file) => file.climate && ['storm-fog', 'storm', 'fog', 'sun', 'fair'].includes(file.climate.condition)));
    const folder = (p) => dataset.climate.folders.find((entry) => entry.path === p);
    assert.ok(folder('src/ui').sun > folder('src/core').sun, 'the tested district is sunnier');
    assert.ok(folder('src/core').storm >= folder('src/ui').storm, 'the bug-fixed district is stormier');
    assert.equal(folder('src/ui/view.ts'), undefined, 'files are not folders');
    // An external file takes over the storms.
    const external = JSON.stringify({ schemaVersion: 1, model: 'repo-trained', files: [{ path: 'src/tools/build.ts', pFailure: 0.99 }] });
    attachCityClimate(dataset, { commits, trackedFiles: tracked, externalRiskText: external });
    assert.equal(dataset.climate.risk.label, 'repo-trained');
    assert.equal(dataset.files.find((file) => file.path === 'src/tools/build.ts').climate.riskRank, 1);
    // A dataset without a forecast is left alone.
    const empty = { status: 'insufficient-history', files: [], history: {} };
    assert.equal(attachCityClimate(empty, { commits: [] }).climate, undefined);
});

// ---- Through the service: what a recompute reads from the project ----------------

const { ForecastService } = out('forecast', 'forecastService.js');
const RS = '\x1e';
const US = '\x1f';

/** A git stand-in answering the forecast service's calls from `commits` (as forecastCore.test.cjs does). */
function fakeGit(commits, tracked) {
    const log = [];
    for (const entry of commits) {
        log.push(`${RS}${entry.hash}${US}${entry.time}${US}${entry.author}${US}${entry.subject}`, '');
        for (const file of entry.files) { log.push(`${file.added}\t${file.deleted}\t${file.path}`); }
    }
    return {
        async lines(cwd, args, onLine) {
            if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') { onLine(cwd); return; }
            if (args[0] === 'rev-parse') { onLine('headsha'); return; }
            if (args.includes('log')) { log.forEach(onLine); return; }
            if (args.includes('ls-files')) { tracked.forEach(onLine); return; }
            throw new Error(`unexpected git ${args.join(' ')}`);
        },
    };
}

/** A project folder holding the history's files, with `extra` files written beside them. */
function projectWith(extra = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climate-root-'));
    const commits = history();
    const tracked = [...new Set(commits.flatMap((c) => c.files.map((f) => f.path)))];
    for (const file of tracked) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), file.endsWith('.test.ts') ? `import { x } from './${path.basename(file, '.test.ts')}';\n` : 'export const x = 1;\n'.repeat(20));
    }
    for (const [file, text] of Object.entries(extra)) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
    }
    return { root, commits, tracked };
}

async function serviceDataset(project) {
    const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'climate-static-'));
    const service = new ForecastService({ root: project.root, staticRoot, git: fakeGit(project.commits, project.tracked) });
    try {
        const entity = await service.run();
        assert.equal(entity.status, 'ready', entity.message);
        return JSON.parse(fs.readFileSync(path.join(staticRoot, 'forecast', 'forecast.json'), 'utf8'));
    } finally {
        service.dispose();
        fs.rmSync(staticRoot, { recursive: true, force: true });
        fs.rmSync(project.root, { recursive: true, force: true });
    }
}

test('a recompute with no report and no predictions: storms from the forecast, sun from the history', async () => {
    const dataset = await serviceDataset(projectWith());
    assert.equal(dataset.climate.risk.id, 'forecast-fix');
    assert.equal(dataset.climate.risk.rejected, undefined);
    assert.equal(dataset.climate.tests.source, 'history');
    const ui = dataset.files.find((file) => file.path === 'src/ui/view.ts').climate.tests;
    assert.equal(ui.pairedTest, true);
    assert.equal(ui.referencedByTest, true, 'the test file imports it: the service read the test references');
});

test('a recompute reads the project\'s coverage report and its external predictions', async () => {
    const lcov = ['src/ui/view.ts', 'src/ui/panel.ts', 'src/core/engine.ts']
        .map((file) => `SF:${file}\nLF:10\nLH:${file.startsWith('src/ui') ? 10 : 1}\nend_of_record`).join('\n');
    const predictions = JSON.stringify({ schemaVersion: 1, model: 'repo-trained v1', files: [{ path: 'src/tools/build.ts', pFailure: 0.97, reasons: ['many reverts'] }] });
    const dataset = await serviceDataset(projectWith({ 'coverage/lcov.info': lcov, [EXTERNAL_RISK_FILE]: predictions }));
    assert.equal(dataset.climate.tests.source, 'coverage');
    assert.equal(dataset.climate.tests.format, 'lcov');
    assert.equal(dataset.climate.tests.report, 'coverage/lcov.info', 'shown relative to the analysed folder');
    assert.equal(dataset.files.find((file) => file.path === 'src/ui/view.ts').climate.tests.coverage, 1);
    assert.equal(dataset.files.find((file) => file.path === 'src/core/engine.ts').climate.tests.coverage, 0.1);
    assert.equal(dataset.climate.risk.id, 'external');
    assert.equal(dataset.climate.risk.model, 'repo-trained v1');
    assert.equal(dataset.files.find((file) => file.path === 'src/tools/build.ts').climate.riskRank, 1);
    assert.ok(dataset.files.every((file) => file.climate), 'every file of the city has its climate');
});

test('a broken predictions file never breaks the recompute: the forecast storms stay, with the reason', async () => {
    const dataset = await serviceDataset(projectWith({ [EXTERNAL_RISK_FILE]: '{ "schemaVersion": 1, "files": [' }));
    assert.equal(dataset.status, 'ready');
    assert.equal(dataset.climate.risk.id, 'forecast-fix');
    assert.match(dataset.climate.risk.rejected, /not valid JSON/);
});

// ---- Edge cases ---------------------------------------------------------------------

test('coverage paths written by Windows tools match the city', () => {
    const entries = [
        { path: 'C:\\work\\shop\\src\\cart.ts', covered: 8, total: 10 },
        { path: 'src\\util\\log.ts', covered: 1, total: 4 },
    ];
    const matched = matchCoverage(entries, ['src/cart.ts', 'src/util/log.ts'], ['C:\\work\\shop']);
    assert.deepEqual(matched.get('src/cart.ts'), { covered: 8, total: 10 });
    assert.deepEqual(matched.get('src/util/log.ts'), { covered: 1, total: 4 });
});

test('an ambiguous or one-segment coverage path never paints the wrong building', () => {
    const files = ['a/index.ts', 'b/index.ts', 'c/only.ts'];
    const matched = matchCoverage([{ path: 'index.ts', covered: 1, total: 1 }, { path: '/elsewhere/only.ts', covered: 1, total: 2 }], files);
    assert.equal(matched.size, 0, 'a bare file name is not enough, and index.ts names two files');
});

test('a predictions file cannot reach outside the city and keeps its numbers in range', () => {
    const files = ['src/a.ts'];
    const text = JSON.stringify({ schemaVersion: 1, model: 'x'.repeat(200), files: [
        { path: '../../etc/passwd', pFailure: 0.9 },
        { path: 'src/a.ts', pFailure: -0.1 },
        { path: 'src/a.ts', pFailure: 'high' },
        { path: 42, pFailure: 0.3 },
        null,
    ] });
    const source = externalRiskSource(text, files);
    assert.match(source.rejected, /none of the city's files \(4 invalid entries\)/);
    const named = externalRiskSource(JSON.stringify({ schemaVersion: 1, model: 'x'.repeat(200), files: [{ path: 'src/a.ts', pFailure: 0.3, reasons: ['r'.repeat(300), 7, 'second'] }] }), files);
    assert.equal(named.info.model.length, 60, 'a long model name is cut for the scene');
    assert.deepEqual(named.risk.get('src/a.ts').reasons.map((reason) => reason.length), [80, 6]);
});

test('a coverage report older than the newest commit is used but marked stale', () => {
    const commits = history();
    const tracked = new Set(commits.flatMap((c) => c.files.map((f) => f.path)));
    const dataset = buildForecastDataset({ commits, rootName: 'demo', trackedFiles: tracked, now: 1_800_000_000_000 });
    const old = (dataset.history.lastCommitAt ?? 0) - 86_400_000;
    const coverage = { report: { format: 'lcov', file: '/p/lcov.info', modifiedAt: old, entries: [{ path: 'src/ui/view.ts', covered: 9, total: 10 }] }, roots: [] };
    attachCityClimate(dataset, { commits, trackedFiles: tracked, coverage, coverageLabel: 'lcov.info' });
    assert.equal(dataset.climate.tests.stale, true);
    assert.ok(dataset.climate.folders.some((folder) => folder.reasons.some((reason) => reason.includes('(stale report)'))));
});

test('a report of one language leaves the others to the history instead of painting them 0%', () => {
    const files = ['api/app.py', 'api/db.py', 'web/board.ts', 'web/board.test.ts', 'web/menu.ts'];
    const coverage = { report: { format: 'cobertura', file: 'coverage.xml', modifiedAt: 1, entries: [{ path: 'api/app.py', covered: 19, total: 20 }] }, roots: [] };
    const evidence = testEvidence({ files, commits: [commit(1, ['web/board.ts', 'web/board.test.ts'])], trackedFiles: files, coverage });
    assert.equal(evidence.source, 'coverage');
    assert.equal(evidence.mixed, true);
    assert.equal(evidence.byFile.get('api/app.py').coverage, 0.95);
    assert.equal(evidence.byFile.get('api/db.py').coverage, 0, 'a Python file the Python report never loaded has no coverage');
    assert.equal(evidence.byFile.get('web/board.ts').source, 'history', 'TypeScript is not in a Python report');
    assert.equal(evidence.byFile.get('web/board.ts').pairedTest, true);
    assert.equal(evidence.byFile.get('web/menu.ts').coverage, undefined);
    const only = testEvidence({ files: ['api/app.py'], commits: [], coverage });
    assert.equal(only.mixed, false);
});

test('the climate of a mixed project names both sources and speaks per district', () => {
    const commits = history();
    const tracked = new Set(commits.flatMap((c) => c.files.map((f) => f.path)));
    const dataset = buildForecastDataset({ commits, rootName: 'demo', trackedFiles: tracked, now: 1_800_000_000_000 });
    const coverage = { report: { format: 'cobertura', file: '/p/coverage.xml', modifiedAt: 2_000_000_000_000, entries: [{ path: 'src/tools/gen.py', covered: 1, total: 1 }] }, roots: [] };
    attachCityClimate(dataset, { commits, trackedFiles: new Set([...tracked, 'src/tools/gen.py']), coverage, coverageLabel: 'coverage.xml' });
    // No .py file in the city: the report matches nothing, so the history speaks alone.
    assert.equal(dataset.climate.tests.source, 'history');
    assert.ok(dataset.climate.folders.every((folder) => folder.reasons.every((reason) => !reason.includes('line coverage'))));
    const ts = { report: { format: 'lcov', file: '/p/lcov.info', modifiedAt: 2_000_000_000_000, entries: [{ path: 'src/ui/view.ts', covered: 9, total: 10 }] }, roots: [] };
    attachCityClimate(dataset, { commits, trackedFiles: tracked, coverage: ts, coverageLabel: 'lcov.info' });
    assert.equal(dataset.climate.tests.source, 'coverage');
    assert.ok(!dataset.climate.tests.label.includes('Git history'), 'a TypeScript report covers every TypeScript file');
});

test('the fine-tuned model (lm-lora) brings the storms for the files it scored, under an external file', () => {
    const files = [
        { path: 'src/a.ts', pFix: 0.4, reasons: { fix: [{ label: 'bug-fix commits ever', value: 7 }] }, learned: { pFix: 0.05, rankFix: 2 } },
        { path: 'src/b.ts', pFix: 0.05, learned: { pFix: 0.9, rankFix: 1 } },
        { path: 'src/c.ts', pFix: 0.3 },
    ];
    const learned = { model: { label: 'SmolLM2-135M + LoRA (hybrid)' }, commitsSince: 4, files: 2 };
    const chosen = chooseRiskSource(files, null, learned);
    assert.equal(chosen.info.id, 'lm-lora');
    assert.equal(chosen.info.label, 'SmolLM2-135M + LoRA (hybrid)');
    assert.equal(chosen.info.files, 2);
    assert.equal(chosen.info.commitsSince, 4);
    assert.equal(chosen.risk.get('src/b.ts').p, 0.9);
    assert.equal(chosen.risk.get('src/a.ts').p, 0.05, 'the model\'s number, not the forecast\'s');
    assert.deepEqual(chosen.risk.get('src/a.ts').reasons, ['#2 of 2 for the fine-tuned model', '7 bug-fix commits ever']);
    assert.equal(chosen.risk.get('src/c.ts').p, 0.3, 'a file the model never saw keeps the forecast');
    // A model that scored nothing, or none at all: the forecast.
    assert.equal(chooseRiskSource(files.map(({ learned: _, ...rest }) => rest), null, learned).info.id, 'forecast-fix');
    assert.equal(chooseRiskSource(files, null, null).info.id, 'forecast-fix');
    // An external file still wins over the model for the files it names.
    const external = chooseRiskSource(files, JSON.stringify({ schemaVersion: 1, model: 'ci', files: [{ path: 'src/c.ts', pFailure: 0.7 }] }), learned);
    assert.equal(external.info.id, 'external');
    assert.equal(external.risk.get('src/c.ts').p, 0.7);
    assert.equal(external.risk.get('src/b.ts').p, 0.9, 'the rest keep the model');
});

test('attachCityClimate reads the forecast\'s learned block and names the model', () => {
    const commits = history();
    const tracked = new Set(commits.flatMap((c) => c.files.map((f) => f.path)));
    const dataset = buildForecastDataset({ commits, rootName: 'demo', trackedFiles: tracked, now: 1_800_000_000_000 });
    const target = dataset.files.find((file) => file.path === 'src/tools/build.ts');
    target.learned = { pFix: 0.99, pChange: 0.5, rankFix: 1, rankChange: 1 };
    dataset.learned = { model: { id: 'lm-lora', kind: 'hybrid', label: 'fine-tuned hybrid' }, commitsSince: 0, files: 1 };
    attachCityClimate(dataset, { commits, trackedFiles: tracked });
    assert.equal(dataset.climate.risk.id, 'lm-lora');
    assert.equal(dataset.climate.risk.label, 'fine-tuned hybrid');
    assert.equal(target.climate.riskRank, 1);
    assert.equal(target.climate.risk, 0.99);
});
