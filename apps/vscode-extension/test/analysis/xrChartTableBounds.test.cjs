/**
 * Charts end on the table (XR review epic, S3): the BabiaXR compatibility
 * patches, the anchor clamp, the fresh bounding boxes and the generated
 * scene reading the row slice. The end-to-end check in a real browser is
 * `npm run test:xr-chart-bounds-harness`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const { createFakeVscode, withFakeVscode } = require(path.join(projectRoot, 'test', 'helpers', 'fakeVscode.cjs'));
const runtimeSource = readAssembledRuntime('analysis-table', 'analysisTableRuntime.js');
const mappingUiSource = readAssembledRuntime('xr-chart-mapping-ui', 'xrChartMappingUiRuntime.js');

// The shape of BabiaXR 1.3.4's private Axis class: with `anim` on, the line
// end goes through an `animation__<axis>axis` attribute, which A-Frame 1.7.1
// never applies to `line.end`. One class per sandbox: the runtime patches its
// prototype, as it does the real bundle's.
function makeFakeBabiaAxisClass() {
    return class FakeBabiaAxis {
        constructor(el, axis, anim) {
            this.el = el;
            this.axis = axis;
            this.anim = anim;
        }

        updateLine(length) {
            const end = { x: 0, y: 0, z: 0 };
            end[this.axis] = length;
            if (this.anim) {
                this.el.attributes[`animation__${this.axis}axis`] = { property: `line__${this.axis}axis.end`, to: end };
            } else {
                this.el.attributes[`line__${this.axis}axis`] = { end };
            }
        }
    };
}

function babiaComponent(axis, FakeBabiaAxis) {
    function Component(el) {
        this.el = el;
        this.data = { animation: true };
    }
    Component.prototype.init = function () {
        this.axis = new FakeBabiaAxis(this.el, axis, this.data.animation);
    };
    return { Component };
}

function loadSandbox() {
    const timers = [];
    const queryJsonUpdates = [];
    const FakeBabiaAxis = makeFakeBabiaAxisClass();
    // babia-treebuilder 1.5.0's processData, its algorithm as is (no build_root).
    function TreeBuilder() { this.notiBuffer = { set(tree) { this.data = tree; } }; this.data = { field: 'filePath' }; }
    TreeBuilder.prototype.processData = function (rows) {
        const tree = [];
        for (const row of rows) {
            let siblings = tree;
            let uid = '';
            for (const part of String(row[this.data.field]).split('/')) {
                if (!part) { continue; }
                let node = siblings.find((candidate) => candidate.name === part);
                if (!node) { node = { name: part, uid: uid ? `${uid}/${part}` : part, children: [] }; siblings.push(node); }
                siblings = node.children;
                uid = node.uid;
            }
        }
        this.notiBuffer.set(tree);
    };
    function QueryJson() {}
    QueryJson.prototype.update = function () {
        queryJsonUpdates.push(Object.assign({}, this.data));
    };
    // As BabiaXR 1.5.0 has it: whatever answers is set.
    QueryJson.prototype.getJSON = async function (url) {
        this.notiBuffer.set(await this.answers[url]);
    };
    // As BabiaXR 1.5.0 ends its cylinders: it reads the first row to measure the axis.
    function Cylinders() { this.drawn = []; }
    Cylinders.prototype.updateChart = function () {
        this.drawn.push(this.newData[0].radius);
    };
    // As BabiaXR 1.5.0 has it: a plain object says which labels have a place already.
    function Bubbles() {}
    Bubbles.prototype.updateChart = function () {
        const places = {};
        let next = 0;
        this.placed = this.newData.map((row) => {
            const label = row[this.data.x_axis];
            if (!places[label]) { places[label] = { posX: next++ }; }
            return { label, posX: places[label].posX };
        });
    };
    // As BabiaXR 1.5.0 has it: the places of the labels, moved, for each axis.
    function CylinderMap() {}
    CylinderMap.prototype.updateAxis = function (xLabels, xTicks, xLength, maxValue, zLabels, zTicks) {
        this.ticks = { x: xTicks, z: zTicks };
    };
    CylinderMap.prototype.updateChart = function (xTicks, zTicks) {
        xTicks += 0.25;
        zTicks += 0.25;
        this.updateAxis([], xTicks, 1, 1, [], zTicks, 1);
    };
    // As BabiaXR 1.5.0 lays the boats out: each building beside the last one, by the side of its area.
    function Boats() { this.boxes = new Map(); this.el = {}; }
    Boats.prototype.processData = function (tree) {
        this.newData = tree;
        const { area, height, width, depth } = this.data;
        let edge = 0;
        const draw = (nodes) => nodes.forEach((node) => {
            if (node.children) { return draw(node.children); }
            const figure = { width: area ? Math.sqrt(node[area] || 0.5) : Number(node[width] || 0.5) * Number(node[depth] || 0.5), height: node[height], rawData: node };
            edge += figure.width;
            this.boxes.set(node.name, { babiaFigure: figure, babiaRawData: node, edge });
        });
        draw(tree);
    };
    const sandbox = {
        console: { log() {}, warn() {}, error() {}, table() {} },
        setTimeout(callback, delay) {
            timers.push({ callback, delay });
            return timers.length;
        },
        clearTimeout(id) {
            if (timers[id - 1]) {
                timers[id - 1].cleared = true;
            }
        },
        AFRAME: {
            components: {
                'babia-axis-x': babiaComponent('x', FakeBabiaAxis),
                'babia-axis-y': babiaComponent('y', FakeBabiaAxis),
                'babia-axis-z': babiaComponent('z', FakeBabiaAxis),
                'babia-queryjson': { Component: QueryJson },
                'babia-treebuilder': { Component: TreeBuilder },
                'babia-cyls': { Component: Cylinders },
                'babia-bubbles': { Component: Bubbles },
                'babia-cylsmap': { Component: CylinderMap },
                'babia-boats': { Component: Boats },
            },
            registerComponent(name, definition) {
                this.components[name] = definition;
            },
        },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'analysisTableRuntime.js' });
    return {
        sandbox,
        TreeBuilder,
        timers,
        queryJsonUpdates,
        QueryJson,
        Cylinders,
        Bubbles,
        CylinderMap,
        testing: sandbox.CodeXRAnalysisTableRuntime.__testing,
    };
}

function boundsInfo(min, max) {
    return {
        bounds: { min, max },
        size: { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z },
        center: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 },
    };
}

const TABLE_DATA = {
    anchorX: 0,
    anchorY: 1,
    anchorZ: -18,
    targetWidth: 5.614,
    targetDepth: 3.218,
    tableTopPadding: 0.9,
    tableEdgeMargin: 0.18,
    tableTopSurfaceOffsetY: -0.08,
};

test('Babia axis lines are written directly, so an axis shrinks with its data', () => {
    const { sandbox } = loadSandbox();
    for (const name of ['babia-axis-x', 'babia-axis-y', 'babia-axis-z']) {
        const { Component } = sandbox.AFRAME.components[name];
        const axisName = name.slice(-1);
        const el = { attributes: {}, parentNode: null };
        const instance = new Component(el);
        instance.init();
        instance.axis.updateLine(50);
        instance.axis.updateLine(25);
        assert.deepEqual(el.attributes[`line__${axisName}axis`].end[axisName], 25, name);
        assert.equal(el.attributes[`animation__${axisName}axis`], undefined, `${name} still animates its line`);
        // The flag is restored: labels keep Babia's fade.
        assert.equal(instance.axis.anim, true);
    }
});

test('installing the Babia compatibility twice does not wrap twice', () => {
    const { sandbox, testing } = loadSandbox();
    const initBefore = sandbox.AFRAME.components['babia-axis-x'].Component.prototype.init;
    assert.equal(testing.installBabiaAxisLineCompat(sandbox.AFRAME).length, 0);
    assert.equal(sandbox.AFRAME.components['babia-axis-x'].Component.prototype.init, initBefore);
    assert.equal(testing.installBabiaQueryJsonCompat(sandbox.AFRAME), false);
});

test('a data file that arrives after a newer one was asked for is dropped', async () => {
    const { sandbox } = loadSandbox();
    const { Component } = sandbox.AFRAME.components['babia-queryjson'];
    const producer = (answers) => Object.assign(new Component(), {
        notiBuffer: { set(rows) { this.data = rows; } },
        answers,
    });
    const slow = {};
    slow.promise = new Promise((resolve) => { slow.answer = resolve; });
    const frames = producer({ 'five.json': slow.promise, 'one.json': Promise.resolve(['commit 1']) });
    const five = frames.getJSON('five.json');
    await frames.getJSON('one.json');
    assert.deepEqual(frames.notiBuffer.data, ['commit 1']);
    slow.answer(['commit 5']);
    await five;
    assert.deepEqual(frames.notiBuffer.data, ['commit 1'], 'the chart keeps the last one asked for');
    // Each producer has its own turn.
    const other = producer({ 'x.json': Promise.resolve(['x']) });
    await other.getJSON('x.json');
    assert.deepEqual(other.notiBuffer.data, ['x']);
});

test('a resized axis asks its chart containment for one re-fit after the burst', () => {
    const { sandbox, timers, testing } = loadSandbox();
    const reasons = [];
    const chart = { components: { 'codexr-chart-containment': { requestRenormalize: (reason) => reasons.push(reason) } }, parentNode: null };
    const axisEl = { attributes: {}, parentNode: chart };
    const instance = new sandbox.AFRAME.components['babia-axis-x'].Component(axisEl);
    instance.init();
    instance.axis.updateLine(40);
    instance.axis.updateLine(20);
    const live = timers.filter((timer) => !timer.cleared);
    assert.equal(live.length, 1, 'updates in one burst coalesce');
    assert.ok(live[0].delay > 280, 'the re-fit lands after requestRenormalize\'s debounce window');
    live[0].callback();
    assert.deepEqual(reasons, ['babia-axis-resized']);
    // An axis outside any chart has nobody to tell.
    assert.equal(testing.notifyContainmentOfAxisResize({ parentNode: null }), false);
});

test('an empty babia-queryjson waits instead of fetching the page itself', () => {
    const { QueryJson, queryJsonUpdates } = loadSandbox();
    const empty = new QueryJson();
    empty.data = { url: '', data: '' };
    empty.update({});
    assert.deepEqual(queryJsonUpdates, []);
    const filled = new QueryJson();
    filled.data = { url: '', data: '[{"a":1}]' };
    filled.update({});
    const fromUrl = new QueryJson();
    fromUrl.data = { url: 'data.json', data: '' };
    fromUrl.update({});
    assert.equal(queryJsonUpdates.length, 2);
});

/** A chart that fits the table, over a source with these rows. */
function containedChart(sandbox, rows) {
    const chart = {
        id: 'chart',
        nodeType: 1,
        components: { 'babia-cyls': { data: { from: 'rows' } } },
        object3D: { visible: true },
        parentNode: { object3D: { visible: true } },
    };
    chart.ownerDocument = { getElementById: () => ({ components: { 'babia-queryjson': { notiBuffer: { data: rows } } } }) };
    const containment = Object.assign(Object.create(sandbox.AFRAME.components['codexr-chart-containment']), { el: chart, data: {} });
    containment.ensureRuntimeState();
    Object.assign(containment, {
        normalized: true,
        normalizedSignature: 'fits',
        containmentTransition: { active: true },
    });
    chart.components['codexr-chart-containment'] = containment;
    return { chart, containment };
}

