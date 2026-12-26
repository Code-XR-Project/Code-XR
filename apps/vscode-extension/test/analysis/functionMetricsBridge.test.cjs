const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

// #173/#178: the extension half of the metric checks and lenses shared with the
// Code-XR IDE. The pure logic is tested in apps/ide (test/problems.test.ts,
// test/functionMetricsTracker.test.ts) against these same core sources.

test('a launched analysis reaches every listener, and a throwing one breaks nothing', async () => {
    await withFakeVscode(createFakeVscode(), ({ requireOut }) => {
        const { onAnalysisLaunched, notifyAnalysisLaunched } = requireOut('core/analysis/analysisEvents.js');
        const seen = [];
        const errors = [];
        const first = onAnalysisLaunched(() => { throw new Error('boom'); });
        const second = onAnalysisLaunched((event) => seen.push(event.targetPath));
        const event = { targetPath: '/p', targetType: 'directory', analysisMode: 'XR', isDeep: true };
        notifyAnalysisLaunched(event, (error) => errors.push(error.message));
        assert.deepEqual(seen, ['/p']);
        assert.deepEqual(errors, ['boom']);
        first.dispose();
        second.dispose();
        notifyAnalysisLaunched(event, () => assert.fail('no listener left'));
        assert.deepEqual(seen, ['/p']);
    });
});

test('the functions mode: a folder runs deep, a file relative to its root, and a failed run rejects', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { ExecutePython } = requireOut('core/analysis/python/executePython.js');
        const runs = [];
        const executor = new ExecutePython(fakeExtensionContext());
        executor.executePythonScript = async (script, args) => {
            runs.push([script, ...args]);
            return args.includes('/broken.py') ? { success: false, error: 'no lizard' } : [];
        };
        await executor.executeFunctionMetrics('/p', 'directory', '/p');
        await executor.executeFunctionMetrics('/p/a.py', 'file', '/p');
        await assert.rejects(executor.executeFunctionMetrics('/broken.py', 'file', '/p'), /no lizard/);
        assert.deepEqual(runs.slice(0, 2), [
            ['main.py', '--mode', 'functions', '--type', 'directory', '--target', '/p', '--deep'],
            ['main.py', '--mode', 'functions', '--type', 'file', '--target', '/p/a.py', '--project-root', '/p'],
        ]);
    });
});

