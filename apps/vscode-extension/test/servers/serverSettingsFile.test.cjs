/** The file with the settings of the servers: whoever reads it finds all of it, with the last change. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

test('#1303 changes made at once leave the last one in the file, and never half of it', async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-settings-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { ServerSettingsManager } = requireOut('core/server/serverSettingsManager.js');
        const manager = ServerSettingsManager.getInstance(fakeExtensionContext({ root }));
        await manager.ensureInitialized();
        const file = manager.getSettingsFilePath();
        const broken = [];
        for (let round = 0; round < 40; round++) {
            const writes = [2000, 10, 1000].map((length, at) => manager.updateServerSettings({ defaultPort: 4000 + round * 3 + at, https: { certSource: 'custom', certPath: 'c'.repeat(length), keyPath: '' } }));
            const done = Promise.all(writes).then(() => true);
            while (await Promise.race([done, new Promise((next) => setImmediate(next, false))]) !== true) {
                try { JSON.parse(fs.readFileSync(file, 'utf8')); } catch { broken.push(round); }
            }
            assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).defaultPort, 4002 + round * 3, 'the last one');
        }
        assert.deepEqual(broken, []);
        assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)], 'no temporary file is left');
    });
});