test('a chart whose source has no row left asks to be looked at again instead of failing', () => {
    const { Cylinders, timers } = loadSandbox();
    const asked = [];
    const cylinders = new Cylinders();
    cylinders.el = { components: { 'codexr-chart-containment': { requestRenormalize: (reason) => asked.push(reason) } } };
    cylinders.newData = [];
    cylinders.updateChart();
    timers.forEach(({ callback }) => callback());
    assert.equal(asked.length, 1);
    cylinders.newData = [{ radius: 3 }];
    cylinders.updateChart();
    assert.deepEqual(cylinders.drawn, [3]);
});

test('the only label of the second axis of a cylinder map is beside its row', () => {
    const { CylinderMap } = loadSandbox();
    const map = new CylinderMap();
    map.updateChart([0, 1.5, 3], [1]);
    assert.deepEqual(JSON.parse(JSON.stringify(map.ticks)), { x: [0.25, 1.75, 3.25], z: [1.25] });
});

test('a function called constructor or toString has its place in the chart', () => {
    const { Bubbles } = loadSandbox();
    const bubbles = new Bubbles();
    const rows = ['save', 'constructor', 'toString'].map((functionName) => ({ functionName, lineCount: 3 }));
    bubbles.data = { x_axis: 'functionName', height: 'lineCount' };
    bubbles.newData = rows;

    bubbles.updateChart();

    assert.deepEqual(bubbles.placed.map(({ posX }) => posX), [0, 1, 2]);
    assert.deepEqual(bubbles.placed.map(({ label }) => label.trim()), ['save', 'constructor', 'toString']);
    assert.equal(bubbles.newData, rows, 'the data of the chart stays as it was');
    assert.equal(rows[1].functionName, 'constructor');
});

