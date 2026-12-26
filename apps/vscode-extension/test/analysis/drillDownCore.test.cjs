/**
 * #333 drill-down, the shared core (src/core/drilldown/) and its server
 * bridge: paths and crumbs, the history, the per-file hash cache, and the
 * service end to end with a fake analyzer over real files, so a jump is
 * proved to send Python only the files with no result or a changed hash.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', ...parts));

const paths = out('drilldown', 'drillDownPaths.js');
const { DrillHistory } = out('drilldown', 'drillDownHistory.js');
const { DrillFileCache } = out('drilldown', 'drillDownFileCache.js');
const { DrillDownService, DrillRequestError } = out('drilldown', 'drillDownService.js');
const { DRILL_DOWN_MESSAGES } = out('drilldown', 'drillDownModels.js');

const realIo = {
    stat: async (file) => {
        try {
            const stat = await fs.promises.stat(file);
            return { size: stat.size, mtimeMs: stat.mtimeMs };
        } catch {
            return null;
        }
    },
    hash: async (file) => crypto.createHash('sha256').update(await fs.promises.readFile(file)).digest('hex'),
};

function makeProject() {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-drill-')));
    const write = (relative, text) => {
        const file = path.join(root, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
        return file;
    };
    write('src/a.ts', 'export const a = 1;\n');
    write('src/b.ts', 'export const b = 2;\n');
    write('src/util/c.ts', 'export const c = 3;\n');
    write('docs/readme.ts', 'export {};\n');
    return { root, write, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function listFiles(folder, deep) {
    const files = [];
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) {
            if (deep && entry.name !== 'drilldown') {
                files.push(...listFiles(full, deep));
            }
        } else if (entry.name.endsWith('.ts')) {
            files.push(full);
        }
    }
    return files.sort();
}

function fakeAnalyzer() {
    const calls = { files: [], functions: [] };
    return {
        calls,
        listFolderFiles: async (folder, deep) => listFiles(folder, deep),
        measures: () => true,
        scaleHeat: () => undefined,
        analyzeFiles: async (files) => {
            calls.files.push([...files]);
            return files.map((file) => ({ filePath: file, fileName: path.basename(file), functionCount: 1, totalLines: 1 }));
        },
        analyzeFunctions: async (file) => {
            calls.functions.push(file);
            return [{ functionName: 'f', filePath: file, lineStart: 1, treePath: `${path.basename(file)}/f` }];
        },
        io: realIo,
    };
}

/** Like fakeAnalyzer, but the rows follow the file's size: a save changes them. */
function sizeAnalyzer() {
    const base = fakeAnalyzer();
    const size = (file) => fs.statSync(file).size;
    return {
        ...base,
        analyzeFiles: async (files) => {
            base.calls.files.push([...files]);
            return files.map((file) => ({ filePath: file, fileName: path.basename(file), functionCount: 1, totalLines: size(file) }));
        },
        analyzeFunctions: async (file) => {
            base.calls.functions.push(file);
            return [{ functionName: 'f', filePath: file, lineStart: 1, lineEnd: size(file), treePath: `${path.basename(file)}/f` }];
        },
    };
}

function makeService(project, overrides = {}) {
    const analyzer = overrides.analyzer ?? fakeAnalyzer();
    const published = [];
    const modes = [];
    const staticRoot = path.join(project.root, '.static');
    const service = new DrillDownService({
        targetPath: project.root,
        targetType: 'directory',
        isDeep: true,
        staticRoot,
        workspaceFolders: [project.root],
        analyzer,
        readSessionSeed: overrides.readSessionSeed,
        resolveChart: async (kind) => ({ chartId: 'boats', mapping: { kind }, controllerSchema: { chartId: 'boats', targetType: kind, dimensions: [] } }),
        publish: (entity) => published.push(entity),
        activate: (mode) => { modes.push(mode); },
        loadingDelayMs: overrides.loadingDelayMs ?? 10000,
        caseInsensitivePaths: false,
    });
    return { service, analyzer, published, modes, staticRoot, last: () => published.at(-1) };
}

// ── paths ────────────────────────────────────────────────────────────

test('the boundary root is the deepest workspace folder holding the target, else the target folder', () => {
    const ws = path.resolve(path.sep, 'w', 'proj');
    assert.equal(paths.resolveBoundaryRoot(path.join(ws, 'src'), 'directory', [path.resolve(path.sep, 'w'), ws]), ws);
    assert.equal(paths.resolveBoundaryRoot(path.resolve(path.sep, 'x', 'lib'), 'directory', [ws]), path.resolve(path.sep, 'x', 'lib'));
    assert.equal(paths.resolveBoundaryRoot(path.resolve(path.sep, 'x', 'a.ts'), 'file', []), path.resolve(path.sep, 'x'));
});

test('scene paths resolve absolute first, then relative, and never escape the root', () => {
    const root = path.resolve(path.sep, 'w', 'proj');
    assert.equal(paths.resolveScenePath(root, `${root}/src/a.ts`.replace(/\\/g, '/')), path.join(root, 'src', 'a.ts'));
    assert.equal(paths.resolveScenePath(root, 'src/util'), path.join(root, 'src', 'util'));
    assert.equal(paths.resolveScenePath(root, '../etc/passwd'), null);
    assert.equal(paths.resolveScenePath(root, '/etc/passwd'), null);
    assert.equal(paths.toRelative(root, path.join(root, 'src', 'a.ts')), 'src/a.ts');
    assert.equal(paths.toRelative(root, root), '');
});

