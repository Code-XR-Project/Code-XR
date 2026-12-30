/**
 * Jumping between files and folders inside the movie of the project evolution
 * and inside the historical comparison, over a real temporary repository:
 *
 *   src/core/history/gitFileVersions.ts, historyDrill.ts, evolutionDrill.ts, comparisonDrill.ts
 *   src/core/drilldown/historyDrillService.ts
 *
 * app/feature.js does not exist in C1, is written in C2 and changed in C3.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createCatalog, fixture, makeSession, readJson, sourcesBySha, walkFiles, withServices, writeWorkingCopy } = require('../helpers/gitHistoryServices.cjs');

const FILE_SCHEMA = { chartId: 'bars', targetType: 'file' };

/** One row per file of a folder; one function per `function` of a file. */
function analyze(session) {
    if (session.targetType === 'directory') {
        return walkFiles(session.targetPath).map((file) => ({ filePath: file, fileName: path.basename(file), totalLines: 1 }));
    }
    const text = fs.readFileSync(session.targetPath, 'utf8');
    return [...text.matchAll(/function (\w+)/g)].map(([, functionName]) => ({
        functionName, filePath: session.targetPath, length: text.length, ccn: 1,
    }));
}

/** A service with its result made, its jumps, and what the room got. */
async function withDrill(mode, body) {
    const session = makeSession();
    writeWorkingCopy(session, analyze({ targetType: 'directory', targetPath: fixture.app }));
    await withServices({ sessions: [session] }, async ({ HistoricalComparisonService, ProjectEvolutionService, analyzer, context, requireOut }) => {
        analyzer.respond = analyze;
        const { HistoryDrillService } = requireOut('core/drilldown/historyDrillService.js');
        const Service = mode === 'project-evolution' ? ProjectEvolutionService : HistoricalComparisonService;
        const service = new Service(context, session.id, session.staticRoot, createCatalog());
        const { bySha } = await sourcesBySha(service);
        const id = (name) => bySha[fixture.shas[name]].id;
        const results = [];
        const entities = [];
        const drill = new HistoryDrillService({
            mode,
            targetPath: fixture.app,
            source: service.movie ?? service.comparison,
            resolveChart: async () => ({ controllerSchema: FILE_SCHEMA }),
            publishResult: (result) => results.push(result),
            publish: (entity) => entities.push(entity),
            loadingDelayMs: 60_000,
        });
        const read = (url) => readJson(path.join(session.staticRoot, ...url.split('/')));
        await body({ analyzer, drill, entities, id, read, results, service, session });
        drill.dispose();
        await service.dispose();
    });
}

const makeMovie = ({ service, id }) => service.generate({ mode: 'manual', sourceIds: [id('c1'), id('c2'), id('c3'), 'working-copy'] }, () => {});
const names = (rows) => rows.map((row) => row.functionName);

test('a file of the movie: its functions in every version, each version of the file read once', async () => {
    await withDrill('project-evolution', async (env) => {
        const { analyzer, drill, entities, read, results, service } = env;
        const movie = await makeMovie(env);
        drill.reset();
        assert.deepEqual([entities.at(-1).entityId, entities.at(-1).source], ['project-evolution', 'home']);
        analyzer.calls.length = 0;

        await drill.open(path.join(fixture.app, 'feature.js'), 'file');
        const shown = results.at(-1);
        assert.deepEqual(shown.drill, {
            kind: 'file', relativePath: 'feature.js', treeField: 'treePath', controllerSchema: FILE_SCHEMA, baseRevision: movie.revision,
        });
        assert.deepEqual(shown.frames.map((frame) => frame.missingTarget), [true, false, false, false], 'C1 has no such file');
        assert.deepEqual(shown.frames.map((frame) => names(read(frame.url))), [[], ['run'], ['run'], ['run']]);
        assert.deepEqual(shown.frames.map((frame) => frame.source.id), movie.frames.map((frame) => frame.source.id), 'the same timeline');
        assert.equal(analyzer.calls.length, 3, 'C2, C3 and the working copy');
        assert.ok(read(shown.frames[1].url)[0].filePath.endsWith('app/feature.js'), 'the path in the project, not of the copy that was read');
        assert.equal(entities.at(-1).message, 'File feature.js: only in 3 of 4 versions.');

        // A page may still ask for a frame of the whole movie: it gets the same frame of the file.
        const answer = service.resolveFrame(movie.revision, 2);
        assert.deepEqual([answer.revision, answer.frameUrl], [shown.revision, shown.frames[2].url]);

        await drill.goHome();
        assert.equal(results.at(-1).revision, movie.revision);
        await drill.back();
        assert.equal(results.at(-1).drill.relativePath, 'feature.js');
        assert.equal(analyzer.calls.length, 3, 'going back reads nothing again');
    });
});

test('a folder of the movie needs no analysis: its files, told from the folder down', async () => {
    await withDrill('project-evolution', async (env) => {
        const { analyzer, drill, entities, read, results } = env;
        await makeMovie(env);
        drill.reset();
        analyzer.calls.length = 0;
        await drill.open(path.join(fixture.app, 'util'), 'directory');
        const [first] = results.at(-1).frames;
        assert.deepEqual(read(first.url).map((row) => [row.relativePath, row.drillPath]), [['helper.js', 'util/helper.js']]);
        assert.equal(results.at(-1).drill.controllerSchema, null, 'the charts of a folder are the ones on the table');
        assert.equal(analyzer.calls.length, 0);
        assert.equal(entities.at(-1).message, 'Folder util: in all 4 versions.');
        assert.deepEqual(entities.at(-1).crumbs.map((crumb) => crumb.relativePath), ['', 'util']);
    });
});

