const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require(path.join(projectRoot, 'test', 'helpers', 'fakeVscode.cjs'));

// Characterization of DependencyGraphService.analyzeFileScope (ROADMAP
// W4-T17, hotspots-ts/CPLX-20): which file it resolves for each session
// type, the containment refusal, the content-hash cache (a hit re-stamps and
// re-writes, a content change evicts the old entries), the dataset it
// shapes, the file it writes, and the Python call. Runs the real service from
// out/ with the session and the Python runner stubbed.

async function withService(sessionOf, callback) {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-depscope-')));
    // A .git marker makes the project root the temp root, wherever tmp lives.
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, 'src', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'a.py'), 'import b\n');
    fs.writeFileSync(path.join(root, 'src', 'pkg', 'b.py'), 'x = 1\n');
    const staticRoot = path.join(root, 'static');
    const context = fakeExtensionContext();
    const fake = createFakeVscode();
    const pythonCalls = [];
    try {
        return await withFakeVscode(fake, async ({ requireOut }) => {
            const { DependencyGraphService } = requireOut('core/dependencies/dependencyGraphService.js');
            // The ExecutePython class the service already loaded.
            const { ExecutePython } = require(path.join(projectRoot, 'out', 'core', 'analysis', 'python', 'executePython.js'));
            let respond = (target) => ({ nodes: [{ id: path.basename(target) }], edges: [], extra: 'kept' });
            ExecutePython.prototype.executeDependencyAnalysis = async function (...args) {
                pythonCalls.push(args.map((arg) => (typeof arg === 'string' ? arg.split(root).join('<root>') : arg)));
                return respond(args[0]);
            };
            const service = new DependencyGraphService(context, 's1', staticRoot);
            service.getSession = () => sessionOf(root);
            const progress = [];
            const run = async (relativePath) => {
                try {
                    const dataset = await service.analyzeFileScope(relativePath, (message) => progress.push(message));
                    const { generatedAt, ...rest } = dataset;
                    assert.match(generatedAt, /^\d{4}-\d\d-\d\dT/);
                    return rest;
                } catch (error) {
                    return { error: error.message };
                }
            };
            const written = () => fs.existsSync(path.join(staticRoot, 'dependencies'))
                ? fs.readdirSync(path.join(staticRoot, 'dependencies')).sort()
                : [];
            return await callback({ service, staticRoot, run, root, pythonCalls, progress, written, setResponse: (fn) => { respond = fn; } });
        });
    } finally {
        context.cleanup();
        fs.rmSync(root, { recursive: true, force: true });
    }
}

const directorySession = (root) => ({ targetType: 'directory', targetPath: path.join(root, 'src') });
const fileSession = (root) => ({ targetType: 'file', targetPath: path.join(root, 'src', 'a.py') });

test('directory session: resolves the relative path, shapes and writes the dataset, then serves the cache', async () => {
    await withService(directorySession, async ({ run, root, pythonCalls, progress, written }) => {
        const first = await run('pkg/b.py');
        assert.deepEqual(first, {
            nodes: [{ id: 'b.py' }],
            edges: [],
            extra: 'kept',
            schemaVersion: 2,
            revision: 1,
            sourceRevision: 0,
            targetType: 'file',
            targetRelativePath: 'pkg/b.py',
        });
        assert.deepEqual(pythonCalls, [[path.join('<root>', 'src', 'pkg', 'b.py'), 'file', false, undefined, undefined, '<root>']]);
        assert.deepEqual(progress, ['Analyzing symbols and calls in the selected file...']);
        assert.deepEqual(written(), ['dependency-scope-1.json']);
        const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'static', 'dependencies', 'dependency-scope-1.json'), 'utf8'));
        assert.equal(onDisk.revision, 1);

        // Same content: no Python, a new revision, written again, no progress message.
        const second = await run('pkg/b.py');
        assert.deepEqual(second, { ...first, revision: 2 });
        assert.equal(pythonCalls.length, 1);
        assert.equal(progress.length, 1);
        assert.deepEqual(written(), ['dependency-scope-1.json', 'dependency-scope-2.json']);

        // Changed content: analysed again, and the old entry is evicted...
        fs.writeFileSync(path.join(root, 'src', 'pkg', 'b.py'), 'x = 2\n');
        assert.equal((await run('pkg/b.py')).revision, 3);
        assert.equal(pythonCalls.length, 2);
        // ...so going back to the first content analyses a third time.
        fs.writeFileSync(path.join(root, 'src', 'pkg', 'b.py'), 'x = 1\n');
        assert.equal((await run('pkg/b.py')).revision, 4);
        assert.equal(pythonCalls.length, 3);
        // Another file keeps its own cache entry.
        await run('a.py');
        await run('a.py');
        assert.equal(pythonCalls.length, 4);
    });
});

test('directory session: a Windows-style relative path is reported with forward slashes', async () => {
    await withService(directorySession, async ({ run }) => {
        const result = await run(['pkg', 'b.py'].join(path.sep));
        assert.equal(result.targetRelativePath, 'pkg/b.py');
    });
});