test('crumbs run from the root to the target, marking home', () => {
    const crumbs = paths.buildCrumbs({ kind: 'file', relativePath: 'src/util/c.ts' }, { kind: 'directory', relativePath: '' }, 'proj');
    assert.deepEqual(crumbs.map((c) => [c.label, c.relativePath, c.kind, c.home]), [
        ['proj', '', 'directory', true],
        ['src', 'src', 'directory', false],
        ['util', 'src/util', 'directory', false],
        ['c.ts', 'src/util/c.ts', 'file', false],
    ]);
});

// ── history ──────────────────────────────────────────────────────────

test('the history keeps home first, truncates the forward stack and restores a snapshot', () => {
    const history = new DrillHistory({ kind: 'directory', relativePath: '' });
    assert.equal(history.atHome, true);
    assert.equal(history.canBack, false);
    history.push({ kind: 'directory', relativePath: 'src' });
    history.push({ kind: 'file', relativePath: 'src/a.ts' });
    history.push({ kind: 'file', relativePath: 'src/a.ts' });
    assert.equal(history.length, 3, 'pushing the current target again is ignored');
    const snapshot = history.snapshot();
    assert.deepEqual(history.back(), { kind: 'directory', relativePath: 'src' });
    assert.equal(history.canForward, true);
    history.push({ kind: 'directory', relativePath: 'docs' });
    assert.equal(history.canForward, false, 'a new jump drops the forward stack');
    history.goHome();
    assert.equal(history.atHome, true);
    assert.equal(history.canBack, true, 'home is a move, so Back returns to the drilled target');
    history.reset(snapshot);
    assert.deepEqual(history.current, { kind: 'file', relativePath: 'src/a.ts' });
});

// ── file cache ───────────────────────────────────────────────────────

test('the file cache reuses unchanged files, hashes touched ones, and flags edited ones', async () => {
    const project = makeProject();
    try {
        const cache = new DrillFileCache(realIo);
        const a = path.join(project.root, 'src', 'a.ts');
        const b = path.join(project.root, 'src', 'b.ts');
        await cache.store([{ filePath: a, value: 'A' }, { filePath: b, value: 'B' }]);
        let report = await cache.check([a, b, path.join(project.root, 'src', 'new.ts')]);
        assert.deepEqual([...report.reused.keys()], [a, b]);
        assert.deepEqual(report.missing.length, 1, 'a file that does not exist is missing, not stale');

        const later = new Date(Date.now() + 5000);
        fs.utimesSync(a, later, later);
        fs.writeFileSync(b, 'export const b = 22;\n');
        report = await cache.check([a, b]);
        assert.deepEqual([...report.reused.keys()], [a], 'a touch without an edit keeps its value');
        assert.deepEqual(report.stale, [b], 'an edited file is analysed again');
    } finally {
        project.cleanup();
    }
});

test('seeding never overwrites an entry with the same hash, and a seed without a hash is checked by hash', async () => {
    const project = makeProject();
    try {
        const cache = new DrillFileCache(realIo);
        const a = path.join(project.root, 'src', 'a.ts');
        const hash = await realIo.hash(a);
        assert.equal(cache.seed([{ filePath: a, value: 'seed', hash }]), 1);
        assert.equal(cache.seed([{ filePath: a, value: 'other', hash }]), 0);
        assert.equal(cache.get(a), 'seed');
        const report = await cache.check([a]);
        assert.equal(report.reused.get(a), 'seed');
    } finally {
        project.cleanup();
    }
});

// ── service ──────────────────────────────────────────────────────────

test('a folder jump analyses only the files the session has not analysed, and a second jump none', async () => {
    const project = makeProject();
    try {
        const a = path.join(project.root, 'src', 'a.ts');
        const seedRows = [{ filePath: a, fileName: 'a.ts', functionCount: 9, totalLines: 9 }];
        const seedHashes = [{ filePath: a, hash: await realIo.hash(a) }];
        const { service, analyzer, last, modes, staticRoot } = makeService(project, {
            readSessionSeed: () => ({ rows: seedRows, hashes: seedHashes }),
        });

        await service.open(path.join(project.root, 'src'), 'directory');
        assert.deepEqual(analyzer.calls.files, [[path.join(project.root, 'src', 'b.ts'), path.join(project.root, 'src', 'util', 'c.ts')]]);
        let entity = last();
        assert.equal(entity.status, 'ready');
        assert.equal(entity.analyzedCount, 2);
        assert.equal(entity.reusedCount, 1);
        assert.equal(entity.source, 'analysis');
        assert.equal(entity.treeField, 'drillPath', 'the drilled city starts at the folder');
        assert.deepEqual(entity.crumbs.map((c) => c.relativePath), ['', 'src']);
        assert.deepEqual(modes, ['drill-down']);
        const rows = JSON.parse(fs.readFileSync(path.join(staticRoot, entity.datasetUrl), 'utf8'));
        assert.deepEqual(rows.map((r) => r.relativePath), ['a.ts', 'b.ts', 'util/c.ts'], 'relativePath is re-rooted at the folder');
        assert.deepEqual(rows.map((r) => r.drillPath), ['src/a.ts', 'src/b.ts', 'src/util/c.ts'], 'the folder is the top district');
        assert.equal(rows[0].functionCount, 9, 'the session row is reused as it is');

        await service.open(path.join(project.root, 'src', 'util'), 'directory');
        entity = last();
        assert.equal(analyzer.calls.files.length, 1, 'every file of the sub-folder is cached already');
        assert.equal(entity.source, 'cache');
        assert.equal(entity.analyzedCount, 0);
        assert.equal(entity.canBack, true);
    } finally {
        project.cleanup();
    }
});

