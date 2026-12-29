'use strict';

/**
 * The views of the Agent Flow table (docs/agent-flow/scene-views.md, #1549):
 * one at a time, the city when the chosen one cannot be shown, and the same
 * one for everybody in the room.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const source = readAssembledRuntime('agent-flow', 'agentFlowRuntime.js');

const plain = (value) => JSON.parse(JSON.stringify(value));

/** The runtime in a room that records what is shared, with one more view that writes down its calls. */
function table(more = {}) {
    const interactions = {};
    const shared = [];
    const connection = {
        sendMessage: () => true,
        onMessage: () => () => {},
        registerEntityRuntime() {},
        getSessionInfoAsync: async () => ({ capabilities: { agentFlow: true } }),
        isOfflineExport: () => false,
        createSharedPlayback: () => ({ share() {}, tick() {}, retry() {} }),
        createSharedInteraction(options) {
            interactions[options.facet] = options;
            return { share() {}, tick() {}, retry() {}, shareItem(key, value) { shared.push([options.facet, key, value]); } };
        },
    };
    const sandbox = {
        console, Date, Math, JSON, setTimeout: () => 1, clearTimeout() {},
        document: { readyState: 'complete', addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        fetch: async () => ({ ok: false }),
        CodeXRCollaborationRuntime: { getClient: () => connection },
        CodeXRAnalysisModeRuntime: { getState: () => ({ mode: 'single' }), register: () => () => {}, registerModeOption: () => () => {}, changeAnalysis: async () => {} },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(source, sandbox, { filename: 'agentFlowRuntime.js' });
    const runtime = sandbox.CodeXRAgentFlowRuntime;
    const calls = [];
    const note = (name) => (...args) => { calls.push([name, ...args.slice(1).map((arg) => (typeof arg === 'object' ? 'state' : arg))]); };
    const definition = {
        id: 'map', label: 'Map', toggles: ['trail'],
        enter: note('enter'), leave: note('leave'), render: note('render'), refresh: note('refresh'),
        ...more,
    };
    assert.equal(runtime.__testing.registerSceneView(definition), true);
    return { runtime, api: runtime.__testing, calls, shared, interactions };
}

test('the city is there from the start, and a view registers once', () => {
    const { api, runtime } = table();
    assert.equal(api.sceneViews[0].id, 'city');
    assert.equal(runtime.getState().sceneView, 'city');
    assert.equal(api.registerSceneView({ id: 'map', label: 'Again' }), false);
    assert.equal(api.registerSceneView({ id: 'nameless' }), false);
});

test('changing the view leaves one, enters the other and draws the playhead there', () => {
    const { api, calls } = table();
    const v = { cityState: { stepIndex: 3 } };
    api.state.sceneView = 'map';
    api.syncSceneView(v, true);
    assert.deepEqual(plain(calls), [['enter', true], ['render', 'state', false, 'state']]);
    api.syncSceneView(v, true);
    assert.equal(calls.length, 2, 'nothing twice');
    api.renderSceneView(v, v.cityState, true);
    api.refreshSceneView(v);
    api.state.sceneView = 'city';
    api.syncSceneView(v, false);
    assert.deepEqual(plain(calls.slice(2)), [['render', 'state', true, 'state'], ['refresh'], ['leave', false]]);
    assert.equal(v.sceneView, 'city');
});

test('a view that is chosen before the first step is drawn does not ask for a state that is not there', () => {
    const { api, calls } = table();
    api.state.sceneView = 'map';
    api.syncSceneView({}, false);
    assert.deepEqual(plain(calls), [['enter', false]]);
});

test('a view this session cannot show leaves the city on the table until it can', () => {
    let reason = 'No turns yet';
    const { api, calls } = table({ available: () => reason });
    const v = { cityState: {} };
    api.state.sceneView = 'map';
    api.syncSceneView(v, false);
    assert.equal(v.sceneView, 'city');
    assert.equal(calls.length, 0);
    reason = '';
    api.refreshSceneView(v);
    assert.equal(v.sceneView, 'map');
    assert.deepEqual(plain(calls.map(([name]) => name)), ['enter', 'render'], 'entered, not refreshed as well');
    reason = 'No turns any more';
    api.refreshSceneView(v);
    assert.equal(v.sceneView, 'city');
});

test('the switches that change nothing in a view are told apart', () => {
    const { api } = table();
    assert.equal(api.toggleApplies({ sceneView: 'city' }, 'heat'), true);
    assert.equal(api.toggleApplies({ sceneView: 'map' }, 'heat'), false);
    assert.equal(api.toggleApplies({ sceneView: 'map' }, 'trail'), true);
});

test('the view a person chooses is the view of the room, and an unknown one changes nothing', () => {
    const { runtime, shared, interactions } = table();
    runtime.setSceneView('map');
    assert.deepEqual(shared, [['agent-flow:view', 'sceneView', 'map']]);
    assert.equal(interactions['agent-flow:view'].items().sceneView, 'map');
    interactions['agent-flow:view'].apply({ items: { sceneView: 'city', heat: true } });
    assert.equal(runtime.getState().sceneView, 'city');
    assert.equal(runtime.getState().toggles.heat, true);
    assert.equal(shared.length, 1, 'what came from the room is not sent back');
    interactions['agent-flow:view'].apply({ items: { sceneView: 'from-a-newer-version' } });
    assert.equal(runtime.getState().sceneView, 'city');
});