test('in VS Code: warnings in Problems, a lens per function, out of date while unsaved, the setting off', async () => {
    class Range { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } }
    class CodeLens { constructor(range, command) { this.range = range; this.command = command; } }
    class Diagnostic { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } }
    class CodeAction { constructor(title, kind) { Object.assign(this, { title, kind }); } }
    const diagnostics = new Map();
    const sent = [];
    let provider;
    let actionProvider;
    let complexityOfOthers = 1;
    const listeners = {};
    const on = (name) => (listener) => { listeners[name] = listener; return { dispose() {} }; };
    const fake = createFakeVscode({
        config: { 'codeXR.problems.metrics.maxComplexity': 10 },
        overrides: {
            Range, CodeLens, Diagnostic, CodeAction,
            CodeActionKind: { QuickFix: 'quickfix' },
            RelativePattern: class { constructor(base, pattern) { Object.assign(this, { base, pattern }); } },
            DiagnosticSeverity: { Error: 0, Warning: 1 },
            OverviewRulerLane: { Left: 1 },
            languages: {
                createDiagnosticCollection: () => ({
                    clear: () => diagnostics.clear(),
                    set: (uri, list) => { sent.push(uri.fsPath); diagnostics.set(uri.fsPath, list); },
                    delete: (uri) => diagnostics.delete(uri.fsPath),
                    dispose() {},
                }),
                registerCodeLensProvider: (_selector, value) => { provider = value; return { dispose() {} }; },
                registerCodeActionsProvider: (_selector, value) => { actionProvider = value; return { dispose() {} }; },
            },
            window: { createTextEditorDecorationType: () => ({ dispose() {} }), visibleTextEditors: [], onDidChangeVisibleTextEditors: on('editors') },
            workspace: {
                createFileSystemWatcher: (_pattern, ignoreCreate) => ({
                    onDidChange: on('disk'), onDidDelete: on('deleted'), dispose() {},
                    onDidCreate: (listener) => on('created')(ignoreCreate ? () => {} : listener),
                }),
                onDidSaveTextDocument: on('save'),
                onDidChangeTextDocument: on('edit'),
            },
        },
    });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const vscode = fake.vscode;
        const { ExecutePython } = requireOut('core/analysis/python/executePython.js');
        const measuredFiles = [];
        ExecutePython.prototype.executeFunctionMetrics = async (target, kind) => {
            if (kind === 'file') { measuredFiles.push(target); }
            const route = { functionName: 'route', lineStart: 3, lineEnd: 30, lineCount: 22, complexity: 18, parameters: 7 };
            const others = kind === 'file' ? [] : ['src/b.py', 'c.py'].map((relativePath) => ({ relativePath, functions: [{ ...route, complexity: complexityOfOthers, parameters: 0 }] }));
            return [{ relativePath: 'src/a.py', functions: [route] }, ...others];
        };
        // requireOut loads a fresh copy: the event module first, so the feature binds to this one.
        const { notifyAnalysisLaunched } = requireOut('core/analysis/analysisEvents.js');
        const { registerMetricsInEditor } = requireOut('features/metrics-in-editor/metricsInEditor.js');
        const context = fakeExtensionContext();
        registerMetricsInEditor(context);
        // A resolved root: on Windows the fake Uri.file turns '/p' into 'D:\\p', as VS Code would.
        const root = require('node:path').resolve('/p');
        notifyAnalysisLaunched({ targetPath: root, targetType: 'directory', analysisMode: 'XR', isDeep: true }, assert.fail);
        await new Promise((done) => setTimeout(done, 10));

        const file = require('node:path').join(root, 'src', 'a.py');
        assert.deepEqual([...diagnostics.get(file)].map((d) => [d.message, d.source, d.code, d.range.start.line]), [
            ["'route' has a cyclomatic complexity of 18 (limit 10).", 'Code-XR', 'complexity', 2],
            ["'route' takes 7 parameters (limit 5).", 'Code-XR', 'parameters', 2],
        ]);
        const document = { uri: vscode.Uri.file(file), isDirty: false, lineCount: 40 };
        assert.deepEqual(provider.provideCodeLenses(document).map((lens) => [lens.range.start.line, lens.command.title]), [
            [2, '$(warning) CCN 18 > 10 · NLOC 22 · 7 params > 5'],
            [2, '$(sparkle) Ask agent'],
        ]);
        // #536: the "Ask agent" lens and the Problems quick fix hand the function to the AI AGENTS command.
        const askLens = provider.provideCodeLenses(document)[1].command;
        assert.deepEqual([askLens.command, askLens.arguments], ['codeXR.agents.askAboutFunction', [document.uri.toString(), 3]]);
        const fixes = actionProvider.provideCodeActions(document, null, { diagnostics: [...diagnostics.get(file), { source: 'eslint', range: new Range(9, 0, 9, 0) }] });
        assert.deepEqual(fixes.map((fix) => [fix.kind, fix.command.command, fix.command.arguments, fix.diagnostics.length]), [
            ['quickfix', 'codeXR.agents.askAboutFunction', [document.uri.toString(), 3, 'refactor'], 2],
        ]);
        assert.match(provider.provideCodeLenses({ ...document, isDirty: true })[0].command.title, /out of date/);
        assert.deepEqual(provider.provideCodeLenses({ ...document, uri: vscode.Uri.file('/elsewhere/a.py') }), []);

        await vscode.workspace.getConfiguration('codeXR.problems.metrics').update('showInEditor', false);
        assert.deepEqual(provider.provideCodeLenses(document), []);

        // Deleting the folder of a measured file takes its warnings with it.
        listeners.deleted(vscode.Uri.file(require('node:path').join(root, 'src')));
        await new Promise((done) => setTimeout(done, 10));
        assert.deepEqual([...diagnostics.keys()], []);

        // As after changing branch and back: the file is measured again; what no analysis reads is not measured.
        for (const other of ['notes.txt', 'node_modules/x/index.js', '.hidden/a.py']) {
            listeners.created?.(vscode.Uri.file(require('node:path').join(root, other)));
        }
        listeners.created?.(vscode.Uri.file(file));
        await new Promise((done) => setTimeout(done, 700));
        assert.deepEqual([...diagnostics.keys()], [file]);
        assert.deepEqual(measuredFiles, [file]);

        // A save sends the warnings of that file, not those of the whole project again.
        complexityOfOthers = 12;
        notifyAnalysisLaunched({ targetPath: root, targetType: 'directory', analysisMode: 'XR', isDeep: true }, assert.fail);
        await new Promise((done) => setTimeout(done, 10));
        assert.equal(diagnostics.size, 3);
        sent.length = 0;
        ExecutePython.prototype.executeFunctionMetrics = async () => [{ relativePath: 'src/a.py', functions: [{ functionName: 'route', lineStart: 5, lineEnd: 30, lineCount: 22, complexity: 18, parameters: 0 }] }];
        listeners.save({ uri: vscode.Uri.file(file) });
        await new Promise((done) => setTimeout(done, 700));
        assert.deepEqual(sent, [file]);
        assert.deepEqual([diagnostics.size, diagnostics.get(file).map((d) => d.range.start.line)], [3, [4]]);

        // A limit moved in the settings still reaches every file.
        await vscode.workspace.getConfiguration('codeXR.problems.metrics').update('maxComplexity', 15);
        fake.fireConfigChange('codeXR.problems.metrics.maxComplexity');
        assert.deepEqual([...diagnostics.keys()], [file]);
        context.subscriptions.forEach((item) => item.dispose());
    });
});

