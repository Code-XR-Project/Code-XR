'use strict';

/**
 * Agent Flow function floors (docs/agent-flow/floors.md): which lines each
 * step wrote or read (Claude Code patches and read windows, ACP locations),
 * carried forward through later edits, matched with the file's functions as
 * they are now; new functions get the step that built them.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));

const { buildFloors, floorFunctions, mapLineThrough, functionIdentifier, MAX_FLOORS_PER_FILE } = out('agentFlowFloors.js');
const { touchFromPatch, touchFromCreatedContent, touchFromReadWindow } = out('lineTouches.js');
const { parseClaudeCodeTranscript } = out('claudeCodeTranscript.js');
const { AcpSessionEventMapper } = out('acpSessionEvents.js');
const { buildAgentFlowDataset } = out('agentFlowBuilder.js');
const { AgentFlowService } = out('agentFlowService.js');

const ROOT = '/work/demo';
const session = () => ({ id: 's', source: 'fixture', agent: 'Test', label: 'Test', startedAt: 0, updatedAt: 0, live: false });
const file = (index, path, extra = {}) => ({ index, path, created: false, deleted: false, ...extra });
const fn = (name, lineStart, lineEnd) => ({ name, lineStart, lineEnd });

// ---- line touches ----------------------------------------------------------------

test('a structured patch gives the added runs, the removal points and the removed identifiers', () => {
    const touch = touchFromPatch('/work/demo/a.ts', [{
        oldStart: 4, oldLines: 4, newStart: 4, newLines: 6,
        lines: [' ctx', '-const oldName = 1;', '+const newName = 1;', '+// two', '+// three', ' ctx', ' ctx'],
    }]);
    assert.deepEqual(touch.hunks[0].added, [[5, 7]]);
    assert.deepEqual(touch.hunks[0].removedAt, [5]);
    assert.ok(touch.removedIdentifiers.includes('oldName'));
    assert.equal(touchFromPatch('x', []), null);
    assert.equal(touchFromPatch('x', 'nope'), null);
});

test('a created file is all new lines; a read window is its lines', () => {
    assert.deepEqual(touchFromCreatedContent('a.ts', 'a\nb\nc\n').hunks[0], { oldStart: 0, oldLines: 0, newStart: 1, newLines: 3, added: [[1, 3]] });
    assert.deepEqual(touchFromReadWindow('a.ts', 60, 5), { path: 'a.ts', start: 60, end: 64 });
    assert.equal(touchFromReadWindow('a.ts', 0, 5), null);
});

test('Claude Code results carry their lines: Edit patch, Write create, Read window', () => {
    const lines = [
        { type: 'user', timestamp: '2026-12-01T10:00:00Z', message: { content: 'go' } },
        { type: 'assistant', timestamp: '2026-12-01T10:00:01Z', message: { content: [
            { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/work/demo/a.ts', offset: 10, limit: 5 } },
            { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: '/work/demo/a.ts', old_string: 'x', new_string: 'y' } },
            { type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: '/work/demo/b.ts', content: 'a\nb' } },
        ] } },
        { type: 'user', timestamp: '2026-12-01T10:00:02Z', toolUseResult: { type: 'text', file: { filePath: '/work/demo/a.ts', startLine: 10, numLines: 5, totalLines: 90 } },
            message: { content: [{ type: 'tool_result', tool_use_id: 'r1' }] } },
        { type: 'user', timestamp: '2026-12-01T10:00:03Z', toolUseResult: { filePath: '/work/demo/a.ts', structuredPatch: [{ oldStart: 20, oldLines: 1, newStart: 20, newLines: 1, lines: ['-x', '+y'] }] },
            message: { content: [{ type: 'tool_result', tool_use_id: 'e1' }] } },
        { type: 'user', timestamp: '2026-12-01T10:00:04Z', toolUseResult: { type: 'create', filePath: '/work/demo/b.ts', content: 'a\nb', structuredPatch: [] },
            message: { content: [{ type: 'tool_result', tool_use_id: 'w1' }] } },
    ].map((entry) => JSON.stringify(entry)).join('\n');
    const { events } = parseClaudeCodeTranscript(lines);
    const done = events.filter((event) => event.type === 'step' && event.status === 'done');
    assert.deepEqual(done[0].lines, [{ path: '/work/demo/a.ts', start: 10, end: 14 }]);
    assert.deepEqual(done[1].lines[0].hunks[0].added, [[20, 20]]);
    assert.deepEqual(done[2].lines[0].hunks[0].added, [[1, 2]]);
});

test('ACP tools touch the line their location names, and a created file is all new', () => {
    const mapper = new AcpSessionEventMapper();
    const [edit] = mapper.map({ type: 'tool', id: 't1', toolKind: 'edit', status: 'completed', locations: [{ path: '/work/demo/a.ts', line: 42 }] }, 1);
    assert.deepEqual(edit.lines, [{ path: '/work/demo/a.ts', start: 42, end: 42 }]);
    const [create] = mapper.map({ type: 'tool', id: 't2', toolKind: 'edit', status: 'completed', content: [{ type: 'diff', path: '/work/demo/n.ts', oldText: null, newText: 'a\nb\nc' }] }, 2);
    assert.deepEqual(create.lines[0].hunks[0].added, [[1, 3]]);
    const [run] = mapper.map({ type: 'tool', id: 't3', toolKind: 'execute', locations: [{ path: '/work/demo/a.ts', line: 3 }] }, 3);
    assert.equal(run.lines, undefined, 'only reads and writes light floors');
});

// ---- floors model ------------------------------------------------------------------

test('floor functions are the outermost ones in source order; nested functions join their parent', () => {
    const floors = floorFunctions([fn('inner', 12, 14), fn('b', 30, 40), fn('outer', 10, 20), fn('a', 1, 5)]);
    assert.deepEqual(floors.map((entry) => entry.name), ['a', 'outer', 'b']);
    // An IIFE around a module's functions is opened up; a lone anonymous callback stays one floor.
    const module = floorFunctions([fn('(anonymous)', 1, 100), fn('one', 2, 10), fn('(anonymous)', 4, 6), fn('two', 12, 40), fn('(anonymous)', 120, 125)]);
    assert.deepEqual(module.map((entry) => `${entry.name}@${entry.lineStart}`), ['one@2', 'two@12', '(anonymous)@120']);
    assert.equal(functionIdentifier('Widget.render(props: Props)'), 'render');
    assert.equal(functionIdentifier('Foo::bar'), 'bar');
});

test('a line moves through an edit: below a hunk by its growth, inside it onto the new text', () => {
    const hunks = [{ oldStart: 10, oldLines: 2, newStart: 10, newLines: 5 }];
    assert.equal(mapLineThrough(5, hunks), 5);
    assert.equal(mapLineThrough(11, hunks), 11);
    assert.equal(mapLineThrough(20, hunks), 23);
    // Pure insertion after line 4.
    assert.equal(mapLineThrough(4, [{ oldStart: 4, oldLines: 0, newStart: 5, newLines: 3 }]), 4);
    assert.equal(mapLineThrough(5, [{ oldStart: 4, oldLines: 0, newStart: 5, newLines: 3 }]), 8);
});

test('a line the edit left alone moves exactly, also between the changes of one hunk', () => {
    // 1 a, 2 b, 3 c, 4 d, 5 e -> a, X, Y, b, c, D, e, with the context lines a patch carries.
    const { hunks } = touchFromPatch('x', [{ oldStart: 1, oldLines: 5, newStart: 1, newLines: 7, lines: [' a', '+X', '+Y', ' b', ' c', '-d', '+D', ' e'] }]);
    assert.deepEqual([1, 2, 3, 4, 5, 6].map((line) => mapLineThrough(line, hunks)), [1, 4, 5, 6, 7, 8]);
});

test('an edit inside a function lights exactly that floor, even after later edits move it', () => {
    const files = [file(0, 'src/a.ts')];
    const steps = [
        // Step 0 rewrites line 22 (inside `beta`, as the file was then).
        { seq: 0, kind: 'write', files: [0], lineTouches: [{ path: 'src/a.ts', hunks: [{ oldStart: 22, oldLines: 1, newStart: 22, newLines: 1, added: [[22, 22]], removedAt: [22] }], removedIdentifiers: ['x'] }] },
        // Step 1 adds 10 lines at the top, so `beta` moves down by 10.
        { seq: 1, kind: 'write', files: [0], lineTouches: [{ path: 'src/a.ts', hunks: [{ oldStart: 1, oldLines: 0, newStart: 2, newLines: 10, added: [[2, 11]] }] }] },
        // Step 2 reads lines 41-45 (now inside `gamma`).
        { seq: 2, kind: 'read', files: [0], lineTouches: [{ path: 'src/a.ts', start: 41, end: 45 }] },
    ];
    // The file as it is now: alpha 12-18, beta 30-35, gamma 40-50.
    const functions = new Map([['src/a.ts', [fn('alpha', 12, 18), fn('beta', 30, 35), fn('gamma', 40, 50)]]]);
    const { stepFloors } = buildFloors(files, steps, functions);
    assert.deepEqual(files[0].floors.map((floor) => floor.name), ['alpha', 'beta', 'gamma']);
    assert.deepEqual(stepFloors.get(0), [{ file: 0, floors: [1] }], 'line 22 then is line 32 now: beta');
    assert.deepEqual(stepFloors.get(2), [{ file: 0, floors: [2] }]);
    assert.equal(files[0].floors[0].bornStep, -1, 'alpha existed before: its signature line was not added');
});

test('a function whose signature line a write added is a new floor, built by that step', () => {
    const files = [file(0, 'src/a.ts')];
    const steps = [
        { seq: 3, kind: 'write', files: [0], lineTouches: [{ path: 'src/a.ts', hunks: [{ oldStart: 9, oldLines: 0, newStart: 10, newLines: 8, added: [[10, 17]] }] }] },
        // A rewrite of `old` (its name is on a removed line) does not make it new.
        { seq: 5, kind: 'write', files: [0], lineTouches: [{ path: 'src/a.ts', hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, added: [[1, 3]], removedAt: [1] }], removedIdentifiers: ['function', 'old'] }] },
    ];
    const functions = new Map([['src/a.ts', [fn('old', 1, 5), fn('fresh', 10, 17)]]]);
    const { stepFloors } = buildFloors(files, steps, functions);
    assert.equal(files[0].floors[1].bornStep, 3);
    assert.equal(files[0].floors[0].bornStep, -1);
    assert.deepEqual(stepFloors.get(3), [{ file: 0, floors: [1] }]);
    assert.deepEqual(stepFloors.get(5), [{ file: 0, floors: [0] }]);
});

test('every function of a file the agent created is built by the creating step', () => {
    const files = [file(0, 'src/new.ts', { created: true })];
    const steps = [{ seq: 1, kind: 'write', files: [0], lineTouches: [] }];
    const functions = new Map([['src/new.ts', [fn('a', 1, 3), fn('b', 5, 9)]]]);
    buildFloors(files, steps, functions, new Map([[0, 1]]));
    assert.deepEqual(files[0].floors.map((floor) => floor.bornStep), [1, 1]);
});

test('a file with too many functions stays one block; unknown files get no floors', () => {
    const many = Array.from({ length: MAX_FLOORS_PER_FILE + 1 }, (_, i) => fn(`f${i}`, i * 3 + 1, i * 3 + 2));
    const files = [file(0, 'big.ts'), file(1, 'plain.md')];
    const result = buildFloors(files, [], new Map([['big.ts', many]]));
    assert.equal(files[0].floors, undefined);
    assert.equal(files[1].floors, undefined);
    assert.equal(result.tooMany, 1);
});

// ---- dataset + service ---------------------------------------------------------------

test('the dataset carries floors per file and the floors each step touched', () => {
    const events = [
        { type: 'turn-start', at: 1, prompt: 'p' },
        { type: 'step', at: 2, id: 'e', kind: 'write', tool: 'Edit', status: 'done', locations: [{ path: `${ROOT}/src/a.ts` }],
            lines: [{ path: `${ROOT}/src/a.ts`, hunks: [{ oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, added: [[4, 4]], removedAt: [4] }], removedIdentifiers: ['x'] }] },
        { type: 'step', at: 3, id: 'r', kind: 'read', tool: 'Read', status: 'done', locations: [{ path: `${ROOT}/src/a.ts` }] },
    ];
    const { dataset } = buildAgentFlowDataset({
        root: ROOT, session: session(), events, revision: 1, now: 10,
        baseMetrics: [{ path: 'src/a.ts', loc: 20 }, { path: 'src/b.ts', loc: 5 }],
        functions: [{ path: 'src/a.ts', functions: [fn('one', 1, 6), fn('two', 8, 12)] }],
    });
    const a = dataset.files.find((entry) => entry.path === 'src/a.ts');
    assert.deepEqual(a.floors, [{ name: 'one', lineStart: 1, lineEnd: 6, bornStep: -1 }, { name: 'two', lineStart: 8, lineEnd: 12, bornStep: -1 }]);
    assert.equal(dataset.files.find((entry) => entry.path === 'src/b.ts').floors, undefined);
    assert.deepEqual(dataset.steps[0].floors, [{ file: a.index, floors: [0] }]);
    assert.equal(dataset.steps[1].floors, undefined, 'a whole-file read has no floor detail');
    assert.equal(dataset.steps[0].lineTouches, undefined, 'internal fields stay out of the dataset');
});

test('the service asks for every function once, then only for what the agent wrote', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-floors-'));
    const staticRoot = path.join(root, '.static');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(staticRoot);
    fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify([{ relativePath: 'src/a.ts', codeLines: 10 }]));
    const asks = [];
    const service = new AgentFlowService({
        root, staticRoot, throttleMs: 1,
        functions: async (paths) => {
            asks.push(paths);
            return [{ path: 'src/a.ts', functions: [fn('one', 1, 4), ...(paths ? [fn('two', 6, 9)] : [])] }];
        },
    });
    const { PushAgentTraceSource } = out('agentTraceSources.js');
    const source = new PushAgentTraceSource('push', 'fixture', 'Test', 'L');
    service.openSource(source);
    await service.functionsSettled();
    let dataset = service.rebuildNow();
    assert.deepEqual(dataset.files[0].floors.map((floor) => floor.name), ['one']);
    source.push([{ type: 'step', at: 5, id: 'w', kind: 'write', status: 'done', locations: [{ path: path.join(root, 'src/a.ts') }] }]);
    dataset = service.rebuildNow();
    service.requestRefresh();
    await service.functionsSettled();
    dataset = service.rebuildNow();
    assert.deepEqual(asks, [null, ['src/a.ts']]);
    assert.deepEqual(dataset.files[0].floors.map((floor) => floor.name), ['one', 'two']);
    service.dispose();
    fs.rmSync(root, { recursive: true, force: true });
});

test('a refresh replaces only the functions the provider answered for (#465)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-floors-'));
    const staticRoot = path.join(root, '.static');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(staticRoot);
    fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify([{ relativePath: 'src/a.ts', codeLines: 10 }, { relativePath: 'src/b.ts', codeLines: 10 }]));
    const service = new AgentFlowService({
        root, staticRoot, throttleMs: 1,
        // The whole folder once; after that, b.ts cannot be read (held open, past the cap): no answer for it.
        functions: async (paths) => (paths
            ? [{ path: 'src/a.ts', functions: [fn('one', 1, 4)] }]
            : [{ path: 'src/a.ts', functions: [fn('one', 1, 4)] }, { path: 'src/b.ts', functions: [fn('beta', 1, 3), fn('gamma', 5, 8)] }]),
    });
    const { PushAgentTraceSource } = out('agentTraceSources.js');
    const source = new PushAgentTraceSource('push', 'fixture', 'Test', 'L');
    service.openSource(source);
    await service.functionsSettled();
    source.push([{ type: 'step', at: 5, id: 'w', kind: 'write', status: 'done', locations: [{ path: path.join(root, 'src/a.ts') }, { path: path.join(root, 'src/b.ts') }] }]);
    service.rebuildNow();
    service.requestRefresh();
    await service.functionsSettled();
    const dataset = service.rebuildNow();
    const b = dataset.files.find((file) => file.path === 'src/b.ts');
    assert.deepEqual(b.floors.map((floor) => floor.name), ['beta', 'gamma'], 'an unanswered file keeps its floors');
    service.dispose();
    fs.rmSync(root, { recursive: true, force: true });
});

test('a session opened while a functions read runs still gets its whole-folder read (#465)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-floors-'));
    const staticRoot = path.join(root, '.static');
    fs.mkdirSync(staticRoot);
    fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify([{ relativePath: 'src/a.ts', codeLines: 10 }]));
    let release;
    const asks = [];
    const service = new AgentFlowService({
        root, staticRoot, throttleMs: 1,
        functions: (paths) => {
            asks.push(paths);
            if (asks.length === 1) { return new Promise((resolve) => { release = () => resolve([]); }); }
            return Promise.resolve([{ path: 'src/a.ts', functions: [fn('one', 1, 4)] }]);
        },
    });
    const { PushAgentTraceSource } = out('agentTraceSources.js');
    service.openSource(new PushAgentTraceSource('first', 'fixture', 'Test', 'L'));
    service.openSource(new PushAgentTraceSource('second', 'fixture', 'Test', 'L'));
    release();
    await service.functionsSettled();
    await service.functionsSettled();
    assert.deepEqual(asks, [null, null], 'the second session reads the folder too');
    const dataset = service.rebuildNow();
    assert.deepEqual(dataset.files[0].floors.map((floor) => floor.name), ['one']);
    service.dispose();
    fs.rmSync(root, { recursive: true, force: true });
});

test('floors match a path that differs only in case (#465)', () => {
    const { buildAgentFlowDataset } = out('agentFlowBuilder.js');
    const { dataset } = buildAgentFlowDataset({
        root: ROOT, session: session(), events: [], revision: 1, now: 10,
        baseMetrics: [{ path: 'src/Widget.ts', loc: 20 }],
        functions: [{ path: 'src/widget.ts', functions: [fn('one', 1, 6), fn('two', 8, 12)] }],
    });
    assert.deepEqual(dataset.files[0].floors.map((floor) => floor.name), ['one', 'two']);
});

test('an analyzer error answers nothing about a file (#465)', () => {
    const { toFloorFunctions } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'agentFlowHostWiring.js'));
    const parsed = toFloorFunctions([
        { relativePath: 'src/a.ts', status: 'error', functions: [] },
        { relativePath: 'src/b.ts', status: 'success', functions: [{ functionName: 'b', lineStart: 1, lineEnd: 3 }] },
    ]);
    assert.deepEqual(parsed.map((file) => file.path), ['src/b.ts']);
});

test('a moved file keeps its new path\'s floors even when its old path answers [] (#465)', () => {
    const files = [file(0, 'src/old.ts'), file(1, 'src/new.ts')];
    const functions = new Map([['src/old.ts', []], ['src/new.ts', [fn('one', 1, 4), fn('two', 6, 9)]]]);
    buildFloors(files, [], functions, new Map(), new Map([[0, 1]]));
    assert.deepEqual(files[0].floors.map((floor) => floor.name), ['one', 'two']);
});

test('the floors of all the files the agent wrote are read again, with one start of Python', async () => {
    const { createPythonFunctionProvider } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'agentFlowHostWiring.js'));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-floors-'));
    let runs = 0;
    const measure = (files) => {
        runs += 1;
        return files.map((name) => ({
            relativePath: path.relative(root, name).split(path.sep).join('/'), status: 'success',
            functions: [{ functionName: 'f', lineStart: 1, lineEnd: 2 }],
        }));
    };
    const python = { executeFunctionMetrics: async (target) => measure([target]), executeFunctionMetricsForFiles: async (_target, files) => measure(files) };
    try {
        const written = Array.from({ length: 60 }, (_, index) => `f${index}.ts`);
        written.forEach((name) => fs.writeFileSync(path.join(root, name), 'function f() {\n}\n'));
        const answer = await createPythonFunctionProvider(root, () => python)([...written, 'gone.ts']);
        const floors = new Map(answer.map((entry) => [entry.path, entry.functions.length]));
        assert.deepEqual(written.filter((name) => floors.get(name) !== 1), [], 'a chat that wrote sixty files has them all');
        assert.equal(floors.get('gone.ts'), 0);
        assert.equal(runs, 1);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('the floors follow each file that changed on disk, before the chat tells it and when somebody else did it', async () => {
    const core = (...parts) => require(path.join(projectRoot, 'out', 'core', ...parts));
    // Own copies, of one another: other suites of this process leave the wiring
    // with a coordinator that is no longer the one `require` answers.
    const loaded = () => Object.entries(require.cache).filter(([file]) => file.startsWith(path.join(projectRoot, 'out') + path.sep));
    const evict = () => loaded().forEach(([file]) => { delete require.cache[file]; });
    const cachedBefore = loaded();
    evict();
    const { wireAgentFlow } = core('server', 'analysis', 'agentFlowHostWiring.js');
    const { analysisRefreshCoordinator } = core('analysis', 'refresh', 'analysisRefreshCoordinator.js');
    const python = core('analysis', 'python', 'executePython.js');
    const { PushAgentTraceSource } = out('agentTraceSources.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-floors-'));
    const staticRoot = path.join(root, '.static');
    fs.mkdirSync(staticRoot);
    const write = (name, ...functions) => fs.writeFileSync(path.join(root, name), functions.join('\n'));
    const measure = (files) => files.map((name) => ({
        relativePath: path.relative(root, name), status: 'success',
        functions: fs.readFileSync(name, 'utf8').split('\n').map((functionName, index) => ({ functionName, lineStart: index + 1, lineEnd: index + 1 })),
    }));
    const RealPython = python.ExecutePython;
    python.ExecutePython = class {
        async executeFunctionMetrics() { return measure([path.join(root, 'mine.ts'), path.join(root, 'left.ts')]); }
        async executeFunctionMetricsForFiles(_target, files) { return measure(files); }
    };
    const sessionId = `floors-${process.pid}`;
    const disposables = [];
    try {
        write('mine.ts', 'one');
        write('left.ts', 'one');
        fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify([{ relativePath: 'mine.ts', codeLines: 1 }, { relativePath: 'left.ts', codeLines: 1 }]));
        const { service } = wireAgentFlow({ enabled: true, target: { targetType: 'directory', targetPath: root }, sessionId, staticRoot, publish: () => {}, activate: () => {}, disposables, context: {} });
        const source = new PushAgentTraceSource('push', 'fixture', 'Test', 'L');
        service.openSource(source);
        await service.functionsSettled();
        analysisRefreshCoordinator.changeActiveMode(sessionId, 'agent-flow');
        // The person edits a file, the agent creates another one, and its chat is read later than the analysis.
        write('mine.ts', 'one', 'two');
        write('new.ts', 'first', 'second');
        analysisRefreshCoordinator.publishChanges(sessionId, { changedFiles: [path.join(root, 'mine.ts')], addedFiles: [path.join(root, 'new.ts')], removedFiles: [] });
        await analysisRefreshCoordinator.refreshMode(sessionId, 'agent-flow');
        source.push([{ type: 'step', at: 5, id: 'w', kind: 'write', status: 'done', locations: [{ path: path.join(root, 'new.ts') }] }]);
        await service.functionsSettled();
        const floors = Object.fromEntries(service.rebuildNow().files.map((entry) => [entry.path, entry.floors?.map((floor) => floor.name)]));
        assert.deepEqual(floors, { 'mine.ts': ['one', 'two'], 'left.ts': ['one'], 'new.ts': ['first', 'second'] });
        service.dispose();
    } finally {
        python.ExecutePython = RealPython;
        evict();
        cachedBefore.forEach(([file, module]) => { require.cache[file] = module; });
        disposables.forEach((dispose) => dispose());
        fs.rmSync(root, { recursive: true, force: true });
    }
});
