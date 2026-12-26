const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');
const { assertAbsent, readConcatenated } = require('../helpers/sourceText.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
// The collaboration room server and the modules split out of it: negative
// guards on "the room" read all of them, so code moving between them cannot
// slip past a guard.
const ROOM_SERVER_FILES = [
    'src/core/server/collaboration/collaborationRoomServer.ts',
    'src/core/server/collaboration/roomTypes.ts',
    'src/core/server/collaboration/roomMessageCodec.ts',
    'src/core/server/collaboration/participantIdentity.ts',
    'src/core/server/collaboration/roomRegistry.ts',
    'src/core/server/collaboration/roomSharedState.ts',
];

function readProjectFile(...parts) {
    return fs.readFileSync(path.join(projectRoot, ...parts), 'utf8');
}

/** The settings of a computer whose file holds `saved` (none: a new installation), and its share manager. */
async function sharingWith(saved, body) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-sharing-'));
    try {
        const vscode = createFakeVscode();
        await withFakeVscode(vscode, async ({ requireOut }) => {
            const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
            const { ServerSettingsManager } = requireOut('core/server/serverSettingsManager.js');
            const { RemoteAccessManager } = requireOut('core/remote-access/remoteAccessManager.js');
            const context = fakeExtensionContext({ root: folder });
            const file = path.join(context.globalStorageUri.fsPath, 'server-settings.json');
            if (saved) {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, JSON.stringify({ remoteAccess: saved }));
            }
            const settings = ServerSettingsManager.getInstance(context);
            await settings.ensureInitialized();
            const manager = RemoteAccessManager.initialize(context);
            const asked = [];
            // The person says no to the download: nothing leaves this computer.
            manager.binaryManager.resolveBinary = async (mayAsk) => { asked.push(mayAsk); return null; };
            const server = { createInvitation() {}, getRemoteSessionAuthority() {}, setRemotePublicUrl() {} };
            const id = getActiveServerRegistry().registerServer({ port: 3000, url: 'http://localhost:3000', launchMode: 'browser', certMode: 'http', timestamp: 1, serverInstance: server }).id;
            for (let i = 0; i < 20; i += 1) {
                await new Promise((resolve) => { setImmediate(resolve); });
            }
            await body({ settings, manager, asked, id, vscode });
        });
    } finally {
        // The settings may still be on their way to the disk.
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    }
}

test('a new installation opens no internet link and asks for no download until the person shares (#1226)', async () => {
    await sharingWith(null, async ({ settings, manager, asked, id }) => {
        assert.equal(settings.getServerSettings().remoteAccess.enabled, false);
        assert.deepEqual(asked, [], 'a server that starts');
        assert.equal((await manager.startSharing(id)).status, 'stopped');
        assert.deepEqual(asked, [true], 'asked for: with the setting off too');
        assert.equal(settings.getServerSettings().remoteAccess.enabled, false);
    });
});

test('a saved "every analysis" setting is kept, on or off, with or without the old marker (#1226)', async () => {
    for (const saved of [{ enabled: true, enabledByDefaultApplied: true }, { enabled: true }]) {
        await sharingWith(saved, async ({ settings, asked }) => {
            assert.deepEqual(asked, [true], 'shared by itself');
            assert.equal(settings.getServerSettings().remoteAccess.enabled, false, 'declining the download turns it off');
        });
    }
    for (const saved of [{ enabled: false, enabledByDefaultApplied: true }, { enabled: false }]) {
        await sharingWith(saved, async ({ settings, asked }) => {
            assert.deepEqual(asked, []);
            assert.equal(settings.getServerSettings().remoteAccess.enabled, false);
        });
    }
});