test('an edited file is analysed again after the session reports a change', async () => {
    const project = makeProject();
    try {
        const { service, analyzer, last } = makeService(project, { analyzer: sizeAnalyzer() });
        await service.open('src', 'directory');
        assert.equal(analyzer.calls.files.length, 1);
        project.write('src/b.ts', 'export const b = 200;\n');
        await service.handleSourcesChanged();
        assert.deepEqual(analyzer.calls.files.at(-1), [path.join(project.root, 'src', 'b.ts')]);
        assert.equal(last().analyzedCount, 1);
    } finally {
        project.cleanup();
    }
});

test('#1440 a save refreshes the drilled city and leaves on the table what is there', async () => {
    const project = makeProject();
    try {
        const { service, last, modes } = makeService(project, { analyzer: sizeAnalyzer() });
        await service.open('src', 'directory');
        assert.deepEqual(modes, ['drill-down']);
        const before = last();
        project.write('src/b.ts', 'export const b = 200;\n');
        await service.handleSourcesChanged();
        assert.notEqual(last().datasetUrl, before.datasetUrl, 'its data is new');
        assert.deepEqual(modes, ['drill-down'], 'somebody may be on another analysis by now');
        await service.open('src/util', 'directory');
        assert.deepEqual(modes, ['drill-down', 'drill-down']);
    } finally {
        project.cleanup();
    }
});

test('a file saved while it is being analysed is analysed again, not served from the cache', async () => {
    const project = makeProject();
    try {
        const analyzer = sizeAnalyzer();
        const { analyzeFiles, analyzeFunctions } = analyzer;
        const saveDuring = (analyze, relative, text) => async (...args) => {
            const rows = await analyze(...args);
            project.write(relative, text);
            return rows;
        };
        analyzer.analyzeFiles = saveDuring(analyzeFiles, 'src/b.ts', 'export const b = 200;\n');
        analyzer.analyzeFunctions = saveDuring(analyzeFunctions, 'src/a.ts', 'export const a = 100;\n');
        const { service, staticRoot, last } = makeService(project, { analyzer });
        await service.open('src', 'directory');
        await service.open('src/a.ts', 'file');
        Object.assign(analyzer, { analyzeFiles, analyzeFunctions });

        const rowsOf = () => JSON.parse(fs.readFileSync(path.join(staticRoot, last().datasetUrl), 'utf8'));
        await service.open('src/util', 'directory');
        await service.open('src/a.ts', 'file');
        assert.equal(rowsOf()[0].lineEnd, 'export const a = 100;\n'.length);
        await service.open('src', 'directory');
        assert.equal(rowsOf().find((row) => row.fileName === 'b.ts').totalLines, 'export const b = 200;\n'.length);
    } finally {
        project.cleanup();
    }
});

test('a file that has other content for a moment while it is analysed keeps no result of it', async () => {
    const project = makeProject();
    try {
        const file = path.join(project.root, 'src', 'a.ts');
        const cache = new DrillFileCache(realIo);
        const marks = await cache.mark([file]);
        const text = fs.readFileSync(file, 'utf8');
        project.write('src/a.ts', 'export {};\n'); // as git stash does, and git stash pop undoes
        const value = fs.readFileSync(file, 'utf8');
        await new Promise((resolve) => setTimeout(resolve, 20));
        project.write('src/a.ts', text);
        await cache.store([{ filePath: file, value }], marks);
        assert.deepEqual((await cache.check([file])).stale, [file]);
    } finally {
        project.cleanup();
    }
});

