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

/** A row as the tree shows it. */
const shown = ({ label, tooltip, iconPath }) => ({ label, tooltip, icon: iconPath.id });

/**
 * Every option of Server Configuration in turn: what the person answers, and
 * then the messages and what changed in the settings and in the rows (SRV-9).
 */
test('SRV-9: every option, from the click to the file and back to its row', async () => {
    const steps = [];
    await withServerConfiguration(async ({ fake, manager, requireOut, run }) => {
        const { ServersSectionProvider } = requireOut('features/servers/views/ServersSectionProvider.js');
        const provider = new ServersSectionProvider(fakeExtensionContext());
        const settings = () => {
            const { configNonce: _nonce, version: _version, ...rest } = JSON.parse(fs.readFileSync(manager.getSettingsFilePath(), 'utf8'));
            return rest;
        };
        const rows = async () => {
            const [group, start] = await provider.getChildren();
            return [start, ...await provider.getChildren(group)].map(shown);
        };
        const step = async (id, ...answers) => {
            answers.forEach((answer) => fake.queueAnswer(answer));
            fake.messages.length = 0;
            await run(`codexr.server.config.${id}`);
            const now = { settings: settings(), rows: await rows() };
            steps.push({
                id, answers,
                messages: fake.messages.map(({ kind, message, items }) => ({ kind, message, items })),
                settings: Object.fromEntries(Object.entries(now.settings).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before.settings[key]))),
                rows: now.rows.filter((row, index) => JSON.stringify(row) !== JSON.stringify(before.rows[index])),
            });
            before = now;
        };
        const file = (name) => [{ fsPath: `/certs/${name}` }];

        let before = { settings: settings(), rows: await rows() };
        steps.push({ id: 'at first', ...before });
        await step('httpMode', undefined);
        await step('httpMode', 'HTTP', 'No');
        await step('httpMode', 'HTTP', 'Yes');
        await step('httpMode', 'HTTPS (custom certificates)', undefined);
        await step('httpMode', 'HTTPS (custom certificates)', file('cert.pem'), undefined);
        await step('httpMode', 'HTTPS (custom certificates)', file('cert.pem'), file('key.pem'));
        await step('httpMode', 'HTTPS (generated local certificates)');
        await manager.updateServerSettings({ https: { certSource: 'custom', certPath: '', keyPath: '' } });
        await step('port', undefined);
        await step('port', '4200');
        await step('autoOpen');
        await step('autoOpen');
        await step('openMode');
        await step('openMode');
        await step('localNetwork');
        await step('remoteAccess', undefined);
        await step('resetToDefault', 'Cancel');
        await step('resetToDefault', 'Reset to Default');
    });
    const golden = path.join(__dirname, 'fixtures', 'serverConfiguration.golden.json');
    const taken = JSON.parse(JSON.stringify(steps));
    if (process.env.CODEXR_UPDATE_GOLDEN === '1') {
        fs.writeFileSync(golden, `${JSON.stringify(taken, null, 2)}\n`);
    }
    assert.deepEqual(taken, JSON.parse(fs.readFileSync(golden, 'utf8')));
});
