'use strict';

/**
 * The variables of the Agent Flow city (docs/agent-flow/city-variables.md,
 * #1573): what the area, the height and the colour of the buildings are, for
 * everybody in the room, without losing the plan of the server.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const source = readAssembledRuntime('agent-flow', 'agentFlowRuntime.js');

const plain = (value) => JSON.parse(JSON.stringify(value));
const CITY = { width: 4.7, depth: 2.35, maxHeight: 0.55, minHeight: 0.04 };

function room() {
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
            return { share() {}, tick() {}, retry() {}, shareItem(key, value) { shared.push([options.facet, key, plain(value)]); } };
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
    return { runtime: sandbox.CodeXRAgentFlowRuntime, api: sandbox.CodeXRAgentFlowRuntime.__testing, shared, interactions };
}

const floor = (name, bornStep = -1) => ({ name, lineStart: 1, lineEnd: 2, bornStep });
const file = (index, dir, name, more) => ({
    index, path: `${dir}/${name}`, name, dir, language: 'TypeScript', x: index - 2, z: 0, w: 0.4, d: 0.4, h: 0.3, baseY: 0.05,
    touches: {}, created: false, existed: true, delta: null, dependents: -1, ...more,
});
/** Four analysed files and one beside them; the step adds a function to a.ts. */
const session = (more = {}) => ({
    schemaVersion: 1, revision: 1, plateHeight: 0.05,
    session: { id: 's', agent: 'Claude Code', live: false },
    files: [
        file(0, 'src', 'a.ts', { loc: 400, complexity: 10, functions: 3, baseFunctions: 2, floors: [floor('one'), floor('two'), floor('three', 0)], delta: { codeLines: 4, complexity: 6 } }),
        file(1, 'src', 'b.ts', { loc: 100, complexity: 40, functions: 1 }),
        file(2, 'test', 'c.ts', { loc: 100, complexity: 0, functions: 12, language: 'JavaScript' }),
        file(3, 'test', 'd.ts', { loc: 10, complexity: 1, functions: 0 }),
        { ...file(4, 'docs', 'e.md', { loc: 0, language: undefined }), outside: true },
    ].map((entry) => ({ outside: false, ...entry })),
    districts: [{ path: 'src', depth: 1, x: -1, z: 0, w: 2, d: 2, y: 0 }, { path: 'test', depth: 1, x: 1, z: 0, w: 2, d: 2, y: 0 }],
    turns: [{ index: 0, startedAt: 0, endedAt: 9 }],
    steps: [{ seq: 0, turn: 0, at: 1, kind: 'write', status: 'done', files: [0], title: 'Edit', tool: 'Edit' }],
    ...more,
});

test('with the default variables the city is the one of the server', () => {
    const { api } = room();
    const before = api.normalizeDataset(session());
    const mapped = api.withCityVariables(before, {});
    assert.equal(mapped.files, before.files);
    assert.equal(mapped.districts, before.districts);
    assert.equal(mapped.cityColors, null);
    assert.deepEqual(plain(mapped.city), { area: 'lines', height: 'lines', color: 'activity' });
});

test('another area lays the analysed files out again inside the table; what is beside the city stays', () => {
    const { api } = room();
    const before = api.normalizeDataset(session());
    const mapped = api.withCityVariables(before, { area: 'functions' });
    const size = (index) => mapped.files[index].w * mapped.files[index].d;
    assert.ok(size(2) > size(0) && size(0) > size(1), 'twelve functions, then two, then one');
    mapped.files.slice(0, 4).forEach((entry) => {
        assert.ok(Math.abs(entry.x) + entry.w / 2 <= CITY.width / 2 + 1e-6 && Math.abs(entry.z) + entry.d / 2 <= CITY.depth / 2 + 1e-6, entry.path);
    });
    assert.deepEqual(plain(mapped.files[4]), plain(before.files[4]));
    assert.equal(before.files[0].x, -2, 'the dataset of the server is not touched');
    const back = api.withCityVariables(mapped, {});
    assert.equal(back.files, before.files, 'a second choice starts from the plan of the server');
});

test('the ground does not follow the edits of the session', () => {
    const { api } = room();
    const areas = (complexity, delta) => {
        const raw = session();
        raw.files[0].complexity = complexity;
        raw.files[0].delta = { codeLines: 0, complexity: delta };
        return plain(api.withCityVariables(api.normalizeDataset(raw), { area: 'complexity' }).files.map((entry) => [entry.x, entry.z, entry.w]));
    };
    assert.deepEqual(areas(10, 6), areas(30, 26));
    assert.notDeepEqual(areas(10, 6), areas(30, 0));
});