test('file session: always the session file, whatever path is asked for', async () => {
    await withService(fileSession, async ({ run, pythonCalls }) => {
        const result = await run('pkg/b.py');
        assert.equal(result.targetRelativePath, 'a.py');
        assert.deepEqual(pythonCalls[0].slice(0, 2), [path.join('<root>', 'src', 'a.py'), 'file']);
        assert.equal((await run(undefined)).targetRelativePath, 'a.py');
    });
});

test('anything outside the analysis, missing, or not a file is refused before Python runs', async () => {
    await withService(directorySession, async ({ run, pythonCalls, written }) => {
        const refusal = { error: 'The requested dependency file is outside the active analysis.' };
        for (const requested of ['../outside.py', '..', 'missing.py', 'pkg', '', undefined, path.join(path.sep, 'etc', 'hosts')]) {
            assert.deepEqual(await run(requested), refusal, String(requested));
        }
        assert.deepEqual(pythonCalls, []);
        assert.deepEqual(written(), []);
    });
});

test('an invalid Python dataset is an error carrying its message, and nothing is cached or written', async () => {
    await withService(directorySession, async ({ run, pythonCalls, written, setResponse }) => {
        setResponse(() => ({ error: true, message: 'parser crashed' }));
        assert.deepEqual(await run('a.py'), { error: 'parser crashed' });
        setResponse(() => ({ nodes: [] }));
        assert.deepEqual(await run('a.py'), { error: 'File dependency analysis returned an invalid dataset.' });
        setResponse(() => null);
        assert.deepEqual(await run('a.py'), { error: 'File dependency analysis returned an invalid dataset.' });
        assert.deepEqual(written(), []);
        setResponse((target) => ({ nodes: [], edges: [{ from: path.basename(target) }] }));
        assert.equal((await run('a.py')).revision, 1);
        assert.equal(pythonCalls.length, 4);
    });
});

test('DEPGRAPH-9: only the newest two scope files stay on disk, written as compact JSON', async () => {
    await withService(directorySession, async ({ run, root, written }) => {
        for (let index = 0; index < 5; index += 1) {
            await run('pkg/b.py');
        }
        assert.deepEqual(written(), ['dependency-scope-4.json', 'dependency-scope-5.json']);
        const text = fs.readFileSync(path.join(root, 'static', 'dependencies', 'dependency-scope-5.json'), 'utf8');
        assert.equal(text.includes('\n'), false, 'compact');
        assert.equal(JSON.parse(text).revision, 5);
    });
});

test('DEPGRAPH-9: pruning keeps the newest revisions by number, per prefix, and ignores other files', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-prune-'));
    try {
        for (const name of ['dependency-graph-9.json', 'dependency-graph-10.json', 'dependency-graph-2.json',
            'dependency-scope-1.json', 'dependency-graph-x.json', 'notes.txt']) {
            fs.writeFileSync(path.join(directory, name), '{}');
        }
        const { pruneDatasetRevisions } = await withFakeVscode(createFakeVscode(), async ({ requireOut }) => requireOut('core/dependencies/dependencyGraphService.js'));
        assert.deepEqual(await pruneDatasetRevisions(directory, 'dependency-graph-'), ['dependency-graph-2.json']);
        assert.deepEqual(fs.readdirSync(directory).sort(), [
            'dependency-graph-10.json', 'dependency-graph-9.json', 'dependency-graph-x.json', 'dependency-scope-1.json', 'notes.txt',
        ]);
        assert.deepEqual(await pruneDatasetRevisions(path.join(directory, 'missing'), 'dependency-graph-'), []);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('#110: a re-created service continues the revision counter after the files on disk', async () => {
    const { highestDatasetRevision } = await withFakeVscode(createFakeVscode(), async ({ requireOut }) => requireOut('core/dependencies/dependencyGraphService.js'));
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-revision-'));
    try {
        assert.equal(highestDatasetRevision(path.join(empty, 'missing')), 0);
        for (const name of ['dependency-graph-7.json', 'dependency-scope-12.json', 'dependency-graph-x.json',
            'dependency-graph-99.json.tmp', 'other-50.json']) {
            fs.writeFileSync(path.join(empty, name), '{}');
        }
        assert.equal(highestDatasetRevision(empty), 12);
    } finally {
        fs.rmSync(empty, { recursive: true, force: true });
    }

    await withService(directorySession, async ({ run, root, written }) => {
        // A previous service on the same static root left revisions 40 and 41.
        await run('pkg/b.py');
        const directory = path.join(root, 'static', 'dependencies');
        fs.rmSync(directory, { recursive: true, force: true });
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, 'dependency-scope-40.json'), '{}');
        fs.writeFileSync(path.join(directory, 'dependency-graph-41.json'), '{}');
        const { DependencyGraphService } = require(path.join(projectRoot, 'out', 'core', 'dependencies', 'dependencyGraphService.js'));
        const service = new DependencyGraphService(fakeExtensionContext(), 's2', path.join(root, 'static'));
        service.getSession = () => directorySession(root);
        const dataset = await service.analyzeFileScope('pkg/b.py');
        assert.equal(dataset.revision, 42);
        // The file just written survives the pruning that follows it.
        assert.deepEqual(written(), ['dependency-graph-41.json', 'dependency-scope-40.json', 'dependency-scope-42.json']);
    });
});