test('in VS Code: a folder that is moved, and a new file, have their warnings and lenses too', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const root = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'codexr-moved-')));
    const write = (relative) => {
        fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
        fs.writeFileSync(path.join(root, relative), 'def f():\n    pass\n');
    };
    const listeners = {};
    const on = (name) => (listener) => { listeners[name] = listener; return { dispose() {} }; };
    const diagnostics = new Map();
    const fake = createFakeVscode({
        config: { 'codeXR.problems.metrics.maxComplexity': 10 },
        overrides: {
            Range: class {}, Diagnostic: class {}, CodeActionKind: { QuickFix: 'quickfix' },
            RelativePattern: class {}, DiagnosticSeverity: { Warning: 1 }, OverviewRulerLane: { Left: 1 },
            languages: {
                createDiagnosticCollection: () => ({
                    set: (uri, list) => diagnostics.set(uri.fsPath, list), delete: (uri) => diagnostics.delete(uri.fsPath), dispose() {},
                }),
                registerCodeLensProvider: () => ({ dispose() {} }), registerCodeActionsProvider: () => ({ dispose() {} }),
            },
            window: { createTextEditorDecorationType: () => ({ dispose() {} }), visibleTextEditors: [], onDidChangeVisibleTextEditors: on('editors') },
            workspace: {
                createFileSystemWatcher: () => ({ onDidChange: on('disk'), onDidDelete: on('deleted'), onDidCreate: on('created'), dispose() {} }),
                onDidSaveTextDocument: on('save'), onDidChangeTextDocument: on('edit'),
            },
        },
    });
    const problemFiles = () => [...diagnostics.keys()].map((file) => path.relative(root, file).split(path.sep).join('/')).sort();
    const settle = () => new Promise((done) => setTimeout(done, 800));
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { ExecutePython } = requireOut('core/analysis/python/executePython.js');
            const functions = [{ functionName: 'route', lineStart: 1, lineEnd: 2, lineCount: 2, complexity: 18, parameters: 0 }];
            ExecutePython.prototype.executeFunctionMetrics = async (target, kind) => (kind === 'file'
                ? [{ relativePath: path.relative(root, target).split(path.sep).join('/'), functions }]
                : [{ relativePath: 'lib/a.py', functions }]);
            const { notifyAnalysisLaunched } = requireOut('core/analysis/analysisEvents.js');
            const { registerMetricsInEditor } = requireOut('features/metrics-in-editor/metricsInEditor.js');
            const context = fakeExtensionContext();
            registerMetricsInEditor(context);
            write('lib/a.py');
            notifyAnalysisLaunched({ targetPath: root, targetType: 'directory', analysisMode: 'XR', isDeep: true }, assert.fail);
            await settle();
            assert.deepEqual(problemFiles(), ['lib/a.py']);

            // `mv lib core`: some systems tell only the folder, and the new name first.
            fs.renameSync(path.join(root, 'lib'), path.join(root, 'core'));
            listeners.created(fake.vscode.Uri.file(path.join(root, 'core')));
            listeners.deleted(fake.vscode.Uri.file(path.join(root, 'lib')));
            await settle();
            assert.deepEqual(problemFiles(), ['core/a.py']);

            // A checkout there and back: VS Code tells that the folder of the file went, and that the one over it changed.
            listeners.disk(fake.vscode.Uri.file(root));
            listeners.deleted(fake.vscode.Uri.file(path.join(root, 'core')));
            assert.deepEqual(await new Promise((done) => setTimeout(() => done(problemFiles()), 20)), []);
            await settle();
            assert.deepEqual(problemFiles(), ['core/a.py']);

            // A new file, as after `git pull`; not the scripts of a scene exported into the project.
            write('new.py');
            write('scene/main.js');
            write('scene/assets/x.js');
            fs.writeFileSync(path.join(root, 'scene', 'codexr-export-manifest.json'), '{}');
            for (const created of ['new.py', 'scene', 'scene/main.js', 'scene/assets/x.js']) {
                listeners.created(fake.vscode.Uri.file(path.join(root, created)));
            }
            await settle();
            assert.deepEqual(problemFiles(), ['core/a.py', 'new.py']);

            // The save of a file in a folder that no analysis reads.
            write('bin/tool.py');
            listeners.save({ uri: fake.vscode.Uri.file(path.join(root, 'bin/tool.py')) });
            await settle();
            assert.deepEqual(problemFiles(), ['core/a.py', 'new.py']);

            // A checkout brings hundreds of files, and each folder of them is told too: no reading of each file.
            const paths = ['big'];
            for (let index = 0; index < 400; index += 1) {
                write(`big/d${index % 20}/e/f${index}.py`);
                paths.push(`big/d${index % 20}/e/f${index}.py`);
            }
            for (let index = 0; index < 20; index += 1) { paths.push(`big/d${index}`, `big/d${index}/e`); }
            const { stat } = fs.promises;
            let looks = 0;
            fs.promises.stat = (...args) => { looks += 1; return stat(...args); };
            try {
                paths.forEach((created) => listeners.created(fake.vscode.Uri.file(path.join(root, created))));
                await settle();
            } finally {
                fs.promises.stat = stat;
            }
            assert.ok(looks <= 500, `${looks} looks at 400 new files`);
            context.subscriptions.forEach((item) => item.dispose());
        });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('in VS Code: what changes while the folder is measured, and a file that gets its first function, are measured', async () => {
    const path = require('node:path');
    const listeners = {};
    const on = (name) => (listener) => { listeners[name] = listener; return { dispose() {} }; };
    const diagnostics = new Map();
    const fake = createFakeVscode({
        config: { 'codeXR.problems.metrics.maxComplexity': 10 },
        overrides: {
            Range: class {}, Diagnostic: class { constructor(_range, message) { this.message = message; } }, CodeActionKind: { QuickFix: 'quickfix' },
            RelativePattern: class {}, DiagnosticSeverity: { Warning: 1 }, OverviewRulerLane: { Left: 1 },
            languages: {
                createDiagnosticCollection: () => ({
                    set: (uri, list) => diagnostics.set(uri.fsPath, list), delete: (uri) => diagnostics.delete(uri.fsPath), dispose() {},
                }),
                registerCodeLensProvider: () => ({ dispose() {} }), registerCodeActionsProvider: () => ({ dispose() {} }),
            },
            window: { createTextEditorDecorationType: () => ({ dispose() {} }), visibleTextEditors: [], onDidChangeVisibleTextEditors: on('editors') },
            workspace: {
                createFileSystemWatcher: () => ({ onDidChange: on('disk'), onDidDelete: on('deleted'), onDidCreate: on('created'), dispose() {} }),
                onDidSaveTextDocument: on('save'), onDidChangeTextDocument: on('edit'),
            },
        },
    });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const root = path.dirname(__dirname);
        const uriOf = (relative) => fake.vscode.Uri.file(path.join(root, relative));
        const [saved, changed, first, gone] = ['analysis/firstView.test.cjs', 'analysis/jobRunner.test.cjs', 'analysis/drillDownCore.test.cjs', 'analysis/notThere.cjs'];
        const complexities = { [saved]: 11, [changed]: 11, [gone]: 11 };
        const entries = () => Object.entries(complexities).map(([relativePath, complexity]) => (
            { relativePath, functions: [{ functionName: 'f', lineStart: 1, lineEnd: 2, lineCount: 2, complexity, parameters: 0 }] }));
        const { ExecutePython } = requireOut('core/analysis/python/executePython.js');
        let endFolder;
        ExecutePython.prototype.executeFunctionMetrics = async (target, kind) => {
            const answer = entries();
            if (kind === 'directory') {
                await new Promise((resolve) => { endFolder = resolve; });
                return answer;
            }
            return answer.filter((entry) => path.join(root, entry.relativePath) === target);
        };
        const { notifyAnalysisLaunched } = requireOut('core/analysis/analysisEvents.js');
        const { registerMetricsInEditor } = requireOut('features/metrics-in-editor/metricsInEditor.js');
        const context = fakeExtensionContext();
        registerMetricsInEditor(context);
        const shown = () => Object.fromEntries([...diagnostics].map(([file, [problem]]) => (
            [path.relative(root, file).split(path.sep).join('/'), Number(/complexity of (\d+)/.exec(problem.message)[1])])));
        const settle = () => new Promise((done) => setTimeout(done, 800));

        // The run over the folder has read three files: one is saved in VS Code, one by another program, and one is deleted.
        notifyAnalysisLaunched({ targetPath: root, targetType: 'directory', analysisMode: 'XR', isDeep: true }, assert.fail);
        complexities[saved] = 21;
        complexities[changed] = 22;
        delete complexities[gone];
        listeners.save({ uri: uriOf(saved) });
        listeners.disk(uriOf(changed));
        listeners.deleted(uriOf(gone));
        await settle();
        endFolder();
        await settle();
        assert.deepEqual(shown(), { [saved]: 21, [changed]: 22 });

        // An agent, or `git pull`, writes the first function of a file that had none.
        complexities[first] = 23;
        listeners.disk(uriOf(first));
        listeners.disk(uriOf('README.md'));
        await settle();
        assert.deepEqual(shown(), { [saved]: 21, [changed]: 22, [first]: 23 });
        context.subscriptions.forEach((item) => item.dispose());
    });
});

