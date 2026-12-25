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