test('a file graph is made again after the project changed around it', async () => {
    await withService(directorySession, async ({ root, pythonCalls, setResponse }) => {
        const { DependencyGraphService } = require(path.join(projectRoot, 'out', 'core', 'dependencies', 'dependencyGraphService.js'));
        const service = new DependencyGraphService(fakeExtensionContext(), 's1', path.join(root, 'static'));
        service.getSession = () => directorySession(root);
        setResponse(() => ({ nodes: [{ id: 'external:b' }], edges: [] }));
        assert.equal((await service.analyzeFileScope('a.py')).nodes[0].id, 'external:b');
        // b.py is created: a.py itself has not changed, what it imports has.
        setResponse(() => ({ nodes: [{ id: 'file:b.py' }], edges: [] }));
        await service.analyze({ sourceRevision: 1, changedFiles: [], addedFiles: ['b.py'], removedFiles: [], forceFullScan: false });
        assert.equal((await service.analyzeFileScope('a.py')).nodes[0].id, 'file:b.py');
        assert.equal(pythonCalls.length, 3);
    });
});

test('changes that arrive during a run are analysed after it, not lost in it', async () => {
    await withService(directorySession, async ({ root, setResponse }) => {
        const { DependencyGraphService } = require(path.join(projectRoot, 'out', 'core', 'dependencies', 'dependencyGraphService.js'));
        const service = new DependencyGraphService(fakeExtensionContext(), 's1', path.join(root, 'static'));
        service.getSession = () => directorySession(root);
        let finish;
        let runs = 0;
        setResponse(() => {
            runs += 1;
            const answer = { nodes: [{ id: `run-${runs}` }], edges: [] };
            return runs === 1 ? new Promise((resolve) => { finish = () => resolve(answer); }) : answer;
        });
        const first = service.analyze();
        const joined = service.analyze();
        while (!finish) {
            await new Promise((resolve) => { setTimeout(resolve, 5); });
        }
        const refresh = service.analyze({ sourceRevision: 7, changedFiles: ['a.py'], addedFiles: [], removedFiles: [], forceFullScan: false });
        finish();
        assert.equal((await first).nodes[0].id, 'run-1');
        assert.equal((await joined).nodes[0].id, 'run-1', 'a plain start still joins the run');
        const refreshed = await refresh;
        assert.equal(refreshed.nodes[0].id, 'run-2');
        assert.equal(refreshed.sourceRevision, 7);
    });
});

test('a file graph that was being made while the project changed is not kept', async () => {
    await withService(directorySession, async ({ root, setResponse }) => {
        const { DependencyGraphService } = require(path.join(projectRoot, 'out', 'core', 'dependencies', 'dependencyGraphService.js'));
        const service = new DependencyGraphService(fakeExtensionContext(), 's1', path.join(root, 'static'));
        service.getSession = () => directorySession(root);
        let finish;
        setResponse(() => new Promise((resolve) => { finish = () => resolve({ nodes: [{ id: 'external:b' }], edges: [] }); }));
        const early = service.analyzeFileScope('a.py');
        while (!finish) {
            await new Promise((resolve) => { setTimeout(resolve, 5); });
        }
        // b.py is created while Python is still reading a.py.
        setResponse(() => ({ nodes: [{ id: 'file:b.py' }], edges: [] }));
        await service.analyze({ sourceRevision: 1, changedFiles: [], addedFiles: ['b.py'], removedFiles: [], forceFullScan: false });
        finish();
        assert.equal((await early).nodes[0].id, 'external:b');
        assert.equal((await service.analyzeFileScope('a.py')).nodes[0].id, 'file:b.py');
    });
});

test('who reads dependency-graph.json while the next graph is written finds the one before, whole', async () => {
    await withService(directorySession, async ({ service, staticRoot }) => {
        await service.analyze();
        const file = path.join(staticRoot, 'dependency-graph.json');
        const { writeFile } = fs.promises;
        const found = [];
        fs.promises.writeFile = async (target, text, options) => {
            // As a big file: a part of it is on the disk first.
            await writeFile(target, String(text).slice(0, 10), options);
            found.push(fs.readFileSync(file, 'utf8'));
            await writeFile(target, text, options);
        };
        try {
            await service.analyze({ sourceRevision: 1, changedFiles: ['a.py'], addedFiles: [], removedFiles: [], forceFullScan: false });
        } finally {
            fs.promises.writeFile = writeFile;
        }
        assert.ok(found.length > 1);
        for (const text of found) {
            assert.equal(JSON.parse(text).revision, 1);
        }
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).revision, 2);
    });
});