test('a chart that keeps its shape is hidden all the same when its source has no row left', () => {
    const { sandbox } = loadSandbox();
    const asked = [];
    for (const rows of [[], [{ radius: 3 }]]) {
        const { containment } = containedChart(sandbox, rows);
        Object.assign(containment, { tryNormalize: () => asked.push(rows.length), cancelContainmentTransition() {}, captureStableTransform() {} });
        containment.renormalize('test');
    }
    assert.deepEqual(asked, [0], 'only the empty one is worked out again');
});

test('the table says that an empty chart has no data, also when somebody waits for that chart by name', () => {
    const { sandbox, testing } = loadSandbox();
    const { chart, containment } = containedChart(sandbox, []);
    containment.enterEmptyState('test', 1);
    sandbox.document = { getElementById: (id) => (id === 'chart' ? chart : null), querySelector: () => null, querySelectorAll: () => [chart] };
    assert.equal(testing.buildActiveContainmentDiagnostics().message, 'No files to show for this mapping.');
    assert.equal(testing.buildActiveContainmentDiagnostics(['chart']).message, 'No files to show for this mapping.');
    assert.equal(testing.buildActiveContainmentDiagnostics('chart').message, 'No files to show for this mapping.');
});

test('the boats tree starts at the analysed folder, not at the root of the disk (night 11-dic)', () => {
    // A folder analysis splits each row's absolute filePath: /home/ana/proj
    // grew a district for home and ana, two empty terraces under the city.
    const { TreeBuilder, testing, sandbox } = loadSandbox();
    const rows = [
        { filePath: '/home/ana/proj/src/a.ts', relativePath: 'src/a.ts' },
        { filePath: '/home/ana/proj/lib/b.ts', relativePath: 'lib/b.ts' },
    ];
    const builder = new TreeBuilder();
    builder.processData(rows);
    assert.equal(builder.notiBuffer.data.length, 1);
    assert.equal(builder.notiBuffer.data[0].name, 'proj');
    assert.equal(builder.notiBuffer.data[0].uid, 'home/ana/proj', 'uids are untouched');
    assert.deepEqual(builder.notiBuffer.data[0].children.map((node) => node.name), ['src', 'lib']);
    assert.equal(Object.prototype.hasOwnProperty.call(builder.notiBuffer, 'set'), true, 'the buffer keeps its own set');
    // The rows of a file (functions, without this path) behind the same source: the tree stays as it was.
    builder.processData([{ drillPath: 'reports.py/add' }]);
    assert.equal(builder.notiBuffer.data[0].name, 'proj');
    // build_root trees are left to Babia.
    const rooted = new TreeBuilder();
    rooted.data = { field: 'filePath', build_root: true };
    rooted.processData(rows);
    assert.equal(rooted.notiBuffer.data[0].name, 'home');
    // Installed once.
    assert.equal(testing.installBabiaTreeBuilderCompat(sandbox.AFRAME), false);
});

