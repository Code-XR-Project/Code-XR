// The Code-XR city as the chart of every analysis (#1567): from the rows of an
// analysis to buildings, its colours, its scales and the contract the other
// runtimes read (the one of babia-boats).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const MAPPING = { area: 'lines', height: 'complexity', color: 'complexity', windows: 'functions', glow: 'heat' };
const BOX = { width: 4, depth: 3, maxHeight: 0.6, minHeight: 0.02 };

const file = (folder, name, lines, complexity, more) => ({ uid: `${folder}/${name}`, name, relativePath: `${folder}/${name}`, lines, complexity, functions: 3, heat: 0, ...more });
const tree = (...children) => [{ uid: 'demo', name: 'demo', children }];
const folder = (name, ...children) => ({ uid: name, name, children });

/** Enough of an element for a component without a renderer. */
function element(id) {
    return {
        id, children: [], components: {}, listeners: [], babiaRawData: undefined,
        setAttribute(name, value) { if (name === 'id') { this.id = value; } },
        getAttribute() { return null; },
        addEventListener(name) { this.listeners.push(name); },
        removeEventListener(name) { this.listeners = this.listeners.filter((known) => known !== name); },
        appendChild(child) { this.children.push(child); child.parent = this; },
        remove() { if (this.parent) { this.parent.children = this.parent.children.filter((known) => known !== this); } },
        querySelector() { return null; },
        querySelectorAll() { return []; },
    };
}