test('only what some version has can be opened, and the table keeps what it showed', async () => {
    await withDrill('project-evolution', async (env) => {
        const { drill, entities, results } = env;
        await assert.rejects(drill.open(path.join(fixture.app, 'main.js'), 'file'), /nothing on the table/);
        await makeMovie(env);
        drill.reset();
        const published = results.length;
        await assert.rejects(drill.open(path.join(fixture.repo, 'other.js'), 'file'), /outside app/);
        await assert.rejects(drill.open(path.join(fixture.app, 'never.js'), 'file'), /never\.js is not a file of these versions/);
        await assert.rejects(drill.open(path.join(fixture.app, 'main.js'), 'directory'), /not a folder/);
        assert.equal(results.length, published);
        assert.equal(entities.at(-1).source, 'home');
    });
});

test('a jump that fails leaves the room where it was, with the reason on the bar', async () => {
    await withDrill('project-evolution', async (env) => {
        const { analyzer, drill, entities, results } = env;
        await makeMovie(env);
        drill.reset();
        await drill.open(path.join(fixture.app, 'util'), 'directory');
        const published = results.length;
        analyzer.respond = () => { throw new Error('python-broke'); };
        await assert.rejects(drill.open(path.join(fixture.app, 'feature.js'), 'file'));
        assert.equal(results.length, published);
        assert.deepEqual([entities.at(-1).status, entities.at(-1).crumbs.at(-1).relativePath], ['error', 'util']);
    });
});

test('a jump asked for while another is read replaces it', async () => {
    await withDrill('project-evolution', async (env) => {
        const { drill, results } = env;
        await makeMovie(env);
        drill.reset();
        const published = results.length;
        const slow = drill.open(path.join(fixture.app, 'feature.js'), 'file');
        await drill.open(path.join(fixture.app, 'util'), 'directory');
        await slow;
        assert.deepEqual(results.slice(published).map((result) => result.drill.relativePath), ['util']);
    });
});

test('a new movie starts at the whole project again, and only the last two datasets stay on disk', async () => {
    await withDrill('project-evolution', async (env) => {
        const { drill, entities, session } = env;
        await makeMovie(env);
        drill.reset();
        for (const [target, kind] of [['util', 'directory'], ['feature.js', 'file'], ['main.js', 'file']]) {
            await drill.open(path.join(fixture.app, target), kind);
        }
        assert.equal(fs.readdirSync(path.join(session.staticRoot, 'drilldown', 'history')).length, 2);
        await makeMovie(env);
        drill.reset();
        assert.deepEqual([entities.at(-1).source, entities.at(-1).canBack], ['home', false]);
    });
});

test('a file of the comparison: its functions in both revisions with their own delta, and the side without it is empty', async () => {
    await withDrill('historical-compare', async (env) => {
        const { drill, entities, id, read, results, service } = env;
        const whole = await service.compare({ leftSourceId: id('c2'), rightSourceId: id('c3') });
        drill.reset();
        await drill.open(path.join(fixture.app, 'feature.js'), 'file');
        const shown = results.at(-1);
        assert.deepEqual([names(read(shown.left.url)), names(read(shown.right.url))], [['run'], ['run']]);
        assert.equal(shown.delta.modified, 1);
        assert.equal(entities.at(-1).message, 'File feature.js: in both versions.');
        await drill.goHome();
        assert.equal(results.at(-1).revision, whole.revision);

        await service.compare({ leftSourceId: id('c1'), rightSourceId: id('c3') });
        drill.reset();
        await drill.open(path.join(fixture.app, 'feature.js'), 'file');
        assert.deepEqual([results.at(-1).left.missingTarget, results.at(-1).right.missingTarget], [true, false]);
        assert.equal(results.at(-1).delta.added, 1);
        assert.equal(entities.at(-1).message, 'File feature.js: only in 1 of 2 versions.');
    });
});

test('a save while the comparison shows a file keeps the room in it, with the new code', async () => {
    await withDrill('historical-compare', async (env) => {
        const { drill, id, read, results, service, session } = env;
        await service.compare({ leftSourceId: id('c3'), rightSourceId: 'working-copy' });
        drill.reset();
        await drill.open(path.join(fixture.app, 'feature.js'), 'file');
        const file = path.join(fixture.app, 'feature.js');
        const before = fs.readFileSync(file, 'utf8');
        try {
            fs.writeFileSync(file, `${before}export function added() {}\n`);
            writeWorkingCopy(session, analyze({ targetType: 'directory', targetPath: fixture.app }));
            await service.refreshActiveComparison();
            await drill.refresh();
            assert.deepEqual(names(read(results.at(-1).right.url)), ['run', 'added']);
            assert.equal(results.at(-1).drill.relativePath, 'feature.js');
        } finally {
            fs.writeFileSync(file, before);
        }
    });
});

test('functions of the same name in a file are counted, so a page without their signatures tells them apart', () => {
    const { numberSameNamed } = require(path.join(__dirname, '..', '..', 'out', 'core', 'history', 'historyDrill.js'));
    const rows = [{ functionName: 'run' }, { functionName: 'stop' }, { functionName: 'run' }];
    assert.deepEqual(numberSameNamed(rows), [{ functionName: 'run' }, { functionName: 'stop' }, { functionName: 'run', sameName: 2 }]);
});