test('invitation links carry no TTL and the download consent is asked once', () => {
    const authority = readProjectFile('src', 'core', 'remote-access', 'remoteSessionAuthority.ts');
    const pairingApi = readProjectFile('src', 'core', 'server', 'remote', 'remotePairingApi.ts');
    const binaryManager = readProjectFile('src', 'core', 'remote-access', 'cloudflaredBinaryManager.ts');
    // The 30-minute invitation TTL made the sidebar's address die while the
    // tunnel stayed up. Invitations now live until revocation.
    assert.doesNotMatch(authority, /INVITATION_TTL_MS/);
    assert.doesNotMatch(pairingApi, /expire 30 minutes/);
    assert.match(pairingApi, /Invitation links only work while the host is sharing the server/);
    // The other TTLs are untouched: the code, the session and the one-shot
    // tokens keep their windows.
    assert.match(authority, /PAIRING_TTL_MS = 5 \* 60 \* 1000/);
    assert.match(authority, /SESSION_TTL_MS = 12 \* 60 \* 60 \* 1000/);
    assert.match(authority, /BROWSER_TOKEN_TTL_MS = 2 \* 60 \* 1000/);
    // cloudflared download: the modal is remembered after the first accept.
    assert.match(binaryManager, /codexr\.cloudflaredDownloadConsented/);
    assert.match(binaryManager, /globalState\.update\(CLOUDFLARED_CONSENT_KEY, true\)/);
});

test('remote HTTP and WebSocket access require server-issued sessions', () => {
    const httpServer = readProjectFile('src', 'core', 'server', 'httpServer.ts');
    // Cookie policy and the pairing endpoints live in the extracted remote/ modules.
    const accessPolicy = readProjectFile('src', 'core', 'server', 'remote', 'remoteAccessPolicy.ts');
    const pairingApi = readProjectFile('src', 'core', 'server', 'remote', 'remotePairingApi.ts');
    const roomServer = readProjectFile(
        'src',
        'core',
        'server',
        'collaboration',
        'collaborationRoomServer.ts',
    );
    const broadcastServer = readProjectFile(
        'src',
        'core',
        'server',
        'broadcast',
        'screenBroadcastSignalingServer.ts',
    );
    assert.match(accessPolicy, /resolveCookie\(req\.headers\.cookie\)/);
    assert.match(pairingApi, /HttpOnly; SameSite=Lax/);
    assert.match(httpServer, /isRequestAuthorized\(req, requestUrl\)\) \{\s+sendNotInvited\(req, res\);\s+return true;/);
    assert.match(httpServer, /safeRequestUrl/);
    assert.match(roomServer, /authorizeUpgrade/);
    assert.match(roomServer, /peer\.session\?\.profile/);
    assertAbsent(readConcatenated(ROOM_SERVER_FILES), /broadcastProfileConfiguration/, { canary: /peer\.session\?\.profile/ });
    assert.match(broadcastServer, /this\.authorizeUpgrade\(req\)/);
});

test('cloudflared is pinned, checksum-verified, and launched without a shell', () => {
    const binaryManager = readProjectFile(
        'src',
        'core',
        'remote-access',
        'cloudflaredBinaryManager.ts',
    );
    const remoteManager = readProjectFile(
        'src',
        'core',
        'remote-access',
        'remoteAccessManager.ts',
    );
    assert.match(binaryManager, /CLOUDFLARED_VERSION = '2026\.5\.2'/);
    assert.match(binaryManager, /20b9638f685333d623798e733effbad2487093f15ba592f6c7752360ff3b7ab7/);
    assert.match(binaryManager, /createHash\('sha256'\)/);
    assert.match(remoteManager, /shell: false/);
    assert.match(remoteManager, /windowsHide: true/);
    assert.match(readProjectFile('src', 'core', 'remote-access', 'quickTunnelAddress.ts'), /trycloudflare\\\.com/);
    assert.match(remoteManager, /revokeRemote\(\)/);
});