test('a text or a negative number among the areas of the boats does not break the others', () => {
    const { sandbox } = loadSandbox();
    const boats = new sandbox.AFRAME.components['babia-boats'].Component();
    const rows = [{ name: 'a', people: 'N/A', balance: 4 }, { name: 'b', people: '9', balance: -4 }, { name: 'c', people: 16, balance: 9 }];
    const tree = [{ name: 'city', children: rows }];
    const drawn = (data) => {
        boats.data = data;
        boats.processData(tree);
        return [...boats.boxes.values()].map(({ babiaFigure, edge }) => [Number(babiaFigure.width.toFixed(2)), Number(edge.toFixed(2)), babiaFigure.height]);
    };
    // The field is changed from the controller of the scene: nobody prepared the rows for it.
    assert.deepEqual(drawn({ area: 'people', height: 'balance', width: 'width', depth: 'depth' }), [[0.71, 0.71, 4], [3, 3.71, -4], [4, 7.71, 9]]);
    assert.deepEqual(drawn({ area: 'balance', height: 'people' }), [[2, 2, null], [0.71, 2.71, 9], [3, 5.71, 16]]);
    // Its label and the next field still read what the data says, and good data is not copied.
    assert.equal(boats.boxes.get('a').babiaRawData, rows[0]);
    assert.equal(boats.boxes.get('a').babiaFigure.rawData, rows[0]);
    assert.equal(boats.newData, tree);
    assert.equal(rows[0].people, 'N/A');
});

