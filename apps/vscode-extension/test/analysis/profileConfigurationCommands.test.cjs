/**
 * The Load Profile and Delete Profile commands
 * (src/features/analysis/sections/settings/profileSettings.ts) with corrupt,
 * nameless and foreign files in the profiles folder. The walk of
 * settingsCommands.test.cjs covers the usual path.
 *
 * It runs the compiled commands from out/ under the fake vscode, with a
 * temporary globalStorage directory and a storage that records. Listing order
 * is whatever readdir returns, so items are compared after sorting by label.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require(path.join(projectRoot, 'test', 'helpers', 'fakeVscode.cjs'));

async function withProfileCommands(body) {
    const fake = createFakeVscode();
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { SessionWatcherManager } = requireOut('core/analysis/watchers/sessionWatcherManager.js');
            let watcherRefreshes = 0;
            SessionWatcherManager.refreshActiveWatcherConfigurations = async () => { watcherRefreshes += 1; return 0; };
            const { profileSetting } = requireOut('features/analysis/sections/settings/profileSettings.js');
            const updates = [];
            const storage = { updateConfiguration: async (configuration) => { updates.push(configuration); } };
            let refreshes = 0;
            const registrations = profileSetting(storage, context).commands(() => { refreshes += 1; });
            await body({
                fake,
                run: (commandId) => registrations.find((entry) => entry.id === commandId).handler(),
                profilesDir: path.join(context.globalStorageUri.fsPath, 'analysis_settings'),
                updates,
                refreshes: () => refreshes,
                watcherRefreshes: () => watcherRefreshes,
            });
        });
    } finally {
        context.cleanup();
    }
}

function writeProfiles(profilesDir) {
    fs.mkdirSync(profilesDir, { recursive: true });
    const savedAt = '2026-01-02T03:04:05.000Z';
    fs.writeFileSync(path.join(profilesDir, 'Alpha.json'), JSON.stringify({
        name: 'Alpha',
        savedAt,
        version: '1.0',
        configuration: { chartType: 'bars' },
    }));
    fs.writeFileSync(path.join(profilesDir, 'nameless.json'), JSON.stringify({ savedAt, configuration: {} }));
    fs.writeFileSync(path.join(profilesDir, 'broken.json'), '{ not json');
    fs.writeFileSync(path.join(profilesDir, 'notes.txt'), 'ignored');
    return {
        alpha: {
            label: 'Alpha',
            description: `Saved: ${new Date(savedAt).toLocaleString()}`,
            detail: 'Version: 1.0',
            profilePath: path.join(profilesDir, 'Alpha.json'),
        },
        nameless: {
            label: 'nameless',
            description: `Saved: ${new Date(savedAt).toLocaleString()}`,
            detail: 'Version: Unknown',
            profilePath: path.join(profilesDir, 'nameless.json'),
        },
        broken: {
            label: 'broken',
            description: 'Invalid profile data',
            detail: 'This profile may be corrupted',
            profilePath: path.join(profilesDir, 'broken.json'),
        },
    };
}

const byLabel = (left, right) => left.label.localeCompare(right.label);

for (const [commandId, noun] of [['codeXR.analysis.loadProfile', 'load'], ['codeXR.analysis.deleteProfile', 'delete']]) {
    test(`${noun} profile: no directory and an empty directory both report "No saved profiles found"`, async () => {
        await withProfileCommands(async ({ fake, run, profilesDir, refreshes }) => {
            await run(commandId);
            fs.mkdirSync(profilesDir, { recursive: true });
            fs.writeFileSync(path.join(profilesDir, 'readme.txt'), 'not a profile');
            await run(commandId);
            assert.deepEqual(fake.messages, [
                { kind: 'info', message: 'No saved profiles found', items: [] },
                { kind: 'info', message: 'No saved profiles found', items: [] },
            ]);
            assert.deepEqual(fake.dialogs, []);
            assert.equal(refreshes(), 2);
        });
    });

    test(`${noun} profile: the quick pick lists every .json, named, nameless and corrupt, and cancelling does nothing`, async () => {
        await withProfileCommands(async ({ fake, run, profilesDir, updates }) => {
            const expected = writeProfiles(profilesDir);
            await run(commandId);
            assert.equal(fake.dialogs.length, 1);
            const { items, options } = fake.dialogs[0].options;
            assert.deepEqual([...items].sort(byLabel), [expected.alpha, expected.broken, expected.nameless]);
            assert.deepEqual(options, noun === 'load'
                ? { placeHolder: 'Select a configuration profile to load', title: 'Load Configuration Profile' }
                : { placeHolder: 'Select a configuration profile to delete', title: 'Delete Configuration Profile' });
            assert.deepEqual(fake.messages, []);
            assert.deepEqual(updates, []);
            assert.equal(fs.readdirSync(profilesDir).length, 4);
        });
    });
}

test('load profile: picking and confirming replaces the configuration with the profile\'s', async () => {
    await withProfileCommands(async ({ fake, run, profilesDir, updates }) => {
        const expected = writeProfiles(profilesDir);
        fake.queueAnswer(expected.alpha);
        fake.queueAnswer('Cancel');
        await run('codeXR.analysis.loadProfile');
        assert.deepEqual(updates, []);

        fake.queueAnswer(expected.alpha);
        fake.queueAnswer('Load Profile');
        await run('codeXR.analysis.loadProfile');
        assert.deepEqual(updates, [{ chartType: 'bars' }]);
        assert.deepEqual(fake.messages, [
            {
                kind: 'warning',
                message: 'This will replace your current configuration with "Alpha". Are you sure?',
                items: ['Load Profile', 'Cancel'],
            },
            {
                kind: 'warning',
                message: 'This will replace your current configuration with "Alpha". Are you sure?',
                items: ['Load Profile', 'Cancel'],
            },
            { kind: 'info', message: 'Configuration profile "Alpha" loaded successfully', items: [] },
        ]);
    });
});

test('load profile: a corrupt profile picked and confirmed fails with an error toast', async () => {
    await withProfileCommands(async ({ fake, run, profilesDir, updates }) => {
        const expected = writeProfiles(profilesDir);
        fake.queueAnswer(expected.broken);
        fake.queueAnswer('Load Profile');
        await run('codeXR.analysis.loadProfile');
        assert.deepEqual(updates, []);
        assert.equal(fake.messages.length, 2);
        assert.equal(fake.messages[1].kind, 'error');
        assert.match(fake.messages[1].message, /^Failed to load profile: /);
    });
});

test('delete profile: picking and confirming removes the file; cancelling keeps it', async () => {
    await withProfileCommands(async ({ fake, run, profilesDir }) => {
        const expected = writeProfiles(profilesDir);
        fake.queueAnswer(expected.nameless);
        fake.queueAnswer('Cancel');
        await run('codeXR.analysis.deleteProfile');
        assert.equal(fs.existsSync(expected.nameless.profilePath), true);

        fake.queueAnswer(expected.nameless);
        fake.queueAnswer('Delete Profile');
        await run('codeXR.analysis.deleteProfile');
        assert.equal(fs.existsSync(expected.nameless.profilePath), false);
        assert.deepEqual(fake.messages, [
            {
                kind: 'warning',
                message: 'Are you sure you want to delete the profile "nameless"? This action cannot be undone.',
                items: ['Delete Profile', 'Cancel'],
            },
            {
                kind: 'warning',
                message: 'Are you sure you want to delete the profile "nameless"? This action cannot be undone.',
                items: ['Delete Profile', 'Cancel'],
            },
            { kind: 'info', message: 'Configuration profile "nameless" deleted successfully', items: [] },
        ]);
    });
});

test('loading a profile and resetting reach the analyses that are running', async () => {
    await withProfileCommands(async ({ fake, run, profilesDir, watcherRefreshes }) => {
        fake.queueAnswer(writeProfiles(profilesDir).alpha);
        fake.queueAnswer('Load Profile');
        await run('codeXR.analysis.loadProfile');
        assert.equal(watcherRefreshes(), 1);
        fake.queueAnswer('Reset to Defaults');
        await run('codeXR.analysis.resetToDefaults');
        assert.equal(watcherRefreshes(), 2);
    });
});

test('a file that holds no configuration is not said to be loaded', async () => {
    await withProfileCommands(async ({ fake, run, profilesDir, updates }) => {
        writeProfiles(profilesDir);
        const profilePath = path.join(profilesDir, 'other.json');
        fs.writeFileSync(profilePath, '{"name":"other"}');
        fake.queueAnswer({ label: 'other', profilePath });
        fake.queueAnswer('Load Profile');
        await run('codeXR.analysis.loadProfile');
        assert.deepEqual(updates, []);
        assert.deepEqual([fake.messages[1].kind, fake.messages[1].message], ['error', 'Failed to load profile: "other" holds no configuration']);
    });
});