test('files that change together (a branch switch) do not start a process each', async () => {
    const { FunctionMetricsTracker } = require('../../out/core/metrics/functionMetricsTracker.js');
    const names = (count) => Array.from({ length: count }, (_, index) => `f${index}.py`);
    const measured = (name) => ({ relativePath: name, functions: [{ functionName: 'run', lineStart: 1, lineEnd: 2, lineCount: 2, complexity: 1, parameters: 0 }] });
    let running = 0;
    let most = 0;
    let calls = [];
    let repaints = 0;
    const tracker = new FunctionMetricsTracker(async (target, kind) => {
        calls.push(kind);
        running += 1;
        most = Math.max(most, running);
        await new Promise((done) => setTimeout(done, 5));
        running -= 1;
        return kind === 'directory' ? names(300).map(measured) : [measured(target.slice(3))];
    }, { onChange: () => { repaints += 1; } });
    try {
        tracker.analyse('/p');
        await new Promise((done) => setTimeout(done, 20));
        for (const [changed, expected] of [[8, { file: 8 }], [300, { directory: 1 }]]) {
            calls = [];
            most = 0;
            repaints = 0;
            names(changed).forEach((name) => tracker.fileChanged('/p', name, `/p/${name}`));
            await new Promise((done) => setTimeout(done, 700));
            assert.deepEqual(Object.fromEntries(Object.entries(Object.groupBy(calls, (kind) => kind)).map(([kind, list]) => [kind, list.length])), expected);
            assert.ok(most <= 3, `${most} at once`);
            assert.equal(repaints, 1);
        }
    } finally {
        tracker.dispose();
    }
});

