'use strict';

/**
 * #1225: while Python is being set up every section of the side bar shows
 * itself disabled; the end of the set-up must draw all of them again, not only
 * the Python one. Runs from out/ under the fake vscode.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const settled = () => new Promise((resolve) => setTimeout(resolve, 120));

test('the side bar is drawn whole when the Python set-up starts, fails or ends, and only its own row in between', async () => {
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { PythonEnvUiStateService } = requireOut('core/python-env/pythonEnvUiState.js');
            const { ModularTreeDataProvider } = requireOut('app/sidebar/ModularTreeDataProvider.js');
            const python = PythonEnvUiStateService.getInstance();
            const tree = new ModularTreeDataProvider(context);
            const redrawn = [];
            tree.onDidChangeTreeData((element) => redrawn.push(element ? element.sectionType : 'everything'));
            const step = async (change) => {
                redrawn.length = 0;
                change();
                await settled();
                return [...redrawn];
            };
            const disabled = async () => (await tree.getChildren()).filter((section) => /^Disabled/.test(String(section.description))).length;

            assert.deepEqual(await step(() => python.beginInstallation('Creating the environment')), ['everything']);
            assert.ok(await disabled() > 0);
            assert.deepEqual(await step(() => python.reportProgress('Installing packages')), ['pythonEnv']);
            assert.deepEqual(await step(() => python.setError('No Python')), ['everything']);
            assert.deepEqual(await step(() => python.setReady('Ready')), ['everything']);
            assert.equal(await disabled(), 0);
            tree.dispose();
        });
    } finally {
        context.cleanup();
    }
});
