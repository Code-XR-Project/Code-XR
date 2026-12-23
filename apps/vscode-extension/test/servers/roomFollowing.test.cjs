/**
 * SRV-4: Active Servers follows who is in each scene's room: one subscription
 * per server, let go when the server leaves the list, made again when a server
 * comes back, and none left behind when the section goes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

/** A server runtime with a room whose people change when the test says so. */
function room() {
    const listeners = new Set();
    let subscriptions = 0;
    return {
        runtime: {
            stop: async () => {},
            forceStop: () => {},
            getConnectedParticipants: () => [],
            onConnectedParticipantsChanged(listener) {
                assert.equal(typeof this.getConnectedParticipants, 'function', 'called as a method of the server');
                subscriptions++;
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        someoneMoves: () => listeners.forEach((listener) => listener([])),
        following: () => listeners.size,
        subscriptions: () => subscriptions,
    };
}

function register(registry, port, serverInstance) {
    return registry.registerServer({ port, url: `http://localhost:${port}`, launchMode: 'browser', certMode: 'http', timestamp: port, serverInstance }).id;
}

test('Active Servers follows the room of every server, once, and lets go of it with the server', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
        const { ActiveServersSectionProvider } = requireOut('features/active-servers/views/ActiveServersSectionProvider.js');
        const registry = getActiveServerRegistry();
        const first = room();
        const firstId = register(registry, 4000, first.runtime);

        const section = new ActiveServersSectionProvider(fakeExtensionContext());
        let refreshes = 0;
        section.onDidChangeTreeData(() => { refreshes++; });
        assert.equal(first.following(), 1, 'a server that was already running');

        const second = room();
        const secondId = register(registry, 4001, second.runtime);
        register(registry, 4002, { stop: async () => {}, forceStop: () => {} });
        assert.deepEqual([first.following(), second.following(), first.subscriptions()], [1, 1, 1], 'a change of the list subscribes to nobody twice');

        refreshes = 0;
        second.someoneMoves();
        first.someoneMoves();
        assert.equal(refreshes, 2);

        registry.unregisterServer(firstId);
        assert.deepEqual([first.following(), second.following()], [0, 1]);
        register(registry, 4000, first.runtime);
        assert.deepEqual([first.following(), first.subscriptions()], [1, 2], 'back again');

        section.dispose();
        assert.deepEqual([first.following(), second.following()], [0, 0]);
        registry.unregisterServer(secondId);
        const late = room();
        register(registry, 4003, late.runtime);
        assert.equal(late.following(), 0, 'nothing is followed after the section goes');
    });
});

test('a server whose room cannot be followed does not stop the others from being followed', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
        const { followRooms } = requireOut('core/server/registry/roomFollower.js');
        const registry = getActiveServerRegistry();
        const broken = room();
        broken.runtime.onConnectedParticipantsChanged = () => { throw new Error('closed'); };
        register(registry, 4000, broken.runtime);
        const fine = room();
        register(registry, 4001, fine.runtime);

        let changes = 0;
        const following = followRooms(() => { changes++; });
        fine.someoneMoves();
        assert.equal(changes, 1);
        following.dispose();
        assert.equal(fine.following(), 0);
    });
});
