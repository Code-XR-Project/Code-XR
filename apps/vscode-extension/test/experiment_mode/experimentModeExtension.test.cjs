'use strict';

/**
 * #1028: experiment mode in VS Code. The command, its webview, the REC
 * indicator, the opened-file events and the analysis commands' gate run
 * against fakeVscode with the shared controller and a real temp folder; the
 * wiring (manifest, webpack entry, gated registrations) is checked as text.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const read = (relative) => fs.readFileSync(path.join(projectRoot, relative), 'utf8');

function fakeHost() {
    const posted = [];
    const panels = [];
    const items = [];
    const editorListeners = [];
    const fake = createFakeVscode({
        overrides: {
            window: {
                createWebviewPanel(viewType, title) {
                    const listeners = [];
                    const panel = {
                        viewType,
                        title,
                        disposed: false,
                        webview: {
                            html: '',
                            cspSource: 'vscode-resource:',
                            asWebviewUri: (uri) => uri,
                            postMessage: async (message) => {
                                posted.push(message);
                                return true;
                            },
                            onDidReceiveMessage: (listener) => {
                                listeners.push(listener);
                                return { dispose() {} };
                            },
                        },
                        send: (message) => Promise.all(listeners.map((listener) => listener(message))),
                        reveal() {},
                        onDidDispose: () => ({ dispose() {} }),
                        dispose() {
                            panel.disposed = true;
                        },
                    };
                    panels.push(panel);
                    return panel;
                },
                createStatusBarItem() {
                    const item = { text: '', tooltip: undefined, backgroundColor: undefined, visible: false, show() { item.visible = true; }, hide() { item.visible = false; }, dispose() {} };
                    items.push(item);
                    return item;
                },
                onDidChangeActiveTextEditor(listener) {
                    editorListeners.push(listener);
                    return { dispose() {} };
                },
            },
            workspace: { asRelativePath: (uri) => path.basename(uri.fsPath) },
        },
    });
    return { fake, posted, panels, items, editorListeners };
}

const lastModel = (posted) => [...posted].reverse().find((message) => message.kind === 'model').model;

test('#1028 the command opens the shared screens and a full consented session records, gates and exports locally', async () => {
    const host = fakeHost();
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(host.fake, async ({ requireOut }) => {
            // The gate first: requireOut reloads a module, and experimentMode must share this instance.
            const { gateSceneCommands } = requireOut('core/experiment/sceneGate.js');
            const { getExperimentCommandRegistrations, OPEN_EXPERIMENT_COMMAND } = requireOut('features/experiment/experimentMode.js');
            const [registration] = getExperimentCommandRegistrations(context);
            assert.equal(registration.id, OPEN_EXPERIMENT_COMMAND);
            await registration.handler();
            const panel = host.panels[0];
            assert.ok(panel, 'a webview opens');
            assert.match(panel.webview.html, /Content-Security-Policy[^>]*default-src 'none'/);
            assert.match(panel.webview.html, /dist\/webview\/experiment\.js/);
            assert.match(panel.webview.html, /CodeXRExperiment\.mountExperimentView/);
            assert.doesNotMatch(panel.webview.html, /unsafe-inline|https?:\/\//, 'no inline-style escape hatch and no remote resource');

            await panel.send({ kind: 'ready' });
            assert.equal(lastModel(host.posted).mode, 'setup');
            await panel.send({ kind: 'experiment', message: { type: 'useExample', language: 'en' } });
            await panel.send({ kind: 'experiment', message: { type: 'start', participantId: 'P01', groupIndex: 2 } });
            assert.equal(lastModel(host.posted).phase, 'consent');
            await panel.send({ kind: 'experiment', message: { type: 'action', action: { type: 'env', kind: 'scene.opened' } } });
            const indicator = host.items[0];
            assert.equal(indicator.visible, false, 'no indicator before consent');

            const consent = lastModel(host.posted);
            const statements = consent.consent.statements.length;
            await panel.send({ kind: 'experiment', message: { type: 'action', action: { type: 'consent', accepted: true, statementsAccepted: statements } } });
            assert.equal(indicator.visible, true, 'REC shows once recording');
            assert.match(indicator.text, /REC P01/);
            assert.equal(indicator.backgroundColor.id, 'statusBarItem.errorBackground');

            // Group 3 starts with the baseline block: the scene is off.
            await panel.send({ kind: 'experiment', message: { type: 'action', action: { type: 'continue' } } });
            await panel.send({ kind: 'experiment', message: { type: 'action', action: { type: 'continue' } } });
            const model = lastModel(host.posted);
            assert.equal(model.phase, 'task');
            assert.equal(model.sceneOff, true);
            assert.equal(JSON.stringify(model).includes('"correct"'), false, 'the page never receives the ground truth');

            let ran = 0;
            const [gated] = gateSceneCommands([{ id: 'codeXR.analysis.analyzeProjectXR', module: 'ANALYSIS', description: '', handler: () => { ran += 1; } }]);
            await gated.handler();
            assert.equal(ran, 0, 'the analysis is refused in a block without the scene');
            assert.ok(host.fake.messages.some((message) => /switched off/.test(message.message ?? String(message))), 'the participant is told why');

            host.editorListeners.forEach((listener) => listener({ document: { uri: host.fake.vscode.Uri.file('/work/demo/backend/app.py') } }));
            await panel.send({ kind: 'experiment', message: { type: 'action', action: { type: 'answer', value: 'backend/services/reports.py', confidence: 4 } } });
            // Env actions from the page are refused: only the host reports what happened.
            await panel.send({ kind: 'experiment', message: { type: 'action', action: { type: 'env', kind: 'agent.prompt', data: { chars: 3 } } } });

            const dir = path.join(context.globalStorageUri.fsPath, 'experiments', 'sessions');
            await new Promise((resolve) => setTimeout(resolve, 50));
            const files = fs.readdirSync(dir).filter((name) => name.endsWith('.session.json'));
            assert.equal(files.length, 1, 'one session file, in the extension global storage');
            const saved = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
            assert.equal(saved.host, 'vscode');
            assert.equal(saved.participantId, 'P01');
            const first = saved.tasks.A1;
            assert.equal(first.counters.violations, 1, 'the refused analysis is a violation');
            assert.equal(first.counters.sceneOpens, 1);
            assert.equal(first.counters.fileOpens, 1);
            assert.equal(first.counters.agentPrompts, 0, 'the page cannot forge agent events');
            assert.ok(saved.events.some((event) => event.kind === 'file.opened' && event.data.path === 'app.py'), 'files are logged by relative path');

            await panel.send({ kind: 'experiment', message: { type: 'action', action: { type: 'withdraw' } } });
            await new Promise((resolve) => setTimeout(resolve, 50));
            assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith('.session.json')).length, 0, 'withdrawal deletes the session');
            assert.equal(indicator.visible, false);
        });
    } finally {
        context.cleanup();
    }
});

test('#1028 without experiment mode the gate lets every analysis run and records nothing', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { gateSceneCommands, experimentAllowsScene } = requireOut('core/experiment/sceneGate.js');
        let ran = 0;
        const [gated] = gateSceneCommands([{ id: 'codeXR.analysis.analyzeFile', module: 'ANALYSIS', description: '', handler: () => { ran += 1; } }]);
        await gated.handler();
        assert.equal(ran, 1);
        assert.equal(experimentAllowsScene(), true);
    });
});

test('#1028 wiring: manifest command, webpack entry, gated analysis registrations', () => {
    const manifest = JSON.parse(read('package.json'));
    assert.ok(manifest.contributes.commands.some((command) => command.command === 'codeXR.experiment.open' && command.title === 'Code-XR: Open Experiment Mode'));
    const webpack = read('webpack.config.js');
    assert.match(webpack, /experiment: \{ import: '\.\.\/\.\.\/packages\/experiment-mode\/src\/view\.js', library: \{ name: 'CodeXRExperiment'/);
    const registrations = read('src/features/analysis/commands/analysisCommandRegistrations.ts');
    assert.match(registrations, /\.\.\.gateSceneCommands\(registrations\)/);
    assert.match(registrations, /gateSceneCommands\(\[\.\.\.getRevealInSceneRegistrations\(context\), \.\.\.getAnalyzeInSceneRegistrations\(\)\]\)/);
    assert.match(read('src/app/commands/registerAllCommands.ts'), /getExperimentCommandRegistrations\(context\)/);
    const source = read('src/features/experiment/experimentMode.ts');
    assert.doesNotMatch(source, /\bfetch\(|https?\.request|require\(['"]https?['"]\)/, 'no network code');
});

test('#1050 prompts to external agents count from their transcripts after recording starts, never their text', async () => {
    const fsTmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'codexr-xm-agents-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { watchExternalAgentPrompts, promptEvents } = requireOut('core/experiment/externalAgentPrompts.js');
            const since = 1_000_000;
            assert.deepEqual(promptEvents([
                { type: 'turn-start', at: since - 1, prompt: 'old question' },
                { type: 'turn-start', at: since + 5, prompt: 'Which module is the hub?' },
                { type: 'step', at: since + 6 },
                { type: 'turn-end', at: since + 9, stopReason: 'end_turn' },
            ], since), [
                { kind: 'agent.prompt', data: { chars: 24 } },
                { kind: 'agent.turnEnd', data: { failed: false } },
            ]);

            const recorded = [];
            let deliver;
            let reset;
            const source = { id: 'claude-code:s1', updatedAt: () => since + 1, follow: (on, onReset) => { deliver = on; reset = onReset; return () => { deliver = null; }; } };
            const stale = { id: 'codex:old', updatedAt: () => since - 60000, follow: () => { throw new Error('a session not written since recording started is not followed'); } };
            const stop = watchExternalAgentPrompts({ roots: [fsTmp], since, record: (kind, data) => recorded.push({ kind, data }), discover: () => [source, stale], intervalMs: 10 });
            deliver([{ type: 'turn-start', at: since + 100, prompt: 'secret prompt text' }]);
            await new Promise((resolve) => setTimeout(resolve, 30));
            assert.deepEqual(recorded, [{ kind: 'agent.prompt', data: { chars: 18 } }]);
            assert.equal(JSON.stringify(recorded).includes('secret'), false);
            // #1266: a transcript written again is read whole again.
            reset();
            deliver([{ type: 'turn-start', at: since + 100, prompt: 'secret prompt text' }, { type: 'turn-start', at: since + 200, prompt: 'more' }]);
            assert.deepEqual(recorded.map(({ data }) => data.chars), [18, 4], 'nothing counts twice');
            stop();
            assert.equal(deliver, null, 'stopping stops following');
        });
    } finally {
        fs.rmSync(fsTmp, { recursive: true, force: true });
    }
});