test('in VS Code: a branch switch that deletes hundreds of files of a big project does not stop the window', async () => {
    const path = require('node:path');
    const listeners = {};
    const on = (name) => (listener) => { listeners[name] = listener; return { dispose() {} }; };
    const collection = { set() {}, delete() {}, dispose() {} };
    const fake = createFakeVscode({
        overrides: {
            Range: class {}, Diagnostic: class {}, CodeActionKind: { QuickFix: 'quickfix' },
            RelativePattern: class {}, DiagnosticSeverity: { Warning: 1 }, OverviewRulerLane: { Left: 1 },
            languages: { createDiagnosticCollection: () => collection, registerCodeLensProvider: () => collection, registerCodeActionsProvider: () => collection },
            window: { createTextEditorDecorationType: () => collection, visibleTextEditors: [], onDidChangeVisibleTextEditors: on('editors') },
            workspace: {
                createFileSystemWatcher: () => ({ onDidChange: on('disk'), onDidDelete: on('deleted'), onDidCreate: on('created'), dispose() {} }),
                onDidSaveTextDocument: on('save'), onDidChangeTextDocument: on('edit'),
            },
        },
    });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const root = path.join(path.dirname(__dirname), 'not-there');
        const names = Array.from({ length: 10_000 }, (_, index) => `pkg/area${index % 150}/some/folder/file_${index}.go`);
        const functions = [{ functionName: 'f', lineStart: 1, lineEnd: 2, lineCount: 2, complexity: 1, parameters: 0 }];
        const { ExecutePython } = requireOut('core/analysis/python/executePython.js');
        let folderRuns = 0;
        ExecutePython.prototype.executeFunctionMetrics = async () => { folderRuns += 1; return names.map((relativePath) => ({ relativePath, functions })); };
        const { notifyAnalysisLaunched } = requireOut('core/analysis/analysisEvents.js');
        const { registerMetricsInEditor, currentFunctionMetrics } = requireOut('features/metrics-in-editor/metricsInEditor.js');
        const context = fakeExtensionContext();
        registerMetricsInEditor(context);
        const wait = (ms) => new Promise((done) => setTimeout(done, ms));
        try {
            notifyAnalysisLaunched({ targetPath: root, targetType: 'directory', analysisMode: 'XR', isDeep: true }, () => undefined);
            await wait(300);
            assert.equal(currentFunctionMetrics().snapshot.files.length, names.length);
            let last = performance.now();
            let stopped = 0;
            const clock = setInterval(() => { const now = performance.now(); stopped = Math.max(stopped, now - last); last = now; }, 5);
            const deleted = names.filter((_, index) => index % 10 === 0);
            deleted.forEach((name) => listeners.deleted(fake.vscode.Uri.file(path.join(root, ...name.split('/')))));
            await wait(100);
            assert.equal(currentFunctionMetrics().snapshot.files.length, names.length - deleted.length);
            await wait(900);
            clearInterval(clock);
            assert.ok(stopped < 1000, `the window stopped for ${Math.round(stopped)} ms`);
            assert.equal(folderRuns, 1);
        } finally {
            context.subscriptions.forEach((item) => item.dispose());
        }
    });
});

