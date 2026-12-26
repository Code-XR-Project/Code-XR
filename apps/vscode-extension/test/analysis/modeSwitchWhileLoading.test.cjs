/**
 * What a mode was still loading when the person moved on (another mode, another
 * comparison, another frame) never lands on what they are looking at now.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const { readAssembledRuntime } = require(path.join(__dirname, '..', 'helpers', 'runtimeAssembly.cjs'));

const historicalSource = readAssembledRuntime('historical-comparison', 'historicalComparisonRuntime.js');

const turn = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 20; i += 1) { await turn(); } };

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function fakeElement(tag) {
    const attributes = {};
    const element = {
        tagName: tag, id: '', children: [], parentNode: null, isConnected: true, dataset: {},
        classList: { contains: () => false, add() {}, remove() {} },
        setAttribute(name, value) { attributes[name] = value; if (name === 'id') { element.id = value; } },
        getAttribute: (name) => attributes[name] ?? null,
        hasAttribute: (name) => name in attributes,
        getAttributeNames: () => Object.keys(attributes),
        removeAttribute(name) { delete attributes[name]; },
        appendChild(child) { child.parentNode = element; element.children.push(child); return child; },
        removeChild(child) { element.children = element.children.filter((one) => one !== child); child.parentNode = null; child.isConnected = false; },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
    };
    return element;
}

/** The comparison runtime over a fake scene: which mode is on, and what it told the controller. */
function comparisonScene(extra = {}) {
    const mode = { mode: 'historical-compare', transitioning: false };
    const told = [];
    const scene = fakeElement('a-scene');
    const chart = fakeElement('a-entity');
    chart.setAttribute('id', 'chart');
    chart.setAttribute('babia-boats', { from: 'tree', area: 'totalLines' });
    const config = { textContent: JSON.stringify({ chartEntityId: 'chart', targetType: 'directory' }) };
    const stable = deferred();
    const sandbox = {
        document: {
            readyState: 'loading', addEventListener() {},
            createElement: fakeElement,
            querySelector: (selector) => (selector === 'a-scene' ? scene : null),
            getElementById: (id) => ({ chart, 'codexr-tooling-config-xr-mapping-ui': config })[id] || null,
        },
        console, setTimeout, clearTimeout,
        CodeXRCommonRuntime: { nextSceneFrame: turn, collectConfiguredIds: () => ['chart'], getNormalChartRoots: () => [chart], uniqueElements: (list) => list },
        CodeXRAnalysisModeRuntime: { getState: () => mode },
        CodeXRAnalysisSurfaceRuntime: { setNormalVisible(visible) { told.push(`normal ${visible}`); }, mountRoot() {}, preserveModeRoots() {} },
        CodeXRAnalysisControllerRuntime: { showView(view) { told.push(`view ${view}`); } },
        CodeXRMappingUiRuntime: {
            setChartEntityIds(ids) { told.push(`charts ${ids}`); },
            switchMappingContext(id) { told.push(`mapping ${id}`); },
            getState: () => ({}),
        },
        CodeXRGitRefPickerRuntime: { createSourceNameplate: () => fakeElement('a-entity'), describeSource: () => ({}) },
        CodeXRAnalysisTableRuntime: { renormalizeCharts() {}, waitForChartsStable: () => { told.push('drawn'); return stable.promise; } },
        fetch: async (url) => ({ ok: true, json: async () => [{ filePath: `/p/${url}.py`, relativePath: 'a.py', totalLines: 1 }] }),
        ...extra,
    };
    sandbox.window = sandbox;
    vm.runInNewContext(historicalSource, sandbox, { filename: 'historicalComparisonRuntime.js' });
    const runtime = sandbox.CodeXRHistoricalComparisonRuntime;
    const side = (name) => ({ url: `${name}.json`, itemCount: 1, source: { id: name, kind: 'gitRef', label: name } });
    const compare = (revision, left = 'one', right = 'two') => runtime.applySharedState({ result: { revision, left: side(left), right: side(right) } });
    /** As the switcher does it. */
    const leaveFor = (next) => { mode.mode = next; runtime.disposeView(); told.length = 0; };
    return { runtime, mode, told, stable, compare, leaveFor, sandbox };
}

test('leaving the comparison while its charts settle leaves the next analysis its own panel', async () => {
    // A chart hidden because its mode was left is no failure to report either.
    for (const valid of [true, false]) {
        const { told, stable, compare, leaveFor, runtime } = comparisonScene();
        const drawing = compare(1);
        await settle();
        assert.ok(told.includes('drawn'), 'the charts are on the table');
        leaveFor('agent-flow');
        stable.resolve({ valid });
        await drawing;
        assert.deepEqual(told, [], 'nothing is routed over Agent Flow');
        assert.doesNotMatch(runtime.getState().status, /could not build/);
    }
});