test('active servers exposes expandable information, participants, and conditional invitations', () => {
    const provider = readProjectFile(
        'src',
        'features',
        'active-servers',
        'views',
        'ActiveServersSectionProvider.ts',
    );
    const items = readProjectFile(
        'src',
        'features',
        'active-servers',
        'views',
        'activeServerItems.ts',
    );
    const actions = readProjectFile(
        'src',
        'features',
        'active-servers',
        'views',
        'handleServerActions.ts',
    );
    assert.match(items, /TreeItemCollapsibleState\.Collapsed/);
    assert.match(items, /Local network address/);
    assert.match(items, /Connected users/);
    assert.match(items, /server\.remoteAccess\?\.status === 'shared'/);
    assert.match(provider, /getConnectedParticipants\?\.\(\)/);
    assert.match(provider, /followRooms\(/);
    assert.match(actions, /clipboard\.writeText\(state\.invitationUrl\)/);
});

test('external browser pairing selects identity before requesting the code', () => {
    const pairingPage = readProjectFile('src', 'core', 'server', 'remote', 'pairingPage.ts');
    const authority = readProjectFile(
        'src',
        'core',
        'remote-access',
        'remoteSessionAuthority.ts',
    );
    assert.match(pairingPage, /\/api\/remote\/identity/);
    assert.match(pairingPage, /name="identity"/);
    assert.match(pairingPage, /identityToken/);
    assert.match(authority, /consumeBrowserIdentity/);
    assert.match(authority, /invalid-browser-identity/);
});

test('guest pairing pages stay self-contained for the response CSP', () => {
    const pairingPage = readProjectFile('src', 'core', 'server', 'remote', 'pairingPage.ts');
    // No img-src directive is sent, and an unpaired guest cannot fetch static
    // assets, so external references and data: images would break the page.
    assert.doesNotMatch(pairingPage, /<link\b/);
    assert.doesNotMatch(pairingPage, /<img\b/);
    assert.doesNotMatch(pairingPage, /src=["']https?:/);
    assert.doesNotMatch(pairingPage, /@import/);
    assert.doesNotMatch(pairingPage, /url\(\s*["']?(https?:|data:)/);
});

test('the host can remove a guest from the participant modal and the tree context menu', () => {
    const actions = readProjectFile(
        'src', 'features', 'active-servers', 'views', 'handleServerActions.ts',
    );
    const commands = readProjectFile(
        'src', 'features', 'active-servers', 'commands', 'activeServersCommands.ts',
    );
    const items = readProjectFile(
        'src', 'features', 'active-servers', 'views', 'activeServerItems.ts',
    );
    const manifest = JSON.parse(readProjectFile('package.json'));

    // The details modal offers the action, but never on the host's own row.
    assert.match(actions, /const REMOVE_PARTICIPANT_ACTION = 'Remove from Session'/);
    assert.match(actions, /isRemovable\(participant\) \? \[REMOVE_PARTICIPANT_ACTION\] : \[\]/);
    // Removing always goes through an explicit confirmation...
    assert.match(actions, /showWarningMessage\(\s*`Remove \$\{participant\.displayName\} from the session\?`/);
    assert.match(actions, /if \(confirmation !== 'Remove'\) \{\s*return;/);
    // ...and the guest is told what it costs them, per connection scope.
    assert.match(actions, /The link will not work for them again/);
    assert.match(actions, /outcome\.keptOut/);

    // Guest rows carry their own context value and the participant payload.
    assert.match(items, /isRemovable\(participant\) \? 'activeServerParticipantGuest' : 'activeServerParticipant'/);
    assert.match(items, /public readonly participant\?: ConnectedParticipantSummary/);

    // The command accepts both call shapes: modal arguments and a tree item,
    // and never fails silently when the target cannot be resolved.
    assert.match(commands, /id: 'codeXR\.activeServers\.removeParticipant'/);
    assert.match(commands, /extractParticipantFromTreeItem/);
    assert.match(commands, /Could not tell which participant to remove/);

    // The rendered item is rebuilt twice by the modular tree; the participant
    // must survive both conversions or the context menu has no target at all
    // (this is exactly what broke the right-click path once).
    const modularTree = readProjectFile('src', 'app', 'sidebar', 'ModularTreeDataProvider.ts');
    // Both conversions are characterized behaviourally by
    // test/views/modularTreeSnapshot.test.cjs; these keep the intent readable.
    assert.match(modularTree, /payloadKeys: \['activeServer', 'participant'\]/);
    assert.match(modularTree, /constructorExtras: \['activeServer', 'participant'\]/);

    // Contributed, and shown only on guest rows.
    const contributed = manifest.contributes.commands
        .find((command) => command.command === 'codeXR.activeServers.removeParticipant');
    assert.ok(contributed, 'removeParticipant must be a contributed command');
    assert.equal(contributed.title, 'Remove from Session');
    const menuEntry = manifest.contributes.menus['view/item/context']
        .find((entry) => entry.command === 'codeXR.activeServers.removeParticipant');
    assert.ok(menuEntry, 'removeParticipant must be in the tree context menu');
    assert.match(menuEntry.when, /viewItem == activeServerParticipantGuest/);
});

test('participant removal is server-authoritative and revokes remote sessions', () => {
    const room = readProjectFile('src', 'core', 'server', 'collaboration', 'collaborationRoomServer.ts');
    const peopleAdmin = readProjectFile('src', 'core', 'server', 'collaboration', 'peopleAdmin.ts');
    const authority = readProjectFile('src', 'core', 'remote-access', 'remoteSessionAuthority.ts');

    // Both kick paths share one wire format, so browsers cannot tell them apart.
    assert.match(room, /public removeParticipant\(roomId: string, peerId: string\): ParticipantRemovalResult/);
    assert.match(room, /private disconnectRemovedPeer\(/);
    assert.match(room, /type: 'participant-kick'/);
    assert.match(room, /closeSocket\(targetPeer\.socket, 4001, 'Removed by room host'\)/);

    // The room reports the session; the server owns revoking it.
    assertAbsent(readConcatenated(ROOM_SERVER_FILES), /revokeSession/, { canary: /private disconnectRemovedPeer\(/ });
    assert.match(peopleAdmin, /if \(remote && sessionId\) \{\s*authority\.revokeSession\(sessionId\)/);
    assert.match(authority, /public revokeSession\(sessionId: string\): boolean/);
});

test('disabling cross-network connections uninstalls the managed cloudflared download', () => {
    const binaryManager = readProjectFile('src', 'core', 'remote-access', 'cloudflaredBinaryManager.ts');
    const serverCommands = readProjectFile('src', 'features', 'servers', 'commands', 'serverCommands.ts');

    // The manager owns exactly the managed download, never a system binary
    // found on PATH: uninstall only removes CodeXR's own storage directory.
    assert.match(binaryManager, /public async uninstallManagedBinary\(\): Promise<void> \{/);
    assert.match(binaryManager, /fs\.promises\.rm\(this\.binaryDirectory, \{ recursive: true, force: true \}\)/);

    // Choosing "Disabled" in Server Configuration stops sharing AND removes
    // the binary, so nothing CodeXR downloaded lingers once the capability
    // is off.
    const disabledBranchIndex = serverCommands.indexOf('await RemoteAccessManager.getInstance()?.stopAll();');
    const uninstallIndex = serverCommands.indexOf('uninstallManagedBinary()');
    assert.ok(disabledBranchIndex > -1 && uninstallIndex > -1 && disabledBranchIndex < uninstallIndex,
        'uninstall must run in the disabled branch, after stopAll');
    assert.match(serverCommands, /new CloudflaredBinaryManager\(extensionContext\)\.uninstallManagedBinary\(\)/);
});

test('declining the cloudflared download turns cross-network off instead of leaving it silently broken', () => {
    const remoteManager = readProjectFile('src', 'core', 'remote-access', 'remoteAccessManager.ts');

    const resolveIndex = remoteManager.indexOf('const binaryPath = await this.binaryManager.resolveBinary(true)');
    const disableIndex = remoteManager.indexOf(
        'remoteAccess: { ...settings.getServerSettings().remoteAccess, enabled: false }',
    );
    const messageIndex = remoteManager.indexOf('was turned off: cloudflared was not installed');
    assert.ok(resolveIndex > -1 && disableIndex > -1 && messageIndex > -1
        && resolveIndex < disableIndex && disableIndex < messageIndex,
        'a declined download must persist enabled: false and inform the user, in that order');

    // Re-enabling always goes through startAllEligible, which resets the
    // in-process suppression flag and retries — offering the download again
    // (consent was never sealed on decline, so the modal reappears).
    assert.match(remoteManager, /public async startAllEligible\(\): Promise<void> \{\s*this\.autoStartSuppressed = false;/);
});
