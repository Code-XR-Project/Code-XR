/**
 * SRV-7: the IDE and /code-xr serve their scenes over plain HTTP, hear of each
 * launch and share nothing by themselves, whatever the settings file says; the
 * rest of the file stays as the person has it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

test('a host without VS Code gets the settings it needs, and only those are changed', async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-headless-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const context = fakeExtensionContext({ root });
        const { ServerSettingsManager } = requireOut('core/server/serverSettingsManager.js');
        const { prepareHeadlessSettings } = requireOut('core/server/headlessSettings.js');
        const manager = ServerSettingsManager.getInstance(context);
        const file = manager.getSettingsFilePath();
        await manager.updateServerSettings({
            defaultPort: 4321, launch: { autoOpen: false, openMode: 'browser' },
            remoteAccess: { enabled: true, provider: 'cloudflare-quick' },
        });
        const before = manager.getServerSettings();

        await prepareHeadlessSettings(context);
        const after = manager.getServerSettings();
        assert.deepEqual(after.launch, { ...before.launch, openMode: 'lateralPanel', autoOpen: true });
        assert.deepEqual(after.remoteAccess, { ...before.remoteAccess, enabled: false });
        // The nonce is another one after each change.
        const changed = { launch: null, remoteAccess: null, configNonce: null };
        assert.deepEqual({ ...after, ...changed }, { ...before, ...changed });
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).remoteAccess.enabled, false, 'on disk too');

        fs.rmSync(file);
        await prepareHeadlessSettings(context);
        assert.equal(fs.existsSync(file), false, 'nothing to change, nothing is written');
    });
});
