'use strict';

/** Which folder and which analysis the analysis commands start, run from the palette or a menu. */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

/** Runs `body` with the registered analysis commands; `started` lists what they ask the orchestrator for. */
async function withAnalysisCommands(body, overrides = {}) {
    const fake = createFakeVscode({ overrides });
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const started = [];
            requireOut('core/analysis/analysisOrchestrator.js').AnalysisOrchestrator.orchestrateAnalysis = async (target, mode, type, _context, deep) => {
                started.push([target, mode, type, deep]);
                return !target.includes('running');
            };
            const { getAnalysisCommandRegistrations } = requireOut('features/analysis/commands/analysisCommandRegistrations.js');
            const handlers = new Map(getAnalysisCommandRegistrations(context).map(({ id, handler }) => [id, handler]));
            for (const [id, handler] of handlers) {
                fake.vscode.commands.registerCommand(id, handler);
            }
            await body({ fake, context, started, run: (id, ...args) => handlers.get(id)(...args) });
        });
    } finally {
        context.cleanup?.();
    }
}

const folder = (name) => ({ name, uri: { scheme: 'file', fsPath: path.join('/work', name) } });

test('both LivePanel folder analyses ask which folder when several are open', async () => {
    const asked = [];
    const overrides = { window: { showWorkspaceFolderPick: async () => { asked.push(1); return folder('b'); } } };
    await withAnalysisCommands(async ({ fake, started, run }) => {
        fake.vscode.workspace.workspaceFolders = [folder('a'), folder('b')];
        await run('codeXR.analysis.analyzeDirectory');
        await run('codeXR.analysis.analyzeDirectoryDeep');
        assert.deepEqual(started, [[path.join('/work', 'b'), 'LivePanel', 'directory', false], [path.join('/work', 'b'), 'LivePanel', 'directory', true]]);
        assert.equal(asked.length, 2);
    }, overrides);
});

test('a "Run Last" entry runs the analysis its label names', async () => {
    await withAnalysisCommands(async ({ fake, context, started, run }) => {
        fake.vscode.workspace.workspaceFolders = [folder('a')];
        // Another window ran something else after this one drew its menu.
        await context.globalState.update('codeXR.analysis.lastKind', 'analyzeProjectXRDeep');
        await run('codeXR.analysis.runLast.analyzeFile', { scheme: 'file', fsPath: '/work/a/x.py' });
        assert.deepEqual(started, [['/work/a/x.py', 'LivePanel', 'file', false]]);
    });
});

test('Project Structure says that an analysis started only when it did, and which one', async () => {
    await withAnalysisCommands(async ({ fake, run }) => {
        const said = async (command, target) => {
            fake.messages.length = 0;
            await run(`codeXR.analysis.projectStructure.${command}`, target);
            return fake.messages.map(({ message }) => message);
        };
        assert.deepEqual(await said('analyzeFile', '/work/a.py'), ['Started XR analysis for file: a.py']);
        assert.deepEqual(await said('analyzeFile', '/work/page.html'), ['Started DOM visualization for file: page.html']);
        // The orchestrator has warned about these.
        assert.deepEqual(await said('analyzeFile', '/work/running.py'), []);
        assert.deepEqual(await said('analyzeDirectory', '/work/running'), []);
    });
});