test('the height of the functions follows the playhead, on the scale of the tallest building', () => {
    const { api } = room();
    const mapped = api.withCityVariables(api.normalizeDataset(session()), { height: 'functions' });
    const heights = (step) => plain(api.stateAt(mapped, step).files.map((entry) => entry.height));
    const expected = (value) => CITY.minHeight + (CITY.maxHeight - CITY.minHeight) * Math.sqrt(value / 12);
    assert.ok(Math.abs(heights(-1)[0] - expected(2)) < 1e-9, 'two functions before the session');
    assert.ok(Math.abs(heights(0)[0] - expected(3)) < 1e-9, 'three once the agent wrote the third');
    assert.ok(Math.abs(heights(0)[2] - CITY.maxHeight) < 1e-9);
    assert.equal(heights(0)[3], CITY.minHeight);
});

test('the colours: low is green, high is red, unknown is grey, and languages are apart', () => {
    const { api } = room();
    const mapped = api.withCityVariables(api.normalizeDataset(session()), { color: 'complexity' });
    const color = (dataset, index) => api.cityVariableColor(dataset, index, null, Infinity);
    const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    const [lowRed, lowGreen] = channels(color(mapped, 2));
    const [highRed, highGreen] = channels(color(mapped, 1));
    assert.ok(lowGreen > lowRed && highRed > highGreen);
    assert.notEqual(color(mapped, 4), color(mapped, 2), 'a file nobody measured is not one with zero');
    assert.equal(api.cityColorScale(mapped).stops.length, 10);
    const languages = api.withCityVariables(mapped, { color: 'language' });
    assert.deepEqual(plain(api.cityColorScale(languages).categories.map((entry) => entry.name)), ['TypeScript', 'JavaScript']);
    assert.notEqual(color(languages, 0), color(languages, 2));
    assert.equal(api.cityVariableColor(api.normalizeDataset(session()), 0, null, 0), null);
});

test('the floors take the colour of the variable, except the one the agent works on', () => {
    const { api } = room();
    const raw = session();
    raw.steps[0].floors = [{ file: 0, floors: [2] }];
    const dataset = api.normalizeDataset(raw);
    const state = api.stateAt(dataset, 0);
    const views = api.floorViewsAt(dataset.files[0], state.files[0], state.current, '#fb923c', false, false, '#123456');
    assert.equal(views[0].color, '#123456');
    assert.equal(views[2].lit, true);
    assert.notEqual(views[2].color, '#123456');
});

test('a variable the session does not have leaves the default, says why, and comes back with the data', () => {
    const { api } = room();
    const without = api.normalizeDataset(session());
    assert.match(api.cityVariableUnavailable(without, 'dependents'), /dependency graph/);
    const choice = { height: 'dependents', color: 'complexity' };
    assert.deepEqual(plain(api.citySelection(without, choice)), { area: 'lines', height: 'lines', color: 'complexity' });
    const raw = session();
    raw.files.forEach((entry, index) => { entry.dependents = index; });
    assert.equal(api.citySelection(api.normalizeDataset(raw), choice).height, 'dependents');
});

test('a replay file carries the session as it came, once, whatever the city shows', () => {
    const { api } = room();
    const before = api.normalizeDataset(session());
    api.state.dataset = api.withCityVariables(before, { area: 'same', color: 'complexity' });
    assert.equal(api.share.exportableDataset(), before);
});

test('a choice is of the whole room, wrong ones are ignored, and asking for a colour puts the heat away', () => {
    const { api, runtime, shared, interactions } = room();
    runtime.setToggle('heat', true);
    shared.length = 0;
    assert.equal(runtime.setCityVariable('color', 'complexity'), true);
    assert.equal(runtime.getState().toggles.heat, false);
    assert.deepEqual(shared.at(-1), ['agent-flow:view', 'city', { area: 'lines', height: 'lines', color: 'complexity' }]);
    const told = shared.length;
    assert.equal(runtime.setCityVariable('color', 'complexity'), false, 'nothing new to tell');
    assert.equal(runtime.setCityVariable('color', 'weather'), false);
    assert.equal(runtime.setCityVariable('roof', 'lines'), false);
    assert.equal(shared.length, told);
    interactions['agent-flow:view'].apply({ items: { city: { area: 'same', height: 'nonsense' } } });
    assert.deepEqual(plain(api.state.city), { area: 'same', height: 'lines', color: 'complexity' });
    assert.equal(shared.length, told, 'what comes from the room is not told again');
});
