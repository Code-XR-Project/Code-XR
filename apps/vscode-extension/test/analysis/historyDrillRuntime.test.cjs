/**
 * #333 The movie and the comparison opened on one file or folder, on the
 * page: the cards and the bar of the drill-down on their charts, and the
 * controller's fields while the functions of a file are on the table. The
 * server side is historyDrill.test.cjs; what several people see together,
 * test/manual/collaboration-e2e/shared-interactions.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const { readAssembledRuntime, installCommonRuntime } = require(path.join(__dirname, '..', 'helpers', 'runtimeAssembly.cjs'));
const DRILL_DOWN = readAssembledRuntime('drill-down', 'drillDownRuntime.js');
const EVOLUTION = readAssembledRuntime('project-evolution', 'projectEvolutionRuntime.js');
const COMPARISON = readAssembledRuntime('historical-comparison', 'historicalComparisonRuntime.js');

const ROOT = '/home/ana/proj';

function element(tag = 'a-entity') {
    return {
        tagName: tag.toUpperCase(), nodeType: 1, id: '', attributes: {}, children: [], parentNode: null, listeners: {},
        classList: { add() {}, remove() {} },
        setAttribute(name, value) { this.attributes[name] = value; },
        getAttribute(name) { return this.attributes[name]; },
        hasAttribute(name) { return name in this.attributes; },
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        removeChild(child) { this.children = this.children.filter((node) => node !== child); child.parentNode = null; return child; },
        contains(node) { for (let at = node; at; at = at.parentNode) { if (at === this) { return true; } } return false; },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        removeEventListener() {},
    };
}

/** A runtime on a page with a scene, whose table shows `mode`. */
function load(source, name, { mode, mappingUi, charts = {} } = {}) {
    const scene = element('a-scene');
    Object.entries(charts).forEach(([id, chart]) => { chart.id = id; scene.appendChild(chart); });
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 0,
        clearTimeout() {},
        CodeXRAnalysisModeRuntime: { getState: () => ({ mode: mode.current }) },
        CodeXRMappingUiRuntime: mappingUi,
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(source, sandbox, { filename: `${name}.js` });
    // Given after loading, so nothing mounts by itself.
    sandbox.document = {
        createElement: element,
        querySelector: (selector) => (selector === 'a-scene' ? scene : null),
        getElementById: (id) => scene.children.find((child) => child.id === id) || null,
    };
    const find = (node, role) => [node, ...node.children.flatMap((child) => find(child, role))].filter((el) => el.attributes['data-codexr-role'] === role);
    return { runtime: sandbox[name], find: (role) => find(scene, role) };
}

function chartOf(rows) {
    const chart = element();
    rows.forEach((row) => { chart.appendChild(Object.assign(element('a-box'), { babiaRawData: row })); });
    return chart;
}

const crumbs = [{ label: 'proj', relativePath: '', kind: 'directory', home: true }];
const entityOf = (relativePath, kind, more = {}) => ({
    status: 'ready', revision: 1, atHome: relativePath === '', rootPath: ROOT, homePath: ROOT, homeKind: 'directory', homeRelativePath: '',
    target: { relativePath, kind }, targetPath: relativePath ? `${ROOT}/${relativePath}` : ROOT, crumbs, rootLabel: 'proj', ...more,
});
const functionRow = (functionName, lineStart, more = {}) => ({ functionName, lineStart, filePath: `${ROOT}/src/a.ts`, ...more });

test('the movie and the comparison have the bar once they have something to open, each from its own entity', () => {
    const mode = { current: 'project-evolution' };
    const { runtime, find } = load(DRILL_DOWN, 'CodeXRDrillDownRuntime', { mode });
    const { __testing: t } = runtime;
    t.state.initialized = true;
    const bar = () => find('drill-down breadcrumb bar')[0];

    runtime.applySharedState(entityOf('', 'directory'));
    assert.equal(bar(), undefined, 'an analysis of one file has no entity for its movie, and no bar');

    t.applyHistoryState('historical-compare', entityOf('src', 'directory'));
    assert.equal(bar(), undefined, 'the comparison is not on the table');
    t.applyHistoryState('project-evolution', entityOf('src/a.ts', 'file'));
    assert.equal(bar().attributes.visible, 'true');
    assert.equal(runtime.getState().entity.target.relativePath, 'src/a.ts');
    const underPlate = Number(bar().attributes.position.split(' ')[1]);

    mode.current = 'single';
    runtime.applySharedState(entityOf('', 'directory', { revision: 2 }));
    assert.equal(runtime.getState().entity.target.relativePath, '', 'the normal analysis keeps its own place');
    assert.ok(underPlate < Number(bar().attributes.position.split(' ')[1]), 'the plate of the commit is not covered');

    mode.current = 'project-evolution';
    t.removeHistoryState('project-evolution');
    assert.equal(bar().attributes.visible, 'false', 'no movie, no bar');
});

test('a building of either side of the comparison has a card of its own, told apart from its other version', () => {
    const file = { filePath: `${ROOT}/src/a.ts`, fileName: 'a.ts' };
    const { runtime } = load(DRILL_DOWN, 'CodeXRDrillDownRuntime', {
        mode: { current: 'historical-compare' },
        charts: { codexrComparisonChartLeft: chartOf([file]), codexrComparisonChartRight: chartOf([file]), chart: chartOf([{ ...file, filePath: `${ROOT}/src/parked.ts` }]) },
    });
    const { __testing: t } = runtime;
    t.applyHistoryState('historical-compare', entityOf('', 'directory'));
    const picks = t.picksByKey();
    assert.deepEqual(Object.keys(picks), ['file:src/a.ts:@left', 'file:src/a.ts:@right'], 'and the parked chart has none');
    assert.equal(picks['file:src/a.ts:@right'].target.side, 'right');
});

