'use strict';

/**
 * What the Agent Flow table shows while sessions open, close, are refused or
 * keep growing: the runtime against a stand-in room, with downloads that
 * finish when the test says so. No scene is drawn.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const runtimeSource = readAssembledRuntime('agent-flow', 'agentFlowRuntime.js');
const sample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'sample-dataset.json'));

const settle = () => new Promise((resolve) => setImmediate(resolve));

function table() {
    const handlers = {};
    const downloads = [];
    const page = { readyState: 'complete', hidden: false, addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
    const connection = {
        sendMessage: () => true,
        onMessage(type, handler) { handlers[type] = handler; return () => {}; },
        registerEntityRuntime() {},
        getSessionInfoAsync: async () => ({ capabilities: { agentFlow: true } }),
        isOfflineExport: () => false,
    };
    const sandbox = {
        console, Date, Math, JSON, setTimeout: () => 1, clearTimeout() {}, document: page,
        fetch: (url) => new Promise((resolve) => downloads.push({
            url,
            finish(id, revision) { resolve({ ok: true, json: async () => ({ ...JSON.parse(JSON.stringify(sample)), revision, session: { ...sample.session, id } }) }); return settle().then(settle); },
        })),
        CodeXRCollaborationRuntime: { getClient: () => connection },
        CodeXRAnalysisModeRuntime: { getState: () => ({ mode: 'agent-flow' }), register: () => () => {}, registerModeOption: () => () => {}, changeAnalysis: async () => {} },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'agentFlowRuntime.js' });
    const runtime = sandbox.CodeXRAgentFlowRuntime;
    const { state } = runtime.__testing;
    state.active = true;
    const entity = (sourceId, revision) => runtime.applySharedState({ status: 'ready', sourceId, revision, datasetUrl: `/${sourceId}.json`, live: true });
    return { runtime, state, handlers, downloads, entity, page, close: () => runtime.applySharedState({ status: 'idle' }) };
}

test('a live session that grows faster than it downloads is drawn, then its newest revision is asked for', async () => {
    const { state, downloads, entity } = table();
    entity('a', 1);
    for (const revision of [2, 3, 4]) { entity('a', revision); }
    assert.equal(downloads.length, 1, 'one download at a time');
    await downloads[0].finish('a', 1);
    assert.equal(state.dataset?.revision, 1, 'what arrived is shown');
    assert.deepEqual(downloads.map((download) => download.url), ['/a.json?revision=1', '/a.json?revision=4'], 'the ones in between are skipped');
    await downloads[1].finish('a', 4);
    assert.equal(state.dataset.revision, 4);
    assert.equal(downloads.length, 2);
});

test('another session does not wait for the download of the one before', async () => {
    const { state, downloads, entity } = table();
    entity('a', 1);
    entity('a', 2);
    entity('b', 1);
    assert.equal(downloads.length, 2);
    await downloads[1].finish('b', 1);
    await downloads[0].finish('a', 1);
    assert.equal(state.dataset.session.id, 'b');
    assert.equal(downloads.length, 2, 'nothing more is asked for');
});

test('a guest, for whom every session has one id, does not wait for the session before either', async () => {
    const { runtime, state, downloads, entity } = table();
    entity('guest-view', 1);
    runtime.applySharedState({ status: 'loading', sourceId: 'guest-view' });
    entity('guest-view', 2);
    assert.equal(downloads.length, 2);
    await downloads[0].finish('a', 1);
    assert.equal(state.dataset, null, 'the session before is not drawn');
    await downloads[1].finish('b', 2);
    assert.equal(state.dataset.session.id, 'b');
});

test('a session closed while it downloads stays closed, and the panel says so', async () => {
    const { runtime, state, downloads, entity, close } = table();
    entity('a', 1);
    assert.equal(state.activeSourceId, 'a');
    runtime.closeSession();
    assert.match(state.status, /Closing/);
    await close();
    assert.equal(state.activeSourceId, null, 'no row is marked');
    assert.equal(state.status, '');
    await downloads[0].finish('a', 1);
    assert.equal(state.dataset, null);
});

test('a session that is refused leaves the one on the table marked', () => {
    const { runtime, state, handlers, entity } = table();
    entity('a', 1);
    runtime.openSource('b');
    assert.equal(state.activeSourceId, 'b');
    handlers['agent-flow-error']({ payload: { message: 'gone' } });
    assert.equal(state.activeSourceId, 'a');
    assert.equal(state.status, 'gone');
});

test('a hidden tab does not lead the room\'s replay', () => {
    const { runtime, page } = table();
    assert.equal(runtime.__testing.mayLeadPlayback(), true);
    page.hidden = true;
    assert.equal(runtime.__testing.mayLeadPlayback(), false);
});

test('a planet\'s card is away while its planet is not in the sky', () => {
    const { planetAway } = table().runtime.__testing;
    const v = { mcpSky: { byServer: { 3: { shown: false } }, idle: { shown: true } } };
    assert.equal(planetAway(v, 'planet:3'), true);
    v.mcpSky.byServer[3].shown = true;
    assert.equal(planetAway(v, 'planet:3'), false);
    assert.equal(planetAway(v, 'planet:idle'), false);
    assert.equal(planetAway(v, 'hangar'), false);
    assert.equal(planetAway(v, null), false);
});

test('the replay does not start while another analysis is shown (#1409)', async () => {
    const { runtime, state } = table();
    const calls = [];
    state.playback = new Proxy({}, { get: (_, name) => () => { calls.push(name); return true; } });
    state.active = false;
    runtime.play();
    runtime.togglePlay();
    assert.deepEqual(calls, []);
});