test('leaving the comparison in its first frame does not take the table from the next analysis', async () => {
    let nextFrame = deferred();
    const { told, compare, leaveFor } = comparisonScene({
        CodeXRCommonRuntime: { nextSceneFrame: () => nextFrame.promise, collectConfiguredIds: () => ['chart'], getNormalChartRoots: () => [], uniqueElements: (list) => list },
    });
    const drawing = compare(1);
    await settle();
    leaveFor('single');
    nextFrame.resolve();
    nextFrame = { promise: turn() };
    await Promise.race([drawing, settle()]);
    assert.deepEqual(told, [], 'the classic chart is neither hidden nor taken from the controller');
});

test('an exported comparison is titled with the revisions it was asked for', async () => {
    const answers = {};
    const gitData = {
        references: { sources: ['one', 'two', 'three'].map((id) => ({ id, kind: 'gitRef', label: id, itemCount: 1, payloadUrl: `./${id}.json` })) },
        workingCopyPayloadUrl: './working-copy.json',
    };
    const shown = [];
    const { runtime, sandbox } = comparisonScene({
        CodeXRCollaborationRuntime: { getClient: () => ({ isOfflineExport: () => true, getOfflineExportManifest: () => ({ gitData }) }) },
        fetch: (url) => (answers[url] ||= deferred()).promise,
    });
    sandbox.CodeXRAnalysisModeRuntime.getState = () => ({ mode: 'single' });
    const answer = (id) => answers[`./${id}.json`].resolve({ ok: true, json: async () => [{ comparisonKey: id, totalLines: 1 }] });
    const pick = (left, right) => {
        Object.assign(runtime.__testing.state.selected, { left, right });
        runtime.__testing.startComparison();
    };
    const titles = () => { const { result } = runtime.getState(); return result && [result.left, result.right].map((side) => `${side.source.id} ${side.url}`); };

    pick('one', 'two');
    runtime.__testing.state.selected.left = 'three';
    answer('one'); answer('two');
    await settle();
    shown.push(...titles());
    assert.deepEqual(shown, ['one ./one.json', 'two ./two.json'], 'a revision picked while it loads is not the title of this one');

    // Asked twice, the first answer last: the last question stays.
    delete answers['./one.json']; delete answers['./two.json'];
    pick('one', 'two');
    const slow = { ...answers };
    delete answers['./two.json'];
    pick('three', 'two');
    answer('three'); answer('two');
    await settle();
    slow['./one.json'].resolve({ ok: true, json: async () => [{ comparisonKey: 'one' }] });
    slow['./two.json'].resolve({ ok: true, json: async () => [{ comparisonKey: 'two' }] });
    await settle();
    assert.deepEqual(titles(), ['three ./three.json', 'two ./two.json']);
});

test('an exported comparison that could not be loaded says nothing about the one asked for since', async () => {
    const answers = {};
    const comparisons = [{ revision: 1, url: './first.json' }, { revision: 2, url: './second.json' }];
    const { runtime } = comparisonScene({
        CodeXRCollaborationRuntime: { getClient: () => ({ isOfflineExport: () => true, getOfflineExportManifest: () => ({ historicalComparison: { comparisons } }) }) },
        fetch: (url) => (answers[url.split('?')[0]] ||= deferred()).promise,
    });
    runtime.__testing.startComparison();
    runtime.__testing.startComparison();
    answers['./first.json'].resolve({ ok: false });
    await settle();
    assert.doesNotMatch(runtime.getState().status, /could not be loaded/);
});

/** The mapping runtime over a page whose data entities come and go, and the timers it set. */
function slicedScene(config = null) {
    const byId = {};
    const timers = [];
    const scene = fakeElement('a-scene');
    const sandbox = {
        document: { readyState: 'loading', addEventListener() {}, createElement: fakeElement, querySelector: () => scene, querySelectorAll: () => [], getElementById: (id) => byId[id] || null, body: scene },
        console,
        setTimeout: (callback) => timers.push(callback),
        clearTimeout() {},
        __CODEXR_XR_MAPPING_UI__: config,
    };
    sandbox.window = sandbox;
    vm.runInNewContext(readAssembledRuntime('xr-chart-mapping-ui', 'xrChartMappingUiRuntime.js'), sandbox, { filename: 'xrChartMappingUiRuntime.js' });
    const mount = (id) => {
        const holder = fakeElement('a-entity');
        const data = fakeElement('a-entity');
        data.id = id;
        holder.appendChild(data);
        const append = holder.appendChild;
        holder.appendChild = (child) => { byId[child.id] = child; return append(child); };
        byId[id] = data;
        return {
            data,
            /** A-Frame runs a component's init a moment after its entity is in the page. */
            initialise(rows) { data.components = { 'babia-queryjson': { notiBuffer: { data: rows, register(listener) { listener(rows); return 0; }, unregister() {} } } }; },
            remove() { holder.children.forEach((child) => { child.isConnected = false; delete byId[child.id]; }); },
        };
    };
    return { runtime: sandbox.CodeXRMappingUiRuntime, mount, timers };
}