test('in VS Code: the warnings and lenses of one folder stay when another one, or a folder in it, is analysed', async () => {
    const path = require('node:path');
    class Range { constructor(line) { this.start = { line }; } }
    const diagnostics = new Map();
    const saves = [];
    let provider;
    const nothing = () => ({ dispose() {} });
    const fake = createFakeVscode({
        config: { 'codeXR.problems.metrics.maxComplexity': 10 },
        overrides: {
            Range, CodeLens: class { constructor(range, command) { Object.assign(this, { range, command }); } },
            Diagnostic: class { constructor(range, message) { Object.assign(this, { range, message }); } },
            CodeActionKind: { QuickFix: 'quickfix' }, RelativePattern: class {}, DiagnosticSeverity: { Warning: 1 }, OverviewRulerLane: { Left: 1 },
            languages: {
                createDiagnosticCollection: () => ({
                    set: (uri, list) => diagnostics.set(uri.fsPath, list), delete: (uri) => diagnostics.delete(uri.fsPath), dispose() {},
                }),
                registerCodeLensProvider: (_selector, value) => { provider = value; return { dispose() {} }; }, registerCodeActionsProvider: nothing,
            },
            window: { createTextEditorDecorationType: nothing, visibleTextEditors: [], onDidChangeVisibleTextEditors: nothing },
            workspace: {
                createFileSystemWatcher: () => ({ onDidChange: nothing, onDidDelete: nothing, onDidCreate: nothing, dispose() {} }),
                onDidSaveTextDocument: (listener) => { saves.push(listener); return { dispose() {} }; }, onDidChangeTextDocument: nothing,
            },
        },
    });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const [api, web] = [path.resolve('/w/api'), path.resolve('/w/web')];
        const complexity = { [path.join(api, 'src', 'a.py')]: 11, [path.join(api, 'b.py')]: 12, [path.join(web, 'c.ts')]: 13 };
        const { ExecutePython } = requireOut('core/analysis/python/executePython.js');
        ExecutePython.prototype.executeFunctionMetrics = async (target, _kind, root) => Object.entries(complexity)
            .filter(([file]) => file === target || file.startsWith(target + path.sep))
            .map(([file, value]) => ({ relativePath: path.relative(root, file).split(path.sep).join('/'), functions: [{ functionName: 'f', lineStart: 1, lineEnd: 2, lineCount: 2, complexity: value, parameters: 0 }] }));
        const { notifyAnalysisLaunched } = requireOut('core/analysis/analysisEvents.js');
        const { registerMetricsInEditor, currentFunctionMetrics } = requireOut('features/metrics-in-editor/metricsInEditor.js');
        const context = fakeExtensionContext();
        registerMetricsInEditor(context);
        const analyse = async (targetPath) => {
            notifyAnalysisLaunched({ targetPath, targetType: 'directory', analysisMode: 'XR', isDeep: true }, assert.fail);
            await new Promise((done) => setTimeout(done, 10));
        };
        const all = Object.keys(complexity).sort();
        const lenses = (file) => provider.provideCodeLenses({ uri: fake.vscode.Uri.file(file), isDirty: false, lineCount: 5 }).length;

        await analyse(api);
        await analyse(web);
        assert.deepEqual([...diagnostics.keys()].sort(), all, 'both folders have their warnings');
        assert.deepEqual(all.map(lenses), [2, 2, 2]);
        assert.equal(currentFunctionMetrics(path.join(api, 'b.py')).snapshot.root, api, 'a file is asked about in its own folder');
        assert.equal(currentFunctionMetrics().snapshot.root, web, 'without a file, the last one analysed');

        await analyse(path.join(api, 'src'));
        assert.deepEqual([...diagnostics.keys()].sort(), all, 'also when a folder in one of them is analysed');
        assert.deepEqual([...diagnostics.values()].map((list) => list.length), [1, 1, 1]);

        // A save in a folder that is not the last one.
        complexity[all[0]] = 3;
        complexity[all[1]] = 2;
        saves.forEach((save) => { save({ uri: fake.vscode.Uri.file(all[1]) }); save({ uri: fake.vscode.Uri.file(all[0]) }); });
        await new Promise((done) => setTimeout(done, 700));
        assert.deepEqual([...diagnostics.keys()], [path.join(web, 'c.ts')]);

        // The folder over them all takes their place.
        await analyse(path.resolve('/w'));
        assert.equal(currentFunctionMetrics(path.join(web, 'c.ts')).snapshot.root, path.resolve('/w'));
        assert.deepEqual([...diagnostics.keys()], [path.join(web, 'c.ts')]);
        context.subscriptions.forEach((item) => item.dispose());
    });
});
