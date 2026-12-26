'use strict';

/** The name of the person is chosen in two places, the scene and Claude Code's settings: the last one they touched counts (#1463). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime, core } = require('./helpers/runtimeHarness.cjs');
const { loadTs } = require('./helpers/loadTs.cjs');

test('#1463 a name chosen in the scene survives other settings and another start; the name setting still changes it', async (t) => {
    const kit = await createRuntime();
    t.after(() => kit.close());
    const { CollaborationProfileManager } = core('collaboration/collaborationProfileManager.ts');
    const { applyToCore, readStoredSettings } = loadTs('settings/applySettings.ts');
    const people = CollaborationProfileManager.getInstance();
    const named = () => { const { identityMode, customName, avatarId } = people.getConfiguration().profile; return [identityMode, customName, avatarId]; };
    const change = (some) => kit.runtime.applySettings({ ...kit.runtime.currentSettings(), ...some });
    const storageDir = kit.runtime.options.host.paths.globalStorageDir;
    // What a server does when it starts, over what the last one left on the disk.
    const start = (settings) => applyToCore(kit.runtime.context, settings, readStoredSettings(storageDir));

    await people.updateProfile({ identityMode: 'custom', customName: 'Ana', avatarId: 'avatar-3' });
    const chosen = named();
    await change({ speed: '2' });
    assert.deepEqual(named(), chosen, 'another setting');
    await start(kit.runtime.currentSettings());
    assert.deepEqual(named(), chosen, 'another chat');

    await change({ name: 'Ada' });
    assert.deepEqual(named(), ['custom', 'Ada', chosen[2]], 'the setting says a new one, and nothing about the avatar');
    await start({ ...kit.runtime.currentSettings(), name: '' });
    assert.deepEqual(named().slice(0, 2), ['anonymous', ''], 'cleared with no server running');
});
