/**
 * #399 (CI7): switching a scene's analysis from the host, through the room
 * message its own Analyses menu sends.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    sceneModeOptions, sceneModeMessage, hostMessageContext, replyError, switchSceneMode, sceneModesOf, activateSceneMode, HOST_PEER_ID,
} = require('../../out/core/server/analysis/sceneModeControl.js');
const { getActiveServerRegistry } = require('../../out/core/server/registry/activeServerRegistry.js');

const ON = { enabled: true, reason: null };
const availability = (overrides = {}) => ({
    historicalComparison: ON, projectEvolution: ON, dependencyGraph: ON, agentFlow: ON, drillDown: ON, forecast: ON, futures: ON, ...overrides,
});

test('#399 an XR scene offers its menu\'s analyses, never the drill-down', () => {
    const ids = sceneModeOptions('XR', availability()).map((option) => option.id);
    assert.deepEqual(ids, ['single', 'dependency-graph', 'historical-compare', 'project-evolution', 'agent-flow', 'forecast', 'futures']);
    assert.ok(sceneModeOptions('XR', availability()).every((option) => option.enabled && option.reason === null));
});

test('#399 a LivePanel scene offers only the analyses the LivePanel serves', () => {
    assert.deepEqual(sceneModeOptions('LivePanel', availability()).map((option) => option.id), ['single', 'dependency-graph', 'historical-compare']);
    assert.deepEqual(sceneModeOptions(undefined, availability()), [], 'a server with no analysis offers none');
});

test('#399 an analysis the server cannot open carries its reason', () => {
    const options = sceneModeOptions('XR', availability({
        historicalComparison: { enabled: false, reason: 'No Git history.' },
        agentFlow: { enabled: false },
        forecast: { enabled: false, reason: 'Code forecast needs a folder or project analysis.' },
    }));
    const byId = Object.fromEntries(options.map((option) => [option.id, option]));
    assert.deepEqual(byId['historical-compare'], { id: 'historical-compare', label: 'Historical comparison', enabled: false, reason: 'No Git history.' });
    assert.equal(byId['agent-flow'].enabled, false);
    assert.equal(byId['agent-flow'].reason, 'Not available for this analysis.');
    assert.deepEqual(byId.forecast, { id: 'forecast', label: 'Code forecast', enabled: false, reason: 'Code forecast needs a folder or project analysis.' }, '#631 the IDE side bar reads the forecast\'s own availability');
    assert.equal(byId.single.enabled, true, 'the classic analysis needs no server feature');
});

test('#399 the message is the one the menu sends: a graph with no dataset is started, the rest activated', () => {
    assert.deepEqual(sceneModeMessage('dependency-graph', false), { peerId: HOST_PEER_ID, entityKind: '', entityId: '', type: 'dependency-graph-start', payload: {} });
    assert.deepEqual(sceneModeMessage('dependency-graph', true), { peerId: HOST_PEER_ID, entityKind: '', entityId: '', type: 'analysis-mode-activate', payload: { mode: 'dependency-graph' } });
    assert.equal(sceneModeMessage('single', false).type, 'analysis-mode-activate');
});

test('#399 the host context acts as the host, writes as the server and collects replies', () => {
    const calls = [];
    const replies = [];
    const context = hostMessageContext({
        upsertServerEntity: (roomId, entity) => calls.push(['upsert', roomId, entity]),
        broadcastServerMessage: (roomId, payload) => calls.push(['broadcast', roomId, payload]),
    }, 'room-1', replies);
    assert.equal(context.peerId, HOST_PEER_ID);
    assert.equal(context.role, 'host');
    assert.equal(context.local, true);
    context.send({ type: 'reply' });
    context.broadcast({ type: 'all' });
    context.upsertSharedEntity({ entityKind: 'analysis-view', entityId: 'main' });
    assert.deepEqual(replies, [{ type: 'reply' }]);
    assert.deepEqual(calls, [['broadcast', 'room-1', { type: 'all' }], ['upsert', 'room-1', { entityKind: 'analysis-view', entityId: 'main' }]]);
});

test('#399 an error reply is read as a message', () => {
    assert.equal(replyError([{ type: 'analysis-mode-changed' }]), null);
    assert.equal(replyError([{ type: 'dependency-graph-error', payload: { message: 'No dependencies.' } }]), 'No dependencies.');
    assert.equal(replyError([{ type: 'error' }]), 'The scene refused the change.');
});

function port({ modes, ready = true, handled = true, reply = null }) {
    const sent = [];
    return {
        sent,
        modes: async () => ({ active: 'single', modes }),
        dependencyDatasetReady: () => ready,
        dispatch: async (message, replies) => {
            sent.push(message);
            if (reply) { replies.push(reply); }
            return handled;
        },
    };
}

test('#399 a switch is refused, unsent, when the scene does not offer the mode or cannot open it', async () => {
    const options = sceneModeOptions('XR', availability({ projectEvolution: { enabled: false, reason: 'No Git history.' } }));
    const missing = port({ modes: options });
    assert.deepEqual(await switchSceneMode(missing, 'drill-down'), { ok: false, message: 'This scene does not offer that analysis.' });
    assert.deepEqual(await switchSceneMode(missing, 'project-evolution'), { ok: false, message: 'No Git history.' });
    assert.deepEqual(missing.sent, []);
});

test('#399 a switch routes the menu\'s message and reports the router\'s answer', async () => {
    const options = sceneModeOptions('XR', availability());
    const fine = port({ modes: options, ready: false });
    assert.deepEqual(await switchSceneMode(fine, 'dependency-graph'), { ok: true });
    assert.equal(fine.sent[0].type, 'dependency-graph-start');
    const refused = port({ modes: options, reply: { type: 'dependency-graph-error', payload: { message: 'Nothing to graph.' } } });
    assert.deepEqual(await switchSceneMode(refused, 'dependency-graph'), { ok: false, message: 'Nothing to graph.' });
    const unhandled = port({ modes: options, handled: false });
    assert.deepEqual(await switchSceneMode(unhandled, 'single'), { ok: false, message: 'Classic analysis is not available here.' });
});

test('#399 only a running server with a scene is asked', async () => {
    const registry = getActiveServerRegistry();
    const original = registry.getServer;
    const asked = [];
    const servers = {
        scene: { status: 'running', serverInstance: {
            getAnalysisModes: async () => ({ active: 'single', modes: [] }),
            activateAnalysisMode: async (mode) => { asked.push(mode); return { ok: true }; },
        } },
        stopped: { status: 'stopped', serverInstance: { getAnalysisModes: async () => ({ active: null, modes: [] }) } },
        plain: { status: 'running', serverInstance: {} },
    };
    registry.getServer = (id) => servers[id];
    try {
        assert.deepEqual(await sceneModesOf('scene'), { active: 'single', modes: [] });
        assert.equal(await sceneModesOf('stopped'), null);
        assert.equal(await sceneModesOf('plain'), null);
        assert.equal(await sceneModesOf('missing'), null);
        assert.deepEqual(await activateSceneMode('scene', 'agent-flow'), { ok: true });
        assert.deepEqual(asked, ['agent-flow']);
        assert.equal((await activateSceneMode('plain', 'single')).ok, false);
    } finally {
        registry.getServer = original;
    }
});
