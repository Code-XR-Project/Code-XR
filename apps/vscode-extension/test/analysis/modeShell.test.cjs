/**
 * What the three modes with their own dataset (Agent Flow, Code Forecast,
 * Alternative futures) do around their scene: mounting with retries, the mode
 * option, the controller view, the room messages, loading a dataset, showing
 * and leaving. Every call that leaves the runtime is recorded and compared
 * with test/analysis/modeShell.golden.json, so the modes keep their own
 * labels, messages and small differences.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAssembledRuntime, installCommonRuntime } = require('../helpers/runtimeAssembly.cjs');

const GOLDEN = path.join(__dirname, 'modeShell.golden.json');
const MODES = {
    'agent-flow': { output: 'agentFlowRuntime.js', global: 'CodeXRAgentFlowRuntime', capability: 'agentFlow', sample: '../manual/agent-flow/sample-dataset.json' },
    forecast: { output: 'forecastRuntime.js', global: 'CodeXRForecastRuntime', capability: 'forecast', sample: '../manual/forecast/sample-dataset.json' },
    futures: { output: 'futuresRuntime.js', global: 'CodeXRFuturesRuntime', capability: 'futures', sample: '../manual/futures/sample-dataset.json' },
};
/** Drawing is not the shell's: these are replaced by a line in the record. */
const SCENE_CALLS = ['renderPanel', 'ensureView', 'disposeCurrentView', 'showHint'];
const settle = async () => { for (let i = 0; i < 12; i += 1) { await Promise.resolve(); } };

