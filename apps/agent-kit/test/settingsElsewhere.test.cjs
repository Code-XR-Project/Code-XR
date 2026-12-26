'use strict';

/** #1470: every open chat has a server with its own copy of the settings, and what one of them changes counts for the others. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('./helpers/runtimeHarness.cjs');
const { loadTs } = require('./helpers/loadTs.cjs');

const { readStoredSettings, storeSettings } = loadTs('settings/applySettings.ts');
const { launcherHandler } = loadTs('mcp/launcherCommand.ts');
const { DEFAULT_KIT_SETTINGS } = loadTs('settings/kitSettings.ts');

test('#1470 share off in another chat holds here, for its next scene and in what this one stores', async (t) => {
    const kit = await createRuntime();
    t.after(() => kit.close());
    const storageDir = kit.runtime.options.host.paths.globalStorageDir;
    const elsewhere = (some) => storeSettings(storageDir, { ...readStoredSettings(storageDir), ...some });
    // The hooks of this chat go on bringing what they loaded with.
    const run = async (args) => JSON.parse((await launcherHandler({ root: kit.root, runtime: kit.runtime }).call({ args, session: 'b', reply: 'answer', settings: DEFAULT_KIT_SETTINGS })).content[0].text).text;
    const shown = async (key) => (await run(`config ${key}`)).split('\n')[0];

    assert.match(await shown('network'), /^network: on/);
    await elsewhere({ network: false });
    await run('config palette sunset');
    assert.deepEqual([readStoredSettings(storageDir).network, readStoredSettings(storageDir).palette], [false, 'sunset'], 'only what changed here is written');
    assert.match(await shown('network'), /^network: off/);

    // Claude's own tools open scenes too, with no command typed.
    await elsewhere({ network: true, chart: 'cyls' });
    await kit.analyze();
    assert.equal(kit.runtime.currentSettings().chart, 'cyls');

    await elsewhere({ network: false });
    assert.match(await shown('network'), /^network: on/, 'an open scene keeps what it was opened with');
    await kit.runtime.stopScene();
    assert.match(await shown('network'), /^network: off/);
});