test('the boats of rows that count children are buildings and not districts', () => {
    const { sandbox } = loadSandbox();
    const boats = new sandbox.AFRAME.components['babia-boats'].Component();
    const rows = [{ name: 'Smith', children: 4, income: 9 }, { name: 'Jones', children: 0, income: 7 }, { name: 'Brown', children: '9', income: 8 }];
    const drawn = (data) => {
        boats.data = data;
        boats.processData([{ name: 'families', children: rows }]);
        return [...boats.boxes.values()].map(({ babiaFigure }) => [Number(babiaFigure.width.toFixed(2)), babiaFigure.height]);
    };
    assert.deepEqual(drawn({ area: 'income', height: 'children' }), [[3, 4], [2.65, 0], [2.83, 9]]);
    const data = { area: 'children', height: 'income' };
    assert.deepEqual(drawn(data), [[2, 9], [0.71, 7], [3, 8]]);
    assert.equal(boats.data, data);
    assert.equal(boats.boxes.get('Smith').babiaRawData, rows[0]);
});

test('the anchor keeps the axes on the table when centring the bars would push them off', () => {
    const { testing } = loadSandbox();
    // Three bars centred at x = 0, with an axis running 2.4 m to the right of
    // them: centring the bars alone leaves the axis 0.33 m past the edge.
    const primary = boundsInfo({ x: -1, y: 0.92, z: -18.5 }, { x: 1, y: 1.6, z: -17.5 });
    const containment = boundsInfo({ x: -1, y: 0.92, z: -18.5 }, { x: 4.4, y: 1.6, z: -17.5 });
    const measurements = { full: containment, primary, containment, content: primary, peakHeight: 0.6 };
    const offset = testing.computeAnchorOffset(measurements, TABLE_DATA);
    const limit = 6.514 - 0.36; // usable top: table + padding minus the edge margins
    const shiftedMax = containment.bounds.max.x + offset.deltaX;
    const shiftedMin = containment.bounds.min.x + offset.deltaX;
    assert.ok(shiftedMax <= TABLE_DATA.anchorX + limit / 2 + 1e-9, `axis ends at ${shiftedMax}`);
    assert.ok(shiftedMin >= TABLE_DATA.anchorX - limit / 2 - 1e-9, `axis starts at ${shiftedMin}`);
    assert.equal(offset.deltaZ, TABLE_DATA.anchorZ - primary.center.z, 'z was already inside: plain centring');

    const overhangBefore = testing.computeContainmentOverhang(measurements, TABLE_DATA);
    assert.ok(overhangBefore.x > 1, 'unplaced chart reports its overhang');
});

test('a span wider than the usable top is centred, and an inside span is left alone', () => {
    const { testing } = loadSandbox();
    assert.equal(testing.keepSpanInsideRegion(0.5, -1, 1, 0, 4), 0.5);
    assert.equal(testing.keepSpanInsideRegion(1.5, -1, 1, 0, 4), 1);
    assert.equal(testing.keepSpanInsideRegion(-1.5, -1, 1, 0, 4), -1);
    assert.equal(testing.keepSpanInsideRegion(3, -2, 8, 0, 4), -3);
    assert.ok(Number.isNaN(testing.keepSpanInsideRegion(Number.NaN, -1, 1, 0, 4)));
});

