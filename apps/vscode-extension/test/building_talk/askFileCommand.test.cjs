'use strict';

/**
 * #1005: "Code-XR: Ask This File..." in VS Code, against fakeVscode. The
 * analysis is the agent-context fixture, found through the risk lens's pick
 * (the widest live folder analysis that holds the file). Its folder is not a
 * Git repository, so the answers come from the metrics alone.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const FIXTURE = path.join(__dirname, '..', 'ai_agents', 'fixtures', 'agent-context');

function fakeEditor() {
    class Range { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } }
    class CodeLens { constructor(range, command) { this.range = range; this.command = command; } }
    const state = { opened: [], shown: [] };
    const fake = createFakeVscode({
        overrides: {
            Range, CodeLens,
            QuickPickItemKind: { Separator: -1, Default: 0 },
            RelativePattern: class { constructor(base, pattern) { Object.assign(this, { base, pattern }); } },
            languages: { registerCodeLensProvider: () => ({ dispose() {} }) },
            workspace: {
                createFileSystemWatcher: () => ({ onDidCreate: () => ({ dispose() {} }), onDidChange: () => ({ dispose() {} }), onDidDelete: () => ({ dispose() {} }), dispose() {} }),
                openTextDocument: async (options) => { state.opened.push(options); return options; },
            },
            window: { showTextDocument: async (document, options) => { state.shown.push(options); } },
        },
    });
    return { fake, state };
}

function sessionsHost(root) {
    return {
        sessions: () => [{ targetPath: root, targetType: 'directory', status: 'monitoring', staticDir: FIXTURE, startedAt: 1 }],
        onSessionsChanged: () => ({ dispose() {} }),
        hasData: () => true,
    };
}

test('#1005 Ask This File: a message without an analysis, then suggested questions, typed questions, follow-ups and the AI switch', async () => {
    const { fake, state } = fakeEditor();
    await withFakeVscode(fake, async ({ requireOut }) => {
        const vscode = fake.vscode;
        // The lens first: the commands module then shares its instance (requireOut always loads fresh).
        const { registerRiskLens } = requireOut('features/ai-agents/services/riskLens.js');
        const commands = requireOut('features/ai-agents/commands/askFileCommands.js');
        const aiCalls = [];
        require(path.join(__dirname, '..', '..', 'out', 'core', 'host', 'hostRegistry.js')).initializeHost({
            interpretWithAi: async (request) => {
                aiCalls.push(request);
                return { ok: true, provider: 'Fake AI', text: JSON.stringify({ answer: 'I am the cart and my checkout is long [F2].', cites: ['F2'] }) };
            },
        });
        const [registration] = commands.getAskFileCommandRegistrations();
        assert.equal(registration.id, 'codeXR.editor.askFile');

        // No analysis covers the file: one message, nothing asked.
        assert.equal(await commands.askFile(vscode.Uri.file('/elsewhere/x.ts')), null);
        assert.deepEqual(fake.messages.map((message) => message.message), [commands.NO_ANALYSIS_MESSAGE]);

        const root = path.resolve('/work/shop');
        registerRiskLens(fakeExtensionContext(), sessionsHost(root));
        const uri = vscode.Uri.file(path.join(root, 'core', 'cart.ts'));

        // Suggested questions, in English (the editor's language), then "type your own".
        const items = commands.askFileItems('en');
        fake.queueAnswer(items[1]);
        const first = await commands.askFile(uri);
        const pick = fake.dialogs.at(-1).options;
        assert.match(pick.options.title, /^Ask cart\.ts \(from the analysis and Git \(offline\)\)$/);
        assert.equal(pick.items.at(-1).label, '$(edit) Type your own question…');
        assert.equal(first.ok, true);
        assert.equal(first.path, 'core/cart.ts');
        assert.equal(first.answer.source, 'local');
        assert.equal(first.answer.intent, 'complexity');
        assert.equal(aiCalls.length, 0, 'the AI is off by default');
        assert.equal(state.opened.at(-1).language, 'markdown');
        assert.match(state.opened.at(-1).content, /^# cart\.ts/);
        assert.match(state.opened.at(-1).content, /Local answer, composed from the facts \(no network\)\./);
        assert.equal(state.shown.at(-1).viewColumn, vscode.ViewColumn.Beside);

        // A typed question, with the AI on: the earlier turn travels with it.
        await vscode.workspace.getConfiguration('codeXR.editor.askFile').update('useAi', true);
        fake.queueAnswer(items.at(-1));
        fake.queueAnswer('  what should I do before I change you?  ');
        const second = await commands.askFile(uri);
        assert.equal(fake.dialogs.at(-1).kind, 'inputBox');
        assert.match(fake.dialogs.at(-2).options.options.title, /with your AI/);
        assert.equal(second.answer.source, 'ai');
        assert.equal(second.answer.provider, 'Fake AI');
        assert.deepEqual(second.answer.cites, ['F2']);
        assert.equal(aiCalls.length, 1);
        assert.match(aiCalls[0].prompt, /what should I do before I change you\?/);
        assert.match(aiCalls[0].prompt, new RegExp(first.answer.text.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the first answer is the follow-up context');

        // A question given by a caller (the IDE bridge, a keybinding) skips the pick; Esc asks nothing.
        await vscode.workspace.getConfiguration('codeXR.editor.askFile').update('useAi', false);
        const dialogs = fake.dialogs.length;
        const given = await commands.askFile(uri.toString(), 'who knows you best?');
        assert.equal(fake.dialogs.length, dialogs);
        assert.equal(given.answer.intent, 'authors');
        assert.equal(await commands.askFile(uri), null);
        commands.clearAskFileConversations();
    });
});

test('#1005 the answers follow the editor language: Spanish for es-*, English otherwise', async () => {
    const { fake } = fakeEditor();
    await withFakeVscode(fake, async ({ requireOut }) => {
        const { editorTalkLang, askFileItems } = requireOut('features/ai-agents/commands/askFileCommands.js');
        assert.equal(editorTalkLang('es'), 'es');
        assert.equal(editorTalkLang('es-ES'), 'es');
        assert.equal(editorTalkLang('en-US'), 'en');
        assert.equal(editorTalkLang('pt-br'), 'en');
        assert.equal(askFileItems('es').at(-1).label, '$(edit) Escribir mi propia pregunta…');
        assert.equal(askFileItems('es').length, 9);
    });
});