test('the card of a function is the same one on every page: its lines move between versions and guests get no signature', () => {
    const rowsOf = (rows) => {
        const { runtime } = load(DRILL_DOWN, 'CodeXRDrillDownRuntime', { mode: { current: 'project-evolution' }, charts: { codexrProjectEvolutionChart: chartOf(rows) } });
        runtime.__testing.applyHistoryState('project-evolution', entityOf('src/a.ts', 'file'));
        return Object.keys(runtime.__testing.picksByKey());
    };
    const host = rowsOf([functionRow('run', 3, { qualifiedName: 'A.run(x)' }), functionRow('run', 9, { qualifiedName: 'B.run()', sameName: 2 })]);
    const guest = rowsOf([functionRow('run', 5, { qualifiedName: '' }), functionRow('run', 20, { qualifiedName: '', sameName: 2 })]);
    assert.deepEqual(host, ['function:src/a.ts:#run', 'function:src/a.ts:#run~2']);
    assert.deepEqual(guest, host);
});

/** A controller that keeps what it is told: the fields it has now and for which charts. */
function controller(chosen = 'cylsmap') {
    const calls = [];
    return {
        calls,
        setSchemaOverride(schema, { contextId }) { calls.push(['schema', schema ? contextId : null]); return true; },
        setChartEntityIds(ids) { calls.push(['charts', ids.length]); },
        getState: () => ({ chartId: chosen, lastKnownGoodMapping: { x_axis: 'functionName' }, selectedByDimension: { x_axis: 'functionName' } }),
        buildDeclarativeChartComponentData: ({ chartId, sourceId, title }) => `${chartId} of ${sourceId}, ${title}`,
        getChartPresentation: () => ({}),
    };
}
const DRILLED_FILE = { revision: 5, drill: { baseRevision: 3, kind: 'file', relativePath: 'src/a.ts', treeField: 'filePath', controllerSchema: { charts: [] } } };

test('the movie of a file has the fields of its functions, and the whole one gets its chart back', () => {
    const mappingUi = controller();
    const { runtime } = load(EVOLUTION, 'CodeXRProjectEvolutionRuntime', { mode: { current: 'project-evolution' }, mappingUi });
    const { state, syncDrillSchema, wholeMovieChartId } = runtime.__testing.drilled;
    state.activeChartId = 'city';
    state.result = DRILLED_FILE;
    syncDrillSchema(true);
    assert.equal(state.activeChartId, 'cylsmap', 'the chart people chose for functions');
    assert.equal(wholeMovieChartId(), 'city');
    syncDrillSchema(true);
    state.result = { revision: 6, drill: { ...DRILLED_FILE.drill, kind: 'directory', controllerSchema: null } };
    syncDrillSchema(true);
    assert.equal(state.activeChartId, 'city');
    assert.deepEqual(mappingUi.calls, [['schema', 'project-evolution:file'], ['schema', null]], 'told once each time');
});

test('a version without the file says so over the empty table, and only that one', () => {
    const { runtime } = load(EVOLUTION, 'CodeXRProjectEvolutionRuntime', { mode: { current: 'project-evolution' }, mappingUi: controller() });
    const { state, refs, showMissingTarget } = runtime.__testing.drilled;
    refs.evolutionRoot = element();
    refs.evolutionChart = element();
    const explained = () => refs.evolutionChart.attributes['data-codexr-empty-explained'];
    state.result = { revision: 1 };
    showMissingTarget({ missingTarget: true });
    assert.equal(refs.evolutionRoot.children.length, 0, 'the whole movie never needs it');
    state.result = DRILLED_FILE;
    showMissingTarget({ missingTarget: true });
    assert.equal(refs.missingLabel.attributes.value, 'a.ts is not in this version');
    assert.equal(explained(), 'true', 'the table does not add its own warning');
    showMissingTarget({});
    assert.equal(explained(), 'false');
    assert.equal(refs.missingTarget.attributes.visible, 'false');
});

test('the comparison of a file is drawn from what the controller chose, not from the parked chart', () => {
    const mappingUi = controller();
    const { runtime } = load(COMPARISON, 'CodeXRHistoricalComparisonRuntime', { mode: { current: 'historical-compare' }, mappingUi });
    const { state, syncDrillSchema, comparisonTemplate, drillTargetOf } = runtime.__testing.drilled;
    const parked = element();
    assert.equal(comparisonTemplate(parked), parked, 'the whole comparison looks like the normal analysis');

    state.result = DRILLED_FILE;
    assert.equal(drillTargetOf(state.result), 'file:src/a.ts');
    syncDrillSchema(true);
    assert.deepEqual(mappingUi.calls, [['charts', 0], ['schema', 'historical-comparison:file']], 'no chart of the normal analysis is left to the controller');
    const template = comparisonTemplate(parked);
    assert.equal(template.getAttribute('data-codexr-active-chart-id'), 'cylsmap');
    assert.match(template.getAttribute('babia-cylsmap'), /^cylsmap of .*src\/a\.ts$/);

    syncDrillSchema(false);
    assert.equal(comparisonTemplate(parked), parked);
});