test('bounding boxes are recomputed when a line rewrites its positions in place', () => {
    const { testing } = loadSandbox();
    let computed = 0;
    const position = { version: 0, count: 2 };
    const geometry = {
        attributes: { position },
        boundingBox: null,
        computeBoundingBox() {
            computed += 1;
            this.boundingBox = { maxX: position.version === 0 ? 50 : 25 };
        },
    };
    testing.refreshGeometryBoundingBox(geometry);
    testing.refreshGeometryBoundingBox(geometry);
    assert.equal(computed, 1, 'an unchanged geometry keeps its cached box');
    assert.equal(geometry.boundingBox.maxX, 50);
    position.version += 1; // needsUpdate = true after an in-place rewrite
    testing.refreshGeometryBoundingBox(geometry);
    assert.equal(computed, 2);
    assert.equal(geometry.boundingBox.maxX, 25);
    geometry.attributes.position = { version: 1, count: 4 }; // replaced attribute
    testing.refreshGeometryBoundingBox(geometry);
    assert.equal(computed, 3);
});

test('generated row-budgeted charts read the slice from their first build; boats keeps its tree', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { chartTemplates, CHART_DATA_SLICE_ENTITY_ID } = requireOut('core/charts/templateCharts.js');
        const { CHART_PRESENTATION_PROFILES } = requireOut('core/charts/chartPresentation.js');
        // Pinned against the runtime that fills the slice.
        assert.match(mappingUiSource, /var CHART_DATA_SLICE_PREFIX = 'codexrChartDataSlice__';/);
        assert.equal(CHART_DATA_SLICE_ENTITY_ID, 'codexrChartDataSlice__data');
        for (const chart of chartTemplates) {
            const budgeted = !!CHART_PRESENTATION_PROFILES[chart.id]?.rowBudget;
            if (budgeted) {
                assert.match(chart.htmlTemplate, /<a-entity id="codexrChartDataSlice__data" babia-queryjson=""><\/a-entity>/, chart.id);
                assert.match(chart.htmlTemplate, /="from: codexrChartDataSlice__data;/, chart.id);
                assert.doesNotMatch(chart.htmlTemplate, /from: data;/, chart.id);
            } else {
                assert.doesNotMatch(chart.htmlTemplate, /codexrChartDataSlice__/, chart.id);
            }
        }
    });
});

test('no chart grows up from the floor, and pie and donut stand up to 2 m tall (S8)', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { CHART_PRESENTATION_PROFILES } = requireOut('core/charts/chartPresentation.js');
        // BabiaXR 1.3.4 defaults these four to `animation: true`: the bars
        // grow from zero height while containment fits them, which drew 26-32 m
        // towers on the first build.
        for (const chartId of ['bars', 'barsmap', 'cyls', 'cylsmap']) {
            assert.equal(CHART_PRESENTATION_PROFILES[chartId].baseAttributes.animation, false, chartId);
        }
        assert.equal(CHART_PRESENTATION_PROFILES.pie.maxHeight, 2);
        assert.equal(CHART_PRESENTATION_PROFILES.donut.maxHeight, 2);
    });
});

test('a declared max height widens the uniform height band, clamped to a sane range', () => {
    const sandbox = { console: { log() {}, warn() {}, error() {}, table() {} }, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.AFRAME = { components: {}, registerComponent() {} };
    sandbox.window = sandbox;
    sandbox.CodeXRMappingUiRuntime = {
        getChartPresentation(chartId) {
            return chartId === 'pie' ? { maxHeight: 2 } : chartId === 'huge' ? { maxHeight: 100 } : {};
        },
    };
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'analysisTableRuntime.js' });
    const { resolveChartFitData } = sandbox.CodeXRAnalysisTableRuntime.__testing;
    const el = (chartId) => ({ getAttribute: (name) => (name === 'data-codexr-active-chart-id' ? chartId : null) });
    const data = { targetHeight: 1.8, heightBandMaxRatio: 0.68 };
    assert.equal(Number(resolveChartFitData(el('pie'), data).heightBandMaxRatio.toFixed(4)), Number((2 / 1.8).toFixed(4)));
    assert.equal(resolveChartFitData(el('huge'), data).heightBandMaxRatio, 2.5);
    assert.equal(resolveChartFitData(el('bars'), data), data, 'charts without a max height are untouched');
});
