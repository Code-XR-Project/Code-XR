/**
 * SRV-5: however a shared server stops, its guests get the goodbye first, then
 * the tunnel ends, and only then the server closes. A server that is not
 * shared does not wait.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

/** What the manager uses of cloudflared: an address, and being killed. */
function fakeTunnel(log) {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => { log.push('tunnel ends'); } });
    setImmediate(() => child.stderr.emit('data', Buffer.from('INF |  https://some-words.trycloudflare.com  |\n')));
    return child;
}

/** Runs `body` with two servers, the first one shared and with a guest inside; returns what happened to each. */
async function withSharedServer(body) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-stop-share-'));
    const logs = { shared: [], other: [] };
    const fake = createFakeVscode();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const context = fakeExtensionContext({ root });
            const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
            const { UnifiedSessionRegistry } = requireOut('core/analysis/session/sessionRegistry.js');
            const { ServerControl } = requireOut('core/server/serverControl.js');
            const { RemoteAccessManager } = requireOut('core/remote-access/remoteAccessManager.js');
            ServerControl.initialize(context);
            UnifiedSessionRegistry.getInstance(context);
            const manager = RemoteAccessManager.initialize(context);
            manager.binaryManager.resolveBinary = async () => 'cloudflared';
            manager.spawnTunnel = () => fakeTunnel(logs.shared);
            manager.watchLink = async () => undefined;
            const authority = { onPairingRequest: () => () => {}, onPairingFailed: () => () => {}, onPendingRequestsChanged: () => () => {}, getPendingRequestCount: () => 0, revokeRemote: () => {} };
            const start = (port, log) => {
                let guests = 1;
                const serverInstance = {
                    createInvitation: () => 'token', getRemoteSessionAuthority: () => authority, setRemotePublicUrl: () => {},
                    endRemoteSessions: () => { const told = guests; guests = 0; if (told) { log.push('goodbye'); log.toldAt = Date.now(); } return told; },
                    stop: async () => { log.push('server stops'); log.stoppedAt = Date.now(); }, forceStop: () => {},
                };
                return getActiveServerRegistry().registerServer({ port, url: `http://localhost:${port}`, launchMode: 'browser', certMode: 'http', timestamp: port, serverInstance }).id;
            };
            const shared = start(3000, logs.shared);
            const other = start(3001, logs.other);
            assert.equal((await manager.startSharing(shared)).status, 'shared');
            await body({ ServerControl, shared, other });
            manager.dispose();
        });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
    return logs;
}

function assertEndedInOrder(log) {
    assert.deepEqual([...log], ['goodbye', 'tunnel ends', 'server stops']);
    assert.ok(log.stoppedAt - log.toldAt >= 250, 'the guests had a moment to be told');
}

test('a shared server that is stopped ends its share first', async () => {
    const logs = await withSharedServer(async ({ ServerControl, shared, other }) => {
        assert.equal(await ServerControl.stopServer(shared, { silent: true }), true);
        assert.equal(await ServerControl.stopServer(other, { silent: true }), true);
    });
    assertEndedInOrder(logs.shared);
    assert.deepEqual([...logs.other], ['server stops']);
});

test('stopping every server ends the shares first, without keeping the others waiting', async () => {
    const logs = await withSharedServer(async ({ ServerControl }) => {
        assert.deepEqual(await ServerControl.stopAllServers(), { requested: 2, stopped: 2 });
    });
    assertEndedInOrder(logs.shared);
    assert.deepEqual([...logs.other], ['server stops']);
    assert.ok(logs.other.stoppedAt < logs.shared.stoppedAt);
});
