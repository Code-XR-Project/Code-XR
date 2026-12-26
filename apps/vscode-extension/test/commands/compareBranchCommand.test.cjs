'use strict';

/** "Compare branch metrics" before it has a folder to compare. */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

async function compareWith(workspaceFolders) {
    const fake = createFakeVscode({ overrides: { window: { showWorkspaceFolderPick: async () => undefined } } });
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            fake.vscode.workspace.workspaceFolders = workspaceFolders;
            await requireOut('features/metrics-in-editor/compareBranchMetricsCommand.js').compareBranchMetricsCommand(context);
        });
    } finally {
        context.cleanup?.();
    }
    return fake.messages.map(({ message }) => message);
}

test('comparing branch metrics asks for a folder only when none is open', async () => {
    assert.deepEqual(await compareWith(undefined), ['Open a folder under Git to compare its branch metrics.']);
    const folder = (name) => ({ name, uri: { fsPath: `/work/${name}` } });
    assert.deepEqual(await compareWith([folder('a'), folder('b')]), [], 'the person cancelled the picker');
});
