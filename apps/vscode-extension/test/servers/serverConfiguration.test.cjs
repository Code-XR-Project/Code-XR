/**
 * Server Configuration in the SERVERS section and its commands
 * (features/servers): every option a person can pick, from the command to the
 * settings file and back to the row that shows it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

/** Runs `use` with the compiled commands over a settings file of its own. */
async function withServerConfiguration(use) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-server-config-'));
    const fake = createFakeVscode();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { ServerSettingsManager } = requireOut('core/server/serverSettingsManager.js');
            const manager = ServerSettingsManager.getInstance(fakeExtensionContext({ root }));
            await manager.ensureInitialized();
            const commands = requireOut('features/servers/commands/serverCommandRegistrations.js').getServerCommandRegistrations(fakeExtensionContext({ root }));
            const run = (id) => commands.find((command) => command.id === id).handler();
            await use({ fake, manager, requireOut, run });
        });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

test('SRV-8: "Configure" on a missing certificate asks for the files and saves them', async () => {
    await withServerConfiguration(async ({ fake, manager, run }) => {
        const file = (name) => [fake.vscode.Uri.file(path.join(os.tmpdir(), name))];
        for (const answer of ['HTTPS (custom certificates)', file('cert.pem'), file('key.pem')]) {
            fake.queueAnswer(answer);
        }

        await run('codexr.server.configure');

        const { mode, https } = JSON.parse(fs.readFileSync(manager.getSettingsFilePath(), 'utf8'));
        assert.deepEqual({ mode, https }, {
            mode: 'HTTPS',
            https: { certSource: 'custom', certPath: path.join(os.tmpdir(), 'cert.pem'), keyPath: path.join(os.tmpdir(), 'key.pem') },
        });
    });
});