function wire(mode, options = {}) {
    const spec = MODES[mode];
    const log = [];
    const note = (name, ...args) => log.push([name, ...args.map((value) => (value === undefined ? '(undefined)' : value))]);
    const world = { log, timers: [], entity: null, handlers: {}, lifecycle: null, panel: null, whenReady: [], analysisMode: 'single', answer: null, node: 0 };
    function createElement(tag) {
        const el = {
            tag, attributes: {}, children: [], parentNode: null, isConnected: true, object3D: { visible: true },
            setAttribute(name, value) { el.attributes[name] = value; },
            getAttribute: (name) => el.attributes[name],
            appendChild(child) { child.parentNode = el; el.children.push(child); return child; },
            removeChild(child) { note('removeChild', el.tag, child.attributes.id); child.parentNode = null; el.children = el.children.filter((other) => other !== child); return child; },
            addEventListener() {}, removeEventListener() {},
        };
        return el;
    }
    const scene = createElement('a-scene');
    const connection = {
        sendMessage(type, payload) { note('send', type, payload); return true; },
        onMessage(type, handler) { note('onMessage', type); world.handlers[type] = handler; return () => note('offMessage', type); },
        registerEntityRuntime({ entityKind, entityId, ...entity }) { note('registerEntityRuntime', entityKind, entityId, Object.keys(entity)); world.entity = entity; },
        getSessionInfoAsync: async () => { if (options.info === 'fails') { throw new Error('no info'); } return options.info || { capabilities: { [spec.capability]: true } }; },
        isOfflineExport: () => !!options.offline,
    };
    const services = {
        CodeXRCollaborationRuntime: { getClient: () => connection },
        CodeXRAnalysisModeRuntime: {
            getState: () => ({ mode: world.analysisMode }),
            register(id, lifecycle) { note('register', id, Object.keys(lifecycle).sort(), lifecycle.mappingContextId, lifecycle.activateTimeoutMs, lifecycle.resolveControllerView()); world.lifecycle = lifecycle; return () => note('unregister', id); },
            registerModeOption({ onSelect, ...option }) { note('registerModeOption', option); world.select = onSelect; return () => note('unregisterModeOption'); },
            changeAnalysis(id, context) { note('changeAnalysis', id, context); return Promise.resolve(true); },
        },
        CodeXRMappingUiRuntime: {
            isPanelReady: () => !options.panelLater || world.panelReady === true,
            whenPanelReady(callback) { note('whenPanelReady'); world.whenReady.push(callback); },
            registerPanelView({ content, onShow, ...view }) { note('registerPanelView', view, typeof onShow); world.panel = { content, onShow }; return () => note('unregisterPanelView'); },
        },
        CodeXRAnalysisSurfaceRuntime: {
            setNormalVisible(visible) { note('setNormalVisible', visible); },
            mountRoot(id, el) { note('mountRoot', id, { ...el.attributes }); if (!el.parentNode) { scene.appendChild(el); } },
        },
    };
    const sandbox = {
        Date, Math, JSON, AbortController,
        console: { log() {}, error() {}, warn: (message) => note('warn', message) },
        setTimeout(callback, ms) { world.timers.push({ callback, ms }); return world.timers.length; },
        clearTimeout() {},
        document: {
            readyState: options.readyState || 'complete', createElement,
            addEventListener(name, listener) { if (name === 'DOMContentLoaded') { world.contentLoaded = listener; } },
            removeEventListener() {},
            getElementById: () => null, querySelector: (selector) => (selector === 'a-scene' ? scene : null), querySelectorAll: () => [],
        },
        fetch(url, request) { note('fetch', url, Object.keys(request).sort(), request.cache); return world.answer(url); },
        addEventListener() {}, removeEventListener() {},
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    world.services = services;
    world.offer = (...names) => names.forEach((name) => { sandbox[name] = services[name]; });
    if (!options.bare) { world.offer(...Object.keys(services).filter((name) => name !== options.without)); }
    const source = readAssembledRuntime(mode, spec.output);
    const boot = source.lastIndexOf('  if (doc()) {');
    assert.ok(boot > 0);
    sandbox.__note = note;
    const overrides = SCENE_CALLS.map((name) => `${name} = function () { root.__note('${name}'${name === 'showHint' ? ', arguments[0], arguments[1]' : ''}); };`).join('\n');
    vm.runInNewContext(`${source.slice(0, boot)}\n${overrides}\nbuildPanelContent = function () { return entity('panel', {}); };\n`
        + `applyDataset = function (dataset) { state.dataset = dataset; root.__note('applyDataset'); };\nroot.__inside = { state: state, refs: refs };\n${source.slice(boot)}`, sandbox);
    world.runtime = sandbox[spec.global];
    world.state = sandbox.__inside.state;
    world.refs = sandbox.__inside.refs;
    world.scene = scene;
    world.take = () => log.splice(0);
    world.tick = () => world.timers.splice(0).filter(({ ms }) => ms === 100).map(({ callback }) => callback()).length;
    world.status = () => [world.state.status, world.state.statusError, world.state.availability, world.state.unavailableReason];
    return world;
}

const reply = (body, status = 200) => () => Promise.resolve({ ok: status < 400, status, json: async () => body });
const ready = { status: 'ready', revision: 3, datasetUrl: '/data/one.json', sourceId: 'session-1' };

/** Every scenario of one mode: name -> what was recorded. */
async function record(mode) {
    const sample = () => JSON.parse(fs.readFileSync(path.join(__dirname, MODES[mode].sample), 'utf8'));
    const out = {};

    const booted = wire(mode);
    await settle();
    out.boot = { calls: booted.take(), timers: booted.timers.length, status: booted.status() };
    booted.select();
    out.select = { calls: booted.take(), status: booted.status() };
    booted.panel.onShow();
    out.panelShown = booted.take();
    booted.runtime.autoInit();
    out.bootedTwice = booted.take();

    const waiting = wire(mode, { readyState: 'loading' });
    out.waitsForTheDocument = { before: waiting.take(), listens: typeof waiting.contentLoaded };

    const bare = wire(mode, { bare: true });
    let retries = 0;
    while (bare.tick()) { retries += 1; assert.ok(retries < 100); }
    await settle();
    out.nothingThere = { retries, calls: bare.take(), status: bare.status() };
    for (const name of ['CodeXRCollaborationRuntime', 'CodeXRAnalysisModeRuntime', 'CodeXRMappingUiRuntime']) {
        const partial = wire(mode, { without: name });
        await settle();
        partial.take();
        while (partial.tick()) { /* until it gives up */ }
        out[`without ${name}`] = partial.take();
    }
    const late = wire(mode, { bare: true });
    late.tick();
    late.offer('CodeXRAnalysisModeRuntime');
    late.tick();
    late.offer('CodeXRMappingUiRuntime', 'CodeXRCollaborationRuntime');
    late.tick();
    out.arrivingLate = { calls: late.take(), left: late.tick() };
    const panelLater = wire(mode, { panelLater: true });
    panelLater.tick();
    panelLater.panelReady = true;
    panelLater.whenReady.forEach((callback) => callback());
    out.panelLater = { calls: panelLater.take(), waiting: panelLater.whenReady.length };

    for (const [name, info] of [['off with a reason', { capabilities: { [MODES[mode].capability]: false, [`${MODES[mode].capability}Reason`]: 'because' } }], ['off', { capabilities: {} }], ['unknown', 'fails']]) {
        const off = wire(mode, { info });
        await settle();
        off.take();
        off.select();
        out[`capability ${name}`] = { calls: off.take(), status: off.status(), option: off.state.unregisterMode !== null };
    }
    const offline = wire(mode, { offline: true });
    await settle();
    offline.take();
    offline.select();
    out.selectOffline = offline.take();

    // One visit: open with no data, load it, leave to the classic analysis.
    const visit = wire(mode);
    await settle();
    visit.take();
    out.staleToken = [visit.lifecycle.activate({ token: { isCurrent: () => false } }), visit.take(), visit.state.active];
    const step = async (name, act) => {
        let result;
        try { result = await act(); } catch (error) { result = `threw ${error.message}`; }
        await settle();
        out[name] = { result: result === undefined ? null : result, calls: visit.take(), status: visit.status(), active: visit.state.active, dataset: !!visit.state.dataset, root: !!visit.refs.root, inScene: visit.scene.children.length };
    };
    const activation = () => ({ token: { isCurrent: () => true }, signal: new AbortController().signal });
    await step('activateEmpty', () => visit.lifecycle.activate(activation()));
    // Agent Flow follows the room only while the switcher shows it.
    visit.analysisMode = mode;
    visit.answer = reply({}, 503);
    await step('httpError', () => visit.entity.applySharedState(ready));
    visit.answer = reply({ nothing: true });
    await step('invalidData', () => visit.entity.applySharedState(ready));
    await step('invalidDataWhileActivating', () => visit.lifecycle.activate(activation()));
    await step('abortedWhileLoading', () => {
        const controller = new AbortController();
        visit.answer = () => { controller.abort(); return Promise.reject(new Error('aborted')); };
        return visit.lifecycle.activate({ token: { isCurrent: () => true }, signal: controller.signal });
    });
    visit.answer = () => Promise.reject('plain text');
    await step('rejectedWithText', () => visit.entity.applySharedState({ ...ready, datasetUrl: '/data/one.json?a=1' }));
    await step('overtaken', async () => {
        const gates = [];
        visit.answer = () => new Promise((resolve) => { gates.push(resolve); });
        const first = visit.entity.applySharedState(ready);
        // Another session: a newer revision of the same one waits for the download on its way in Agent Flow.
        const second = visit.entity.applySharedState({ ...ready, sourceId: 'another', revision: 4, datasetUrl: '/data/two.json' });
        await settle();
        gates[1]({ ok: true, status: 200, json: async () => sample() });
        const answers = [await second];
        gates[0]({ ok: true, status: 200, json: async () => sample() });
        return [...answers, await first];
    });
    await step('sameDataAgain', () => visit.entity.applySharedState({ ...ready, revision: mode === 'agent-flow' ? visit.state.dataset.revision : 4, datasetUrl: '/data/two.json' }));
    await step('entityRemoved', () => visit.entity.handleCollaborationMessage({ type: 'entity-removed' }));
    await step('otherMessage', () => visit.entity.handleCollaborationMessage({ type: 'something-else' }));
    await step('rootSweptAway', () => { visit.refs.root.isConnected = false; return visit.lifecycle.activate(activation()); });
    await step('leftWhileLoading', async () => {
        let open;
        visit.answer = () => new Promise((resolve) => { open = resolve; });
        const loading = visit.entity.applySharedState({ ...ready, revision: 9 });
        visit.analysisMode = 'dependency-graph';
        visit.lifecycle.deactivate({ reason: 'test' });
        open({ ok: true, status: 200, json: async () => sample() });
        return loading;
    });
    await step('sharedWhileAway', () => visit.entity.applySharedState(ready));
    visit.analysisMode = 'single';
    await step('leaveToClassic', () => visit.lifecycle.deactivate({ reason: 'test' }));
    await step('destroy', () => visit.runtime.destroy());
    await step('startAgain', () => visit.runtime.autoInit());

    // A page without the shared surface: the root goes straight to the scene.
    const plain = wire(mode, { without: 'CodeXRAnalysisSurfaceRuntime' });
    await settle();
    plain.take();
    await plain.lifecycle.activate(activation());
    out.noSurface = { calls: plain.take(), inScene: plain.scene.children.map((el) => el.attributes.id) };
    return out;
}

for (const mode of Object.keys(MODES)) {
    test(`${mode}: mounting, loading, showing and leaving go exactly as before`, async () => {
        const now = JSON.parse(JSON.stringify(await record(mode)));
        if (process.env.UPDATE_MODE_SHELL) {
            const all = fs.existsSync(GOLDEN) ? JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) : {};
            fs.writeFileSync(GOLDEN, `${JSON.stringify({ ...all, [mode]: now }, null, 1)}\n`);
        }
        const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))[mode];
        assert.deepEqual(Object.keys(now), Object.keys(golden));
        for (const name of Object.keys(golden)) { assert.deepEqual(now[name], golden[name], name); }
    });
}

test('a load that fails after a newer one was asked for says nothing: what is shown is the newer one', async () => {
    const asked = [];
    const sandbox = { console, fetch: () => new Promise((resolve, reject) => asked.push({ resolve, reject })) };
    sandbox.window = sandbox;
    const { loadModeDataset } = installCommonRuntime(sandbox);
    const state = { loadGeneration: 0 };
    const seen = [];
    const spec = { httpError: 'http', invalid: 'invalid', normalize: (raw) => raw, apply: ({ revision }) => seen.push(revision), fail: (message) => seen.push(message) };
    const load = (revision) => loadModeDataset(state, { datasetUrl: '/data.json', revision }, { rethrow: true }, spec);
    const [first, second] = [load(1), load(2)];
    asked[1].resolve({ ok: true, json: async () => ({ revision: 2 }) });
    assert.equal(await second, true);
    asked[0].reject(new Error('Failed to fetch'));
    assert.equal(await first, false);
    assert.deepEqual(seen, [2]);
    const third = load(3);
    asked[2].reject(new Error('Failed to fetch'));
    await assert.rejects(third);
    assert.deepEqual(seen, [2, 'Failed to fetch'], 'the newest one still says so');
});