test('a save during a jump is shown when the jump ends', async () => {
    const project = makeProject();
    try {
        const analyzer = sizeAnalyzer();
        const { analyzeFiles } = analyzer;
        let jumping = true;
        const setup = makeService(project, { analyzer, loadingDelayMs: 0 });
        analyzer.analyzeFiles = async (files) => {
            const rows = await analyzeFiles(files);
            if (jumping) {
                jumping = false;
                await new Promise((resolve) => { setTimeout(resolve, 30); });
                project.write('src/b.ts', 'export const b = 200;\n');
                await setup.service.handleSourcesChanged();
            }
            return rows;
        };
        await setup.service.open('src', 'directory');
        const rowsOf = () => JSON.parse(fs.readFileSync(path.join(setup.staticRoot, setup.last().datasetUrl), 'utf8'));
        const shown = () => rowsOf().find((row) => row.fileName === 'b.ts').totalLines;
        const deadline = Date.now() + 2000;
        while (shown() !== 22 && Date.now() < deadline) {
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        assert.equal(shown(), 'export const b = 200;\n'.length);
        assert.equal(setup.last().target.relativePath, 'src');
        assert.equal(setup.last().status, 'ready');
    } finally {
        project.cleanup();
    }
});

test('a file jump uses the function cache by hash, and back, forward and home walk the history', async () => {
    const project = makeProject();
    try {
        const { service, analyzer, last, modes } = makeService(project);
        const file = path.join(project.root, 'src', 'a.ts');
        await service.open(path.join(project.root, 'src'), 'directory');
        assert.equal(last().controllerSchema, null, 'a folder of a folder analysis: the scene\'s own controller fits');
        await service.open(file, 'file');
        assert.equal(last().treeField, 'treePath');
        assert.equal(last().controllerSchema?.targetType, 'file', 'a file: the controller gets the file schema');
        assert.deepEqual(analyzer.calls.functions, [file]);

        await service.back();
        assert.equal(last().target.relativePath, 'src');
        await service.forward();
        assert.equal(last().target.relativePath, 'src/a.ts');
        assert.deepEqual(analyzer.calls.functions, [file], 'the unchanged file came from the cache');
        assert.equal(last().source, 'cache');

        await service.goHome();
        assert.equal(last().atHome, true);
        assert.equal(modes.at(-1), 'single');
        await service.goto('src/a.ts', 'file');
        assert.equal(last().target.relativePath, 'src/a.ts');
    } finally {
        project.cleanup();
    }
});

test('a refused jump leaves the history as it was and names the reason', async () => {
    const project = makeProject();
    try {
        const { service, last } = makeService(project);
        await service.open('src', 'directory');
        await assert.rejects(service.open('../outside', 'directory'), DrillRequestError);
        await assert.rejects(service.open('src/a.ts', 'directory'), /is not a folder/);
        await assert.rejects(service.open('src/gone.ts', 'file'), /no longer exists/);
        assert.equal(service.current.relativePath, 'src');

        const failing = makeService(project, { analyzer: { ...fakeAnalyzer(), analyzeFunctions: async () => { throw new Error('boom'); } } });
        await assert.rejects(failing.service.open('src/a.ts', 'file'), /Could not analyse src\/a.ts: boom/);
        assert.equal(failing.last().status, 'error');
        assert.equal(failing.service.current.relativePath, '', 'the failed target was taken off the history');
        assert.equal(last().status, 'ready');
    } finally {
        project.cleanup();
    }
});

/** Runs `next` while the first dataset is being written, as a second click in a fast scene. */
async function jumpedDuringWrite(service, open, next) {
    const { writeFile } = fs.promises;
    let second = null;
    fs.promises.writeFile = async (...args) => {
        fs.promises.writeFile = writeFile;
        second = next();
        // The second jump goes as far as it can before the first file is on disk.
        await second;
        return writeFile(...args);
    };
    try {
        await open();
        await second;
    } finally {
        fs.promises.writeFile = writeFile;
    }
}

test('going home while a dataset is being written leaves the home on the table', async () => {
    const project = makeProject();
    try {
        const { service, last, modes, staticRoot } = makeService(project);
        await jumpedDuringWrite(service, () => service.open('src/a.ts', 'file'), () => service.goHome());
        assert.equal(last().atHome, true);
        assert.equal(last().datasetUrl, null, 'the functions of the file are not the data of the project');
        assert.equal(modes.at(-1), 'single');
        assert.deepEqual(fs.readdirSync(path.join(staticRoot, 'drilldown')), []);
    } finally {
        project.cleanup();
    }
});

test('a second jump while a dataset is being written keeps its own rows', async () => {
    const project = makeProject();
    try {
        const { service, last, staticRoot } = makeService(project);
        await jumpedDuringWrite(service, () => service.open('src/a.ts', 'file'), () => service.open('docs', 'directory'));
        const rows = JSON.parse(fs.readFileSync(path.join(staticRoot, last().datasetUrl), 'utf8'));
        assert.equal(last().target.relativePath, 'docs');
        assert.deepEqual(rows.map((row) => row[last().treeField]), ['docs/readme.ts'], 'every row has the path the city is built on');
    } finally {
        project.cleanup();
    }
});

test('a jump that fails goes back to what the table shows, not to a jump that was overtaken', async () => {
    const project = makeProject();
    try {
        const analyzer = fakeAnalyzer();
        let release;
        analyzer.analyzeFiles = () => new Promise((resolve) => { release = () => resolve([]); });
        analyzer.analyzeFunctions = async () => { throw new Error('boom'); };
        const { service, last } = makeService(project, { analyzer });
        const overtaken = service.open('src', 'directory');
        await assert.rejects(service.open('src/a.ts', 'file'), /boom/);
        release?.();
        await overtaken;
        assert.equal(last().status, 'error');
        assert.equal(last().target.relativePath, '', 'the table never left the project');
        assert.equal(last().atHome, true);
    } finally {
        project.cleanup();
    }
});

test('a slow jump publishes the loading state; the classic analysis picked from the menu becomes home', async () => {
    const project = makeProject();
    try {
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const analyzer = { ...fakeAnalyzer(), analyzeFiles: async (files) => { await gate; return files.map((f) => ({ filePath: f, fileName: path.basename(f) })); } };
        const { service, published, last } = makeService(project, { analyzer, loadingDelayMs: 5 });
        const jump = service.open('src', 'directory');
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(last().status, 'loading');
        assert.deepEqual(last().pending, { kind: 'directory', relativePath: 'src' });
        release();
        await jump;
        assert.equal(last().status, 'ready');
        assert.ok(published.some((e) => e.status === 'loading'));

        service.noteHomeShown();
        assert.equal(last().atHome, true);
        assert.equal(last().canBack, true);
    } finally {
        project.cleanup();
    }
});

// ── bridge and host entry ───────────────────────────────────────────

test('the bridge routes the drilldown messages and answers a refusal to the requester only', async () => {
    const { DrillDownBridge } = out('server', 'analysis', 'drillDownBridge.js');
    const calls = [];
    const service = {
        open: async (p, kind) => { calls.push(['open', p, kind]); },
        goto: async (p, kind) => { calls.push(['goto', p, kind]); },
        back: async () => { calls.push(['back']); },
        forward: async () => { calls.push(['forward']); },
        goHome: async () => { throw new DrillRequestError('nope'); },
        publishCurrent: () => { calls.push(['state']); },
    };
    const sent = [];
    const context = { send: (message) => sent.push(message) };
    const bridge = new DrillDownBridge(() => service);
    assert.equal(await bridge.handleMessage(context, { type: DRILL_DOWN_MESSAGES.open, payload: { path: '/p/src', kind: 'file' } }), true);
    await bridge.handleMessage(context, { type: DRILL_DOWN_MESSAGES.goto, payload: { relativePath: 'src', kind: 'weird' } });
    await bridge.handleMessage(context, { type: DRILL_DOWN_MESSAGES.back });
    await bridge.handleMessage(context, { type: DRILL_DOWN_MESSAGES.state });
    assert.deepEqual(calls, [['open', '/p/src', 'file'], ['goto', 'src', 'directory'], ['back'], ['state']]);
    assert.equal(await bridge.handleMessage(context, { type: 'toString' }), false);
    await bridge.handleMessage(context, { type: DRILL_DOWN_MESSAGES.home });
    assert.deepEqual(sent, [{ type: DRILL_DOWN_MESSAGES.error, payload: { message: 'nope' } }]);

    const absent = new DrillDownBridge(() => null);
    await absent.handleMessage(context, { type: DRILL_DOWN_MESSAGES.back });
    assert.match(sent.at(-1).payload.message, /not available/);
});

test('the host entry asks only the running scenes that cover the target', () => {
    const { drillKindOf, drillDownInScenes } = out('server', 'analysis', 'sceneDrillDown.js');
    const { getActiveServerRegistry } = out('server', 'registry', 'activeServerRegistry.js');
    const project = makeProject();
    const registry = getActiveServerRegistry();
    const original = registry.getServersByStatus;
    try {
        assert.equal(drillKindOf(path.join(project.root, 'src')), 'directory');
        assert.equal(drillKindOf(path.join(project.root, 'src', 'a.ts')), 'file');
        assert.equal(drillKindOf(path.join(project.root, 'nope')), null);
        const asked = [];
        registry.getServersByStatus = () => [
            { id: 's1', serverInstance: { drillDownInScene: (p, kind) => { asked.push(['s1', kind]); return true; } } },
            { id: 's2', serverInstance: { drillDownInScene: () => false } },
            { id: 's3', serverInstance: {} },
        ];
        assert.equal(drillDownInScenes(path.join(project.root, 'src', 'a.ts')), 1);
        assert.deepEqual(asked, [['s1', 'file']]);
        assert.equal(drillDownInScenes(path.join(project.root, 'src'), ['s2']), 0);
        assert.equal(drillDownInScenes(path.join(project.root, 'missing')), 0);
    } finally {
        registry.getServersByStatus = original;
        project.cleanup();
    }
});

test('the wiring makes home current only when the room really leaves the drilled view', async () => {
    const { wireDrillDown, releaseDrillDown } = out('server', 'analysis', 'drillDownHostWiring.js');
    const { analysisRefreshCoordinator } = out('analysis', 'refresh', 'analysisRefreshCoordinator.js');
    const project = makeProject();
    const sessionId = `drill-wiring-${Date.now()}`;
    const disposables = [];
    const published = [];
    try {
        const slot = wireDrillDown({
            enabled: true,
            session: { targetType: 'directory', targetPath: project.root, isDeep: true, savedFilesPath: project.root, filesToHash: [] },
            sessionId,
            staticRoot: path.join(project.root, '.static'),
            context: {},
            publish: (entity) => published.push(entity),
            // What the host does: the table switch goes through the coordinator.
            activate: (mode) => { analysisRefreshCoordinator.changeActiveMode(sessionId, mode); },
            disposables,
            analyzer: fakeAnalyzer(),
            readSessionSeed: () => null,
            resolveChart: async () => ({ chartId: 'boats', mapping: {} }),
            workspaceFolders: [project.root],
        });
        analysisRefreshCoordinator.changeActiveMode(sessionId, 'single');
        await slot.service.open('src', 'directory');
        await slot.service.open('src/a.ts', 'file');
        await slot.service.back();
        assert.equal(slot.service.current.relativePath, 'src', 'a snapshot published by a jump is not a move home');

        analysisRefreshCoordinator.changeActiveMode(sessionId, 'single');
        assert.equal(published.at(-1).atHome, true, 'the Analyses menu took the room home');
        assert.equal(published.at(-1).canBack, true);
        await slot.service.back();
        assert.equal(slot.service.current.relativePath, 'src');
        releaseDrillDown(slot);
    } finally {
        disposables.forEach((dispose) => dispose());
        analysisRefreshCoordinator.disposeSession(sessionId);
        project.cleanup();
    }
});

test('a save while the table is drilled re-analyses in the background and refreshes the drilled view', async () => {
    const { wireDrillDown, releaseDrillDown } = out('server', 'analysis', 'drillDownHostWiring.js');
    const { analysisRefreshCoordinator } = out('analysis', 'refresh', 'analysisRefreshCoordinator.js');
    const { analysisUpdateEvents } = out('analysis', 'refresh', 'analysisUpdateEvents.js');
    const project = makeProject();
    const sessionId = `drill-watch-${Date.now()}`;
    const disposables = [];
    const published = [];
    const classicBatches = [];
    // What the session's watcher registers: the classic refresh, which rewrites data.json and says so.
    disposables.push(analysisRefreshCoordinator.registerHandler(sessionId, 'single', async (batch) => {
        classicBatches.push(batch);
        analysisUpdateEvents.emit({ sessionId, targetPath: project.root, updatedAt: new Date().toISOString() });
    }));
    try {
        const slot = wireDrillDown({
            enabled: true,
            session: { targetType: 'directory', targetPath: project.root, isDeep: true, savedFilesPath: project.root, filesToHash: [] },
            sessionId,
            staticRoot: path.join(project.root, '.static'),
            context: {},
            publish: (entity) => published.push(entity),
            activate: (mode) => { analysisRefreshCoordinator.changeActiveMode(sessionId, mode); },
            disposables,
            analyzer: sizeAnalyzer(),
            watchTarget: () => () => undefined,
            readSessionSeed: () => null,
            resolveChart: async () => ({ chartId: 'boats', mapping: {} }),
            workspaceFolders: [project.root],
        });
        await slot.service.open('src', 'directory');
        assert.equal(analysisRefreshCoordinator.getViewState(sessionId).mode, 'drill-down');
        const before = published.length;

        const edited = project.write('src/a.ts', 'export const a = 1;\nexport const more = 2;\n');
        analysisRefreshCoordinator.publishChanges(sessionId, { changedFiles: [edited], addedFiles: [], removedFiles: [] });
        await new Promise((resolve) => setTimeout(resolve, 700));

        assert.equal(classicBatches.length, 1, 'the classic refresh ran although the drilled view is the active one');
        assert.deepEqual(classicBatches[0].changedFiles, [edited]);
        assert.ok(published.length > before, 'the drilled view was published again');
        assert.equal(published.at(-1).target.relativePath, 'src', 'still on the drilled folder');
        assert.equal(published.at(-1).atHome, false);
        releaseDrillDown(slot);
    } finally {
        disposables.forEach((dispose) => dispose());
        analysisRefreshCoordinator.disposeSession(sessionId);
        project.cleanup();
    }
});

test('a save is not covered by the old row of the session while its re-analysis runs', async () => {
    const { wireDrillDown, releaseDrillDown } = out('server', 'analysis', 'drillDownHostWiring.js');
    const { analysisRefreshCoordinator } = out('analysis', 'refresh', 'analysisRefreshCoordinator.js');
    const { analysisUpdateEvents } = out('analysis', 'refresh', 'analysisUpdateEvents.js');
    const project = makeProject();
    const sessionId = `drill-stale-seed-${Date.now()}`;
    const saved = path.join(project.root, '.saved');
    const analyzer = sizeAnalyzer();
    const files = ['src/a.ts', 'src/b.ts', 'src/util/c.ts'].map((name) => path.join(project.root, name));
    const session = { targetType: 'directory', targetPath: project.root, isDeep: true, savedFilesPath: saved, filesToHash: [] };
    // As the session's watcher does: the hashes first, data.json when Python ends.
    const readHashes = async () => { session.filesToHash = await Promise.all(files.map(async (filePath) => ({ filePath, hash: await realIo.hash(filePath), ...await realIo.stat(filePath) }))); };
    const writeRows = async () => fs.writeFileSync(path.join(saved, 'data.json'), JSON.stringify(await analyzer.analyzeFiles(files)));
    fs.mkdirSync(saved, { recursive: true });
    await readHashes();
    await writeRows();
    let python;
    const disposables = [analysisRefreshCoordinator.registerHandler(sessionId, 'single', async () => {
        await new Promise((resolve) => { python = resolve; });
        await writeRows();
        analysisUpdateEvents.emit({ sessionId, targetPath: project.root, updatedAt: new Date().toISOString() });
    })];
    const published = [];
    try {
        const slot = wireDrillDown({
            enabled: true,
            session,
            sessionId,
            staticRoot: path.join(project.root, '.static'),
            context: { globalState: { get: (_key, fallback) => fallback, update: async () => undefined } },
            publish: (entity) => published.push(entity),
            activate: (mode) => { analysisRefreshCoordinator.changeActiveMode(sessionId, mode); },
            disposables,
            analyzer,
            watchTarget: () => () => undefined,
            resolveChart: async () => ({ chartId: 'boats', mapping: {} }),
            workspaceFolders: [project.root],
        });
        const linesOfA = () => JSON.parse(fs.readFileSync(path.join(project.root, '.static', published.at(-1).datasetUrl), 'utf8')).find((row) => row.fileName === 'a.ts').totalLines;
        await slot.service.open('src', 'directory');

        const edited = project.write('src/a.ts', 'export const a = 1;\nexport const more = 2;\n');
        await readHashes();
        analysisRefreshCoordinator.publishChanges(sessionId, { changedFiles: [edited], addedFiles: [], removedFiles: [] });
        // The drilled folder's own watcher does not wait for the session's Python.
        await slot.service.handleSourcesChanged();
        assert.equal(linesOfA(), fs.statSync(edited).size, 'the drilled folder shows the saved file');

        python();
        await new Promise((resolve) => setTimeout(resolve, 600));
        assert.equal(linesOfA(), fs.statSync(edited).size, 'and still does once data.json is written');
        assert.deepEqual(analysisRefreshCoordinator.getUnappliedFiles(sessionId, 'single'), []);
        releaseDrillDown(slot);
    } finally {
        disposables.forEach((dispose) => dispose());
        analysisRefreshCoordinator.disposeSession(sessionId);
        project.cleanup();
    }
});

test('the drilled target is watched itself: a save refreshes a drilled file without the session watcher, and an unchanged refresh publishes nothing', async () => {
    const { wireDrillDown, releaseDrillDown } = out('server', 'analysis', 'drillDownHostWiring.js');
    const { analysisRefreshCoordinator } = out('analysis', 'refresh', 'analysisRefreshCoordinator.js');
    const project = makeProject();
    const sessionId = `drill-target-watch-${Date.now()}`;
    const disposables = [];
    const published = [];
    const analyzer = sizeAnalyzer();
    try {
        const slot = wireDrillDown({
            enabled: true,
            session: { targetType: 'directory', targetPath: project.root, isDeep: true, savedFilesPath: path.join(project.root, '.saved'), filesToHash: [] },
            sessionId,
            staticRoot: path.join(project.root, '.static'),
            context: {},
            publish: (entity) => published.push(entity),
            activate: (mode) => { analysisRefreshCoordinator.changeActiveMode(sessionId, mode); },
            disposables,
            analyzer,
            readSessionSeed: () => null,
            resolveChart: async () => ({ chartId: 'boats', mapping: {} }),
            workspaceFolders: [project.root],
        });
        await slot.service.open('src/a.ts', 'file');
        const before = published.length;
        const analysedBefore = analyzer.calls.functions.length;

        // Nothing but the file itself changes: no session watcher, no coordinator change.
        // macOS (FSEvents) can drop a write landing right after the watch starts,
        // so the save is repeated, a little longer each time, until one is seen.
        const deadline = Date.now() + 15000;
        for (let attempt = 1; published.length === before && Date.now() < deadline; attempt += 1) {
            project.write('src/a.ts', `export const a = 1;\nexport function g() { return 2; }\n${'//\n'.repeat(attempt)}`);
            const until = Date.now() + 1500;
            while (published.length === before && Date.now() < until) {
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
        }
        assert.ok(published.length > before, 'the drilled file was refreshed from its own watcher');
        assert.equal(published.at(-1).target.relativePath, 'src/a.ts');
        await new Promise((resolve) => setTimeout(resolve, 700));
        const analysedAfter = analyzer.calls.functions.length;
        assert.ok(analysedAfter > analysedBefore, 'its functions were analysed again');

        const settled = published.length;
        await slot.service.handleSourcesChanged();
        assert.equal(published.length, settled, 'a second refresh with the same rows publishes nothing');

        // A sibling file does not touch a drilled file.
        project.write('src/b.ts', 'export const b = 22;\n');
        await new Promise((resolve) => setTimeout(resolve, 900));
        assert.equal(analyzer.calls.functions.length, analysedAfter, 'a sibling\'s save is not this file');
        releaseDrillDown(slot);
    } finally {
        disposables.forEach((dispose) => dispose());
        analysisRefreshCoordinator.disposeSession(sessionId);
        project.cleanup();
    }
});

test('what changed in an opened folder while auto-analysis was off shows when it is on again', async () => {
    const { wireDrillDown, releaseDrillDown } = out('server', 'analysis', 'drillDownHostWiring.js');
    const { analysisRefreshCoordinator } = out('analysis', 'refresh', 'analysisRefreshCoordinator.js');
    const { AnalysisConfigurationStorage } = out('analysis', 'configuration', 'analysisConfigurationStorage.js');
    const getInstance = AnalysisConfigurationStorage.getInstance;
    let enabled = false;
    AnalysisConfigurationStorage.getInstance = () => ({
        getAutoAnalysisEnabled: async () => enabled,
        loadConfiguration: async () => ({ autoAnalysisDelay: { type: 'RealTime' } }),
    });
    const project = makeProject();
    const sessionId = `drill-paused-${Date.now()}`;
    const disposables = [];
    const published = [];
    let changedOnDisk;
    try {
        const slot = wireDrillDown({
            enabled: true,
            session: { targetType: 'directory', targetPath: project.root, isDeep: true, savedFilesPath: project.root, filesToHash: [] },
            sessionId,
            staticRoot: path.join(project.root, '.static'),
            context: {},
            publish: (entity) => published.push(entity),
            activate: (mode) => { analysisRefreshCoordinator.changeActiveMode(sessionId, mode); },
            disposables,
            analyzer: sizeAnalyzer(),
            watchTarget: (_path, _kind, onChange) => { changedOnDisk = onChange; return () => undefined; },
            readSessionSeed: () => null,
            resolveChart: async () => ({ chartId: 'boats', mapping: {} }),
            workspaceFolders: [project.root],
        });
        await slot.service.open('src', 'directory');
        const before = published.length;
        project.write('src/a.ts', 'export const a = 1;\nexport const more = 2;\n');
        changedOnDisk();
        await new Promise((resolve) => setTimeout(resolve, 600));
        assert.equal(published.length, before, 'off: the table does not follow');
        enabled = true;
        for (const end = Date.now() + 8000; published.length === before && Date.now() < end;) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.ok(published.length > before, 'on again: it catches up');
        releaseDrillDown(slot);
    } finally {
        AnalysisConfigurationStorage.getInstance = getInstance;
        disposables.forEach((dispose) => dispose());
        analysisRefreshCoordinator.disposeSession(sessionId);
        project.cleanup();
    }
});

test('a folder opened from the scene has the files of its own analysis, and those that a save brought in', async () => {
    const { createPythonDrillAnalyzer } = out('server', 'analysis', 'drillDownHostWiring.js');
    const { DrillDatasetBuilder } = out('drilldown', 'drillDownDatasetBuilder.js');
    const project = makeProject();
    try {
        const saved = project.write('src/saved.css', '.a {}\n');
        ['src/styles.scss', 'src/App.jsx', 'src/theme.less'].forEach((name) => project.write(name, 'x\n'));
        const analyzed = [];
        const builder = new DrillDatasetBuilder({
            analyzer: {
                ...createPythonDrillAnalyzer({}),
                analyzeFiles: async (files) => {
                    analyzed.push(...files.map((file) => path.basename(file)));
                    return files.map((filePath) => ({ filePath, relativePath: path.basename(filePath), totalLines: 1 }));
                },
            },
            readSessionSeed: () => ({ rows: [{ filePath: saved, fileName: 'saved.css', relativePath: 'src/saved.css', totalLines: 1 }], hashes: [] }),
            deep: true,
            batchSize: 20,
            caseInsensitive: false,
            staticRoot: path.join(project.root, '.static'),
        });
        const { rows } = await builder.compute(path.join(project.root, 'src'), 'directory', new AbortController().signal);
        assert.deepEqual(rows.map((row) => row.relativePath).sort(), ['a.ts', 'b.ts', 'saved.css', 'util/c.ts']);
        assert.deepEqual(analyzed.filter((name) => !name.endsWith('.ts') && name !== 'saved.css'), [], 'nothing else is sent to Python');
    } finally {
        project.cleanup();
    }
});

test('the heat of an opened folder has one scale, whatever is measured again', async () => {
    const { createPythonDrillAnalyzer } = out('server', 'analysis', 'drillDownHostWiring.js');
    const { DrillDatasetBuilder } = out('drilldown', 'drillDownDatasetBuilder.js');
    const project = makeProject();
    const commits = { 'a.ts': 1, 'b.ts': 4, 'c.ts': 2 };
    let sessionRows = [];
    const builder = () => new DrillDatasetBuilder({
        analyzer: {
            ...createPythonDrillAnalyzer({}),
            // As Python answers: the heat is against the hottest file of what it was asked for.
            analyzeFiles: async (files) => {
                const recent = files.map((file) => commits[path.basename(file)]);
                return files.map((filePath, index) => ({ filePath, fileName: path.basename(filePath), recentCommits: recent[index], heat: recent[index] / Math.max(...recent) }));
            },
        },
        readSessionSeed: () => ({ rows: sessionRows, hashes: [] }),
        deep: true, batchSize: 1, caseInsensitive: false, staticRoot: path.join(project.root, '.static'),
    });
    const heats = async () => Object.fromEntries((await builder().compute(path.join(project.root, 'src'), 'directory', new AbortController().signal)).rows.map((row) => [row.fileName, row.heat]));
    try {
        assert.deepEqual(await heats(), { 'a.ts': 0.25, 'b.ts': 1, 'c.ts': 0.5 });
        sessionRows = [{ filePath: path.join(project.root, 'docs', 'readme.ts'), fileName: 'readme.ts', recentCommits: 8, heat: 1 }];
        assert.deepEqual(await heats(), { 'a.ts': 0.125, 'b.ts': 0.5, 'c.ts': 0.25 }, 'the scale of the city it was opened from');
    } finally {
        project.cleanup();
    }
});

/** A project that is only a list of files: nothing of it is on the disk. */
function listedAnalyzer(root, names) {
    const calls = [];
    return {
        ...fakeAnalyzer(),
        batches: calls,
        listFolderFiles: async () => names.map((name) => path.join(root, ...name.split('/'))),
        analyzeFiles: async (files) => {
            calls.push(files.length);
            return files.map((filePath) => ({ filePath, fileName: path.basename(filePath), totalLines: 1 }));
        },
        io: { stat: async () => ({ size: 1, mtimeMs: 1, ctimeMs: 1 }), hash: async (file) => file },
    };
}

test('a big folder opened from a file starts Python a few times, and keeps what was measured when it is stopped', async () => {
    const project = makeProject();
    try {
        const names = Array.from({ length: 3037 }, (_, index) => `src/f${String(index).padStart(4, '0')}.ts`);
        const analyzer = listedAnalyzer(project.root, names);
        const { service, last } = makeService(project, { analyzer });
        await service.open('src', 'directory');
        assert.equal(last().rowCount, 3037);
        assert.ok(analyzer.batches.length <= 4, `Python was started ${analyzer.batches.length} times`);

        const stopped = listedAnalyzer(project.root, names);
        const measure = stopped.analyzeFiles;
        const second = makeService(project, { analyzer: stopped });
        stopped.analyzeFiles = async (files, signal) => {
            const rows = await measure(files, signal);
            if (stopped.batches.length === 2) {
                stopped.analyzeFiles = measure;
                await second.service.goHome();
                throw new Error('killed');
            }
            return rows;
        };
        await second.service.open('src', 'directory');
        const [first] = stopped.batches;
        stopped.batches.length = 0;
        await second.service.open('src', 'directory');
        assert.equal(second.last().rowCount, 3037);
        assert.equal(second.last().reusedCount, first, 'the first group is not measured again');
    } finally {
        project.cleanup();
    }
});

test('a folder over the limit opens with the files, and in the order, of its own analysis, and says it', async () => {
    const project = makeProject();
    try {
        // As the folders are read: the files of `b` stand between those of the folder over it.
        const inside = Array.from({ length: 5000 }, (_, index) => `src/b/f${String(index).padStart(4, '0')}.ts`);
        const analyzer = listedAnalyzer(project.root, ['src/a.ts', ...inside, 'src/b-c/late.ts', 'src/b.ts', 'src/z.ts']);
        const { service, staticRoot, last } = makeService(project, { analyzer });
        await service.open('src', 'directory');
        const rows = JSON.parse(fs.readFileSync(path.join(staticRoot, ...last().datasetUrl.split('/')), 'utf8'));
        const names = rows.map((row) => row.relativePath);
        assert.equal(names.length, 5000);
        assert.deepEqual(names.filter((name) => !name.startsWith('b/')), ['a.ts', 'b.ts', 'z.ts'], 'the files of a folder go before its subfolders');
        assert.deepEqual(names, [...names].sort());
        assert.equal(last().message, '5,000 of 5,004 source files: the others are not shown. Open a subfolder to see them.');
    } finally {
        project.cleanup();
    }
});