function load() {
    const definitions = {};
    const byId = new Map();
    const sandbox = {
        console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {},
        AFRAME: { components: {}, registerComponent(name, definition) { definitions[name] = definition; } },
        document: { createElement: () => element(''), getElementById: (id) => byId.get(id) ?? null, querySelector: () => null, addEventListener() {} },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    const runtime = sandbox.CodeXRCityRuntime;
    const chart = (rows, more = {}) => {
        const component = { ...definitions[runtime.CODE_CITY_COMPONENT], el: element('chart') };
        component.data = { ...MAPPING, data: JSON.stringify(rows), from: '', legend_scale: 0.25, scaleGroup: '', ...more };
        component.init();
        component.update({});
        return component;
    };
    return { runtime, pure: runtime.__testing, chart, byId, definitions };
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test('the analysed folder is the ground, and every path is one of its own', () => {
    const { pure } = load();
    const city = pure.flattenTree(tree(folder('src', file('src', 'a.ts', 1, 1), file('src', 'a.ts', 2, 2)), file('.', 'b/c.ts', 3, 3)));
    assert.equal(city.ground.name, 'demo');
    assert.deepEqual(plain(city.buildings.map((building) => building.path)), ['src/a.ts', 'src/a.ts--2', 'b|c.ts']);
    assert.deepEqual([...city.folders.keys()], ['src']);
    for (const nothing of [undefined, null, [], [null]]) { assert.equal(pure.flattenTree(nothing).buildings.length, 0); }
});

test('no dimension of the mapping is lost: area, height, colour, windows and glow', () => {
    const { pure } = load();
    const city = pure.flattenTree(tree(file('.', 'a.ts', 120, 7, { functions: 4, heat: 0.5 }), file('.', 'b.ts', 'n/a', '3', { functions: undefined, heat: 9 })));
    assert.deepEqual(plain(pure.readMetrics(city.buildings, MAPPING)), [
        { area: 120, height: 7, color: 7, windows: 4, glow: 0.5 },
        { area: null, height: 3, color: '3', windows: 0, glow: 1.5 },
    ]);
    assert.equal(pure.readMetrics(city.buildings, { ...MAPPING, windows: '' })[0].windows, -1, 'without the field, the windows are decoration');
});

test('the colour goes from green for the low numbers to red for the high ones', () => {
    const { runtime, pure } = load();
    const metrics = Array.from({ length: 41 }, (_, value) => ({ area: 1, height: 1, color: value === 40 ? 4000 : value }));
    const domain = pure.metricDomain(metrics);
    const [green, , , red] = pure.METRIC_RAMP;
    assert.equal(runtime.metricColor(0, domain), green);
    assert.equal(runtime.metricColor(4000, domain), red);
    assert.equal(domain.colorMax, 38, 'one number far above the rest does not paint them all green');
    assert.notEqual(runtime.metricColor(20, domain), green);
    assert.equal(runtime.metricColor(null, domain), pure.NO_VALUE_COLOR);

    const almostAllZero = pure.metricDomain(Array.from({ length: 40 }, (_, at) => ({ area: 1, height: 1, color: at ? 0 : 9 })));
    assert.equal(runtime.metricColor(9, almostAllZero), red);
    const equal = pure.metricDomain([{ area: 1, height: 1, color: 5 }, { area: 1, height: 1, color: 5 }]);
    assert.equal(runtime.metricColor(5, equal), green);
    const texts = pure.metricDomain([{ area: 1, height: 1, color: 'Python' }, { area: 1, height: 1, color: 'Go' }]);
    assert.notEqual(runtime.metricColor('Python', texts), runtime.metricColor('Go', texts));
});

test('files with nothing to measure do not take the green from the lowest real number (#1570)', () => {
    const { runtime, pure } = load();
    // JetUML's cyclomatic complexity: some 0 without functions, half of the project at 1.
    const colors = [[0, 48], [1, 167], [2, 100], [3, 25], [9, 8]].flatMap(([value, count]) => Array(count).fill(value));
    const domain = pure.metricDomain(colors.map((color) => ({ area: 1, height: 1, color })));
    const [green, , , red] = pure.METRIC_RAMP;
    assert.deepEqual([0, 1, 3, 9].map((value) => runtime.metricColor(value, domain)), [green, green, red, red]);
    assert.ok(![green, red].includes(runtime.metricColor(2, domain)));

    const oneLow = pure.metricDomain(Array.from({ length: 40 }, (_, at) => ({ area: 1, height: 1, color: at ? 5 : 0 })));
    assert.equal(runtime.metricColor(0, oneLow), green);
    assert.equal(runtime.metricColor(5, oneLow), red, 'the only different one is told apart');
});

test('footprints and heights are proportional to their metric, inside the zone', () => {
    const { pure } = load();
    const city = pure.flattenTree(tree(file('.', 'big.ts', 400, 20), file('.', 'half.ts', 200, 10), file('.', 'low.ts', 100, 0)));
    const metrics = pure.readMetrics(city.buildings, MAPPING);
    const [big, half, low] = pure.planCity(city.buildings, metrics, pure.metricDomain(metrics), BOX, null).files;
    assert.ok(Math.abs((big.w * big.d) / (half.w * half.d) - 2) < 0.4, 'twice the lines, about twice the ground');
    assert.equal(big.h, BOX.maxHeight);
    assert.equal(low.h, BOX.minHeight);
    assert.ok(Math.abs(half.h - (BOX.maxHeight + BOX.minHeight) / 2) < 1e-9);
    for (const lot of [big, half, low]) { assert.ok(Math.abs(lot.x) + lot.w / 2 <= BOX.width / 2 + 1e-6 && Math.abs(lot.z) + lot.d / 2 <= BOX.depth / 2 + 1e-6); }
});

test('a folder keeps its hue from one city to the next, and a new one takes it from the folder it is in', () => {
    const { pure } = load();
    const hues = new Map();
    const node = (path, hue, parent) => ({ path, hue, parent });
    pure.keepHues([node('src', 100, -1)], hues);
    const later = pure.keepHues([node('docs', 100, -1), node('src', 250, -1), node('src/core', 260, 1)], hues);
    assert.deepEqual(plain(later.map((entry) => entry.hue)), [100, 100, 110]);
    assert.equal(hues.get('src/core'), 110);
});

test('the chart keeps the contract the other runtimes read from babia-boats', () => {
    const { chart } = load();
    const rows = tree(folder('src', file('src', 'a.ts', 10, 1), file('src', 'b.ts', 20, 9)));
    const city = chart(rows);
    assert.deepEqual([...city.boxes.keys()], ['boat-demo', 'boat-src', 'boat-src/a.ts', 'boat-src/b.ts']);
    const lot = city.boxes.get('boat-src/b.ts');
    assert.equal(lot.babiaRawData.complexity, 9);
    assert.equal(lot.babiaFigure.rawData, lot.babiaRawData);
    assert.equal(lot.babiaFigure.name, 'b.ts');
    assert.ok(city.boxes.get('boat-src').babiaFigure.children, 'a folder says what is in it');

    const figures = city.figures;
    city.processData(tree(folder('src', file('src', 'b.ts', 20, 9), file('src', 'c.ts', 5, 2))));
    assert.equal(city.boxes.get('boat-src/b.ts'), lot, 'a file keeps its element from one dataset to the next');
    assert.ok(!city.boxes.has('boat-src/a.ts') && city.boxes.has('boat-src/c.ts'));
    assert.notEqual(city.figures, figures, 'the evolution movie waits for a new list');

    city.remove();
    assert.equal(city.el.children.length, 0);
    assert.equal(city.el.listeners.length, 0);
});

test('two cities of one scale group draw the same number the same, and leave the group', () => {
    const { chart } = load();
    const before = chart(tree(file('.', 'a.ts', 100, 10)), { scaleGroup: 'comparison' });
    const alone = before.boxes.get('boat-./a.ts').babiaFigure;
    const after = chart(tree(file('.', 'a.ts', 100, 10), file('.', 'b.ts', 300, 40)), { scaleGroup: 'comparison' });
    const left = before.boxes.get('boat-./a.ts').babiaFigure;
    const right = after.boxes.get('boat-./a.ts').babiaFigure;
    assert.ok(left.height < alone.height, 'the first side is drawn again with the scale of both');
    assert.equal(left.height, right.height);
    assert.equal(left.color, right.color);
    assert.ok(Math.abs(left.width * left.depth / (right.width * right.depth) - 1) < 0.02, 'the same footprint on both sides');

    after.remove();
    before.processData(before.newData);
    assert.equal(before.boxes.get('boat-./a.ts').babiaFigure.height, alone.height);
});

test('the city waits for a producer that is not there yet', () => {
    const { chart, byId } = load();
    const city = chart([], { data: '', from: 'tree' });
    assert.equal(city.boxes.size, 0);
    assert.equal(city.waiting, true);
    let removed = null;
    const rows = tree(file('.', 'a.ts', 1, 1));
    byId.set('tree', { components: { 'babia-treebuilder': { notiBuffer: { data: rows, register(take) { take(rows); return 'one'; }, unregister(id) { removed = id; } } } } });
    city.tick(1000);
    assert.equal(city.waiting, false);
    assert.ok(city.boxes.has('boat-./a.ts'));
    city.remove();
    assert.equal(removed, 'one');
});
