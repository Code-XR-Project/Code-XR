/** The server settings are one file for every window: none undoes what another saved, a damaged file is not overwritten, and whoever reads it finds all of it. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

/** Two managers over one storage, as two windows have. */
async function withTwoWindows(body, before = () => undefined) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-server-settings-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { ServerSettingsManager } = requireOut('core/server/serverSettingsManager.js');
            const context = fakeExtensionContext({ root });
            const windows = [new ServerSettingsManager(context), new ServerSettingsManager(context)];
            const file = windows[0].getSettingsFilePath();
            before(file);
            for (const window of windows) { await window.ensureInitialized(); }
            await body({ windows, file, saved: () => JSON.parse(fs.readFileSync(file, 'utf8')) });
        });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

test('a change in one window keeps the ones another window made', async () => {
    await withTwoWindows(async ({ windows: [first, second], saved }) => {
        await first.updateServerSettings({ localNetwork: false });
        assert.equal(second.getServerSettings().localNetwork, false, 'the other window closes its servers too');
        await second.updateServerSettings({ defaultPort: 4000 });
        assert.deepEqual([saved().localNetwork, saved().defaultPort], [false, 4000]);
        assert.equal(first.getServerSettings().defaultPort, 4000);

        await Promise.all([first.updateServerSettings({ defaultPort: 4100 }), first.updateServerSettings({ mode: 'HTTP' })]);
        assert.deepEqual([saved().localNetwork, saved().defaultPort, saved().mode], [false, 4100, 'HTTP']);
        assert.equal(fs.readdirSync(path.dirname(first.getSettingsFilePath())).filter((name) => name.endsWith('.tmp')).length, 0);
    });
});

test('a file that cannot be read is left as it is, and does not undo what the window uses', async () => {
    const half = '{\n  "mode": "HTTPS",\n  "defaultPort": 41';
    await withTwoWindows(async ({ windows: [first], file, saved }) => {
        assert.equal(fs.readFileSync(file, 'utf8'), half);
        assert.equal(first.getServerSettings().defaultPort, 3000);
        await first.updateServerSettings({ localNetwork: false });
        assert.equal(saved().localNetwork, false);
        fs.writeFileSync(file, half);
        assert.equal(first.getServerSettings().localNetwork, false);
    }, (file) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, half);
    });
});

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
