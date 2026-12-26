'use strict';

/**
 * ANA-B6: the commands of the BABIA EXAMPLES section, run against the live
 * sidebar tree the way extension.ts wires them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

function addExample(extensionPath, name) {
    const directory = path.join(extensionPath, 'examples', 'charts', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'index.html'), '<a-scene></a-scene>');
}

async function withExamples(callback) {
    const fake = createFakeVscode();
    const context = fakeExtensionContext();
    const extensionPath = fs.mkdtempSync(path.join(context.globalStorageUri.fsPath, 'extension-'));
    context.extensionPath = extensionPath;
    addExample(extensionPath, 'pie');
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { ModularTreeDataProvider } = requireOut('app/sidebar/ModularTreeDataProvider.js');
            const { registerAllCommands } = requireOut('app/commands/registerAllCommands.js');
            const tree = new ModularTreeDataProvider(context);
            registerAllCommands(context, tree);
            const section = tree.getSectionProvider('babiaExamples');
            const rowsShown = async () => (await section.getChildren()).filter((row) => row.babiaItemType === 'example-item').length;
            try {
                await callback({ fake, extensionPath, rowsShown, section });
            } finally {
                tree.dispose();
            }
        });
    } finally {
        context.cleanup?.();
    }
}

test('Refresh Examples looks at the examples folder again and redraws the section', async () => {
    await withExamples(async ({ fake, extensionPath, rowsShown, section }) => {
        assert.equal(await rowsShown(), 1);
        addExample(extensionPath, 'mix');
        let redrawn = 0;
        section.onDidChangeTreeData(() => { redrawn += 1; });

        await fake.registeredCommands.get('codeXR.babiaExamples.refresh')();

        assert.deepEqual(fake.messages.map((entry) => entry.message), ['Babia examples refreshed']);
        assert.ok(redrawn > 0, 'the section is redrawn');
        assert.equal(await rowsShown(), 2);
    });
});

test('the details of an invalid example are shown on lines of their own', async () => {
    const opened = [];
    const fake = createFakeVscode({ overrides: {
        workspace: { openTextDocument: async (options) => { opened.push(options); return options; } },
        window: { showTextDocument: async () => undefined },
    } });
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { ExampleClickHandler } = requireOut('features/examples/views/handleExampleClicks.js');
            fake.queueAnswer('Show Details');
            await new ExampleClickHandler(context).handleExampleClick({ name: 'pie', category: 'pie', directory: '/d', htmlFilePath: '', isValid: false });
        });
    } finally {
        context.cleanup?.();
    }
    assert.deepEqual(opened[0].content.split('\n').slice(0, 5), ['Example: pie', 'Category: pie', 'Directory: /d', 'HTML File: Not found', 'Valid: No']);
});

test('from the palette, launching an example or showing its details asks which one', async () => {
    await withExamples(async ({ fake }) => {
        for (const id of ['codeXR.babiaExamples.launchExample', 'codeXR.babiaExamples.showDetails']) {
            fake.dialogs.length = 0;
            await fake.registeredCommands.get(id)();
            assert.deepEqual(fake.dialogs.map(({ kind, options }) => [kind, options.items?.map(({ label }) => label)]), [['quickPick', ['Pie']]], id);
        }
        assert.deepEqual(fake.messages, [], 'a cancelled picker says nothing');
    });
});

test('Open Examples Folder opens the examples of the extension in a window of its own', async () => {
    await withExamples(async ({ fake, extensionPath }) => {
        fake.vscode.workspace.workspaceFolders = [{ name: 'mine', uri: fake.vscode.Uri.file('/work/mine') }];
        fake.executedCommands.length = 0;
        await fake.registeredCommands.get('codeXR.babiaExamples.openFolder')();
        const [{ id, args }] = fake.executedCommands;
        assert.deepEqual([id, args[0].fsPath, args[1]], ['vscode.openFolder', path.join(extensionPath, 'examples', 'charts'), { forceNewWindow: true }]);
    });
});