test('a folder opened a second time as bars reads its own rows, not a list that left with the first', () => {
    const { runtime, mount } = slicedScene();
    const mapping = { height: 'totalLines', x_axis: 'fileName' };
    const first = mount('folder');
    first.initialise([{ fileName: 'a', totalLines: 1 }]);
    const slice = runtime.prepareChartDataSlice('folder', 'bars', mapping);
    assert.ok(slice.isConnected);
    first.remove();

    const second = mount('folder');
    assert.equal(runtime.prepareChartDataSlice('folder', 'bars', mapping), null, 'not live yet: the chart starts on the rows themselves');
    second.initialise([{ fileName: 'b', totalLines: 2 }]);
    const again = runtime.prepareChartDataSlice('folder', 'bars', mapping);
    assert.ok(again.isConnected, 'a list that is in the page');
    assert.notEqual(again, slice);
});

test('the thirtieth folder opened as bars still gets its list of the biggest rows', () => {
    const { runtime, timers } = slicedScene();
    // Asked for on a page whose data entity is not live yet, as each folder does.
    for (let folder = 1; folder <= 30; folder += 1) {
        runtime.__testing.resolveChartDataSourceId('bars', 'folder', { height: 'totalLines' });
        assert.equal(timers.length, 1, `folder ${folder} waits for its rows`);
        timers.pop()();
    }
});

test('a comparison opened with boats has the lists of both sides ready for bars', () => {
    const mapping = { height: 'totalLines', x_axis: 'fileName' };
    const { runtime, mount } = slicedScene({ chartId: 'boats' });
    const sides = ['left', 'right'].map((side) => {
        const source = mount(`${side}Data`);
        source.initialise([{ fileName: side, totalLines: 1 }]);
        const chart = fakeElement('a-entity');
        chart.id = `${side}Chart`;
        chart.__codexrChartSource = (chartId) => ({ from: chartId === 'boats' ? `${side}Tree` : `${side}Data` });
        source.data.parentNode.appendChild(chart);
        return source.data.parentNode;
    });
    runtime.setChartEntityIds(['leftChart', 'rightChart'], { renormalize: false });

    for (const [index, side] of ['left', 'right'].entries()) {
        const list = sides[index].children.find((child) => /^codexrChartDataSlice__/.test(child.id));
        assert.ok(list, `the list of the ${side} side is in the page before bars is chosen`);
        // Live a moment later, long before a person opens the menu of charts.
        list.components = { 'babia-queryjson': { notiBuffer: {} } };
        assert.equal(runtime.__testing.resolveChartDataSourceId('bars', `${side}Data`, mapping), list.id);
    }
});

test('a chart that started on every row is built again for its list of the biggest ones', () => {
    const mapping = { height: 'lineCount', x_axis: 'functionName' };
    const { runtime, mount, timers } = slicedScene({ chartId: 'bars', defaultMappingsByChart: { bars: mapping } });
    const rows = Array.from({ length: 40 }, (_, index) => ({ functionName: index % 4 ? `f${index}` : '__init__', lineCount: 1 + index }));
    const source = mount('folder');
    source.initialise(rows);
    const chart = fakeElement('a-entity');
    const steps = [];
    const { setAttribute, removeAttribute } = chart;
    chart.setAttribute = (name, ...value) => { if (name === 'babia-bars') { steps.push('set'); } return setAttribute(name, ...value); };
    chart.removeAttribute = (name) => { if (name === 'babia-bars') { steps.push('removed'); } return removeAttribute?.(name); };
    chart.setAttribute('babia-bars', { from: 'folder', x_axis: 'functionName', height: 'lineCount' });
    chart.id = 'chart';
    source.data.parentNode.appendChild(chart);
    runtime.setChartEntityIds(['chart'], { renormalize: false });

    // The list is asked for in the same moment as the chart, and is live a moment later.
    assert.equal(runtime.__testing.resolveChartDataSourceId('bars', 'folder', mapping), 'folder');
    const list = source.data.parentNode.children.find((child) => /^codexrChartDataSlice__/.test(child.id));
    list.components = { 'babia-queryjson': { notiBuffer: {} } };
    timers.shift()();

    // BabiaXR takes out one bar of each name when the rows change: 'from' alone
    // would leave the other bars called __init__ on the table.
    assert.ok(steps.includes('removed'), steps.join());
    assert.equal(steps.at(-1), 'set');
    assert.match(JSON.stringify(chart.getAttribute('babia-bars')), /codexrChartDataSlice__folder/);
});
