'use strict';

/**
 * Relaunching a stored visualization (features/visualize-data
 * visualizationRestorer): the message says what the server launch answered.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const STORED = { name: 'sales', folderName: 'sales_1', folderPath: '/x', indexPath: '/x/index.html', dataPath: '/x/data.json', isValid: true };

async function relaunch(result, running = []) {
    const fake = createFakeVscode();
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            requireOut('core/server/registry/activeServerRegistry.js').getActiveServerRegistry = () => ({ getAllServers: () => running });
            requireOut('core/server/launchServerWithFile.js').launchServerWithFile = async (...args) => {
                assert.deepEqual(args, [context, '/x/index.html', 'sales']);
                return result;
            };
            const { VisualizationRestorer } = requireOut('features/visualize-data/services/visualizationRestorer.js');
            await new VisualizationRestorer(context).launchVisualization(STORED);
        });
    } finally {
        context.cleanup();
    }
    return fake.messages.map(({ kind, message }) => [kind, message]);
}

test('a relaunched visualization says that it runs', async () => {
    assert.deepEqual(await relaunch({ success: true, serverUrl: 'http://localhost:1' }), [['info', 'Launched visualization: sales']]);
});

test('ANA-B7: a relaunch whose server fails says why', async () => {
    assert.deepEqual(await relaunch({ success: false, error: 'no free port' }), [['error', 'Failed to launch visualization "sales": no free port']]);
    assert.deepEqual(await relaunch({ success: false }), [['error', 'Failed to launch visualization "sales": Unknown error']]);
});

test('a stored visualization opens although another one with the same name is running', async () => {
    const other = { customName: 'sales', htmlFile: '/other/index.html' };
    assert.deepEqual(await relaunch({ success: true }, [other]), [['info', 'Launched visualization: sales']]);
    assert.deepEqual(await relaunch({ success: true }, [{ ...other, htmlFile: '/x/index.html' }]), [['info', 'Visualization "sales" is already running']]);
});
