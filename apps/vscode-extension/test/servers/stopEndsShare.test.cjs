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

/** A manager with one server, whose download answer and tunnels the test decides. */
async function withSlowSharing(body) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-slow-share-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
            const { RemoteAccessManager } = requireOut('core/remote-access/remoteAccessManager.js');
            const manager = RemoteAccessManager.initialize(fakeExtensionContext({ root }));
            const tunnels = [];
            const urls = [];
            const spawned = () => {
                const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), open: true });
                child.kill = () => { child.open = false; setImmediate(() => child.emit('exit', null, 'SIGTERM')); };
                child.publish = () => child.stderr.emit('data', Buffer.from(`https://tunnel-${tunnels.indexOf(child)}.trycloudflare.com\n`));
                tunnels.push(child);
                return child;
            };
            manager.spawnTunnel = spawned;
            manager.watchLink = async () => undefined;
            const authority = { onPairingRequest: () => () => {}, onPairingFailed: () => () => {}, onPendingRequestsChanged: () => () => {}, getPendingRequestCount: () => 0, revokeRemote: () => {} };
            const registry = getActiveServerRegistry();
            const { id } = registry.registerServer({
                port: 3000, url: 'http://localhost:3000', launchMode: 'browser', certMode: 'http', timestamp: 1,
                serverInstance: { createInvitation: () => 'token', getRemoteSessionAuthority: () => authority, setRemotePublicUrl: (url) => urls.push(url), stop: async () => {}, forceStop: () => {} },
            });
            await settle();
            await body({ manager, id, tunnels, urls, status: () => registry.getServer(id)?.remoteAccess?.status });
            manager.dispose();
        });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 30); });

test('#1274 sharing twice while cloudflared downloads opens one tunnel, and both get its link', async () => {
    await withSlowSharing(async ({ manager, id, tunnels }) => {
        let downloaded;
        manager.binaryManager.resolveBinary = () => new Promise((resolve) => { downloaded = () => resolve('cloudflared'); });
        const first = manager.startSharing(id);
        const second = manager.startSharing(id, { onDemand: true });
        await settle();
        downloaded();
        await settle();
        assert.equal(tunnels.length, 1);
        tunnels[0].publish();
        const [one, other] = await Promise.all([first, second]);
        assert.equal(one.status, 'shared');
        assert.equal(other.invitationUrl, one.invitationUrl);
    });
});

test('#1274 a share that is stopped while cloudflared downloads opens no tunnel', async () => {
    await withSlowSharing(async ({ manager, id, tunnels, status }) => {
        let downloaded;
        manager.binaryManager.resolveBinary = () => new Promise((resolve) => { downloaded = () => resolve('cloudflared'); });
        const share = manager.startSharing(id);
        await settle();
        await manager.stopSharing(id, false);
        downloaded();
        assert.equal((await share).status, 'stopped');
        assert.equal(tunnels.length, 0);
        assert.equal(status(), 'stopped');
    });
});

test('#1274 stopping a share that has no link yet is no error, and does not end the next one', async () => {
    await withSlowSharing(async ({ manager, id, tunnels, urls, status }) => {
        manager.binaryManager.resolveBinary = async () => 'cloudflared';
        const share = manager.startSharing(id);
        await settle();
        await manager.stopSharing(id, false);
        const next = manager.startSharing(id);
        await share;
        await settle();
        assert.deepEqual(tunnels.map(({ open }) => open), [false, true]);
        tunnels[1].publish();
        assert.equal((await next).status, 'shared');
        assert.equal(status(), 'shared');
        assert.equal(urls.at(-1), 'https://tunnel-1.trycloudflare.com');
    });
});
