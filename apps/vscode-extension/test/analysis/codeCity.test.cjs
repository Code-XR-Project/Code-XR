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
        setObject3D() {},
    };
}

/** The few parts of three.js a city writes to. */
function smallThree() {
    class Vector { set(x, y, z) { Object.assign(this, { x, y, z }); return this; } setScalar(v) { return this.set(v, v, v); } }
    class Color {
        set(hex) { const n = parseInt(String(hex).slice(1), 16); return this.setRGB((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); }
        setRGB(r, g, b) { Object.assign(this, { r, g, b }); return this; }
    }
    class Matrix4 {
        makeScale(x, y, z) { this.elements = [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]; return this; }
        setPosition(x, y, z) { this.elements.splice(12, 3, x, y, z); return this; }
    }
    class BufferAttribute {
        constructor(array, size) { this.array = array; this.itemSize = size; this.count = array.length / size; }
        setXY(i, x, y) { this.array[i * 2] = x; this.array[i * 2 + 1] = y; }
    }
    class Geometry { constructor() { this.attributes = {}; } setAttribute(name, value) { this.attributes[name] = value; } }
    ['translate', 'setIndex', 'rotateX', 'dispose', 'computeVertexNormals'].forEach((name) => { Geometry.prototype[name] = () => {}; });
    Geometry.prototype.toNonIndexed = () => Object.assign(new Geometry(), { attributes: { position: new BufferAttribute([], 3), normal: new BufferAttribute([], 3) } });
    class Node3D {
        constructor() { this.children = []; this.userData = {}; this.position = new Vector(); this.scale = new Vector(); }
        add(...nodes) { this.children.push(...nodes); }
        remove(node) { this.children = this.children.filter((known) => known !== node); }
        traverse(visit) { visit(this); this.children.forEach((node) => node.traverse(visit)); }
    }
    class InstancedMesh extends Node3D {
        constructor(geometry, material, count) { super(); Object.assign(this, { geometry, material, count, isInstancedMesh: true, instanceMatrix: {}, instanceColor: {}, matrices: [], colors: [] }); }
        setMatrixAt(i, matrix) { this.matrices[i] = matrix.elements.slice(); }
        setColorAt(i, { r, g, b }) { this.colors[i] = [r, g, b]; }
        dispose() {}
    }
    class Plain { constructor(options) { Object.assign(this, options); } dispose() {} }
    return {
        Color, Matrix4, InstancedMesh, Group: Node3D, Mesh: Node3D, BufferGeometry: Geometry, BoxGeometry: Geometry, CylinderGeometry: Geometry,
        InstancedBufferAttribute: BufferAttribute, Float32BufferAttribute: BufferAttribute, MeshStandardMaterial: Plain, MeshBasicMaterial: Plain,
    };
}

function load({ three, now = Date.now } = {}) {
    const definitions = {};
    const byId = new Map();
    const sandbox = {
        console, Date: { now }, Math, JSON, setTimeout() { return 1; }, clearTimeout() {},
        AFRAME: { THREE: three, components: {}, registerComponent(name, definition) { definitions[name] = definition; } },
        document: { createElement: () => element(''), getElementById: (id) => byId.get(id) ?? null, querySelector: () => null, addEventListener() {} },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    const runtime = sandbox.CodeXRCityRuntime;
    const chart = (rows, more = {}) => {
        const component = { ...definitions[runtime.CODE_CITY_COMPONENT], el: element('chart') };
        if (three) { component.el.object3D = new three.Group(); }
        component.data = { ...MAPPING, data: JSON.stringify(rows), from: '', legend_scale: 0.25, scaleGroup: '', ...more };
        component.init();
        component.update({});
        return component;
    };
    return { runtime, pure: runtime.__testing, chart, byId, definitions, sandbox };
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

// -- A change of the data (#1574) --------------------------------------------------

const inside = (at, box) => Math.abs(at.x) + at.w / 2 <= box.width / 2 + 1e-9 && Math.abs(at.z) + at.d / 2 <= box.depth / 2 + 1e-9;
const moments = Array.from({ length: 101 }, (_, i) => i / 100);

test('every moment of a change is between the two plans: nothing leaves the table or jumps', () => {
    const { runtime } = load();
    const from = { x: -1.8, z: 1.3, w: 0.3, d: 0.3, y: 0.03, h: 0.5 };
    const to = { x: 1.7, z: -1.2, w: 0.5, d: 0.6, y: 0.06, h: 0.2 };
    let before = runtime.transitionAt(from, to, 0);
    assert.deepEqual(plain(before), from);
    for (const t of moments) {
        const at = runtime.transitionAt(from, to, t);
        assert.ok(inside(at, BOX), `inside at ${t}`);
        assert.ok(at.h > 0 && at.h <= from.h + 1e-9, 'never taller than the taller of the two');
        assert.ok(Math.hypot(at.x - before.x, at.z - before.z) < 0.15 && Math.abs(at.h - before.h) < 0.05, `no jump at ${t}`);
        before = at;
    }
    const end = runtime.transitionAt(from, to, 1);
    Object.keys(to).forEach((key) => assert.ok(Math.abs(end[key] - to[key]) < 1e-9, key));
});

test('what goes sinks, what is new rises, and what crosses the city goes low', () => {
    const { runtime } = load();
    const place = { x: 0, z: 0, w: 0.2, d: 0.2, y: 0, h: 0.4 };
    const heights = (from, to, ground) => moments.map((t) => runtime.transitionAt(from, to, t, ground).h);
    const gone = heights(place, null);
    const born = heights(null, place);
    assert.ok(gone[0] === 0.4 && gone[40] === 0 && gone.every((h, i) => !i || h <= gone[i - 1]));
    assert.ok(born[50] === 0 && Math.abs(born[100] - 0.4) < 1e-9 && born.every((h, i) => !i || h >= born[i - 1]));
    const low = (x, ground) => Math.min(...heights(place, { ...place, x }, ground));
    assert.ok(Math.abs(low(0.05) - 0.4) < 1e-9, 'a small move keeps its height');
    assert.ok(low(1.5) < 0.1);
    assert.ok(Math.abs(low(1.5, true) - 0.4) < 1e-9, 'a terrace never goes low');
});

test('what stands on a terrace stays on it while both move', () => {
    const { runtime } = load();
    const plates = [{ x: -1, z: 0, w: 0.8, d: 0.6, y: 0, h: 0.03 }, { x: 0.9, z: 0.4, w: 1, d: 0.9, y: 0, h: 0.03 }];
    const houses = [{ x: -0.7, z: 0.2, w: 0.2, d: 0.2, y: 0.03, h: 0.3 }, { x: 0.5, z: 0.1, w: 0.2, d: 0.2, y: 0.03, h: 0.5 }];
    for (const t of moments) {
        const plate = runtime.transitionAt(plates[0], plates[1], t, true);
        const house = runtime.transitionAt(houses[0], houses[1], t);
        assert.ok(Math.abs(house.x - plate.x) + house.w / 2 <= plate.w / 2 + 1e-9);
        assert.ok(Math.abs(house.z - plate.z) + house.d / 2 <= plate.d / 2 + 1e-9);
        assert.ok(Math.abs(house.y - (plate.y + plate.h)) < 1e-9);
    }
});

/** A chart drawn with `rows`, a clock to move, and what is on screen by file name. */
function living(rows) {
    const clock = { now: 0 };
    const loaded = load({ three: smallThree(), now: () => clock.now });
    const city = loaded.chart(rows);
    const at = (ms) => { clock.now = ms; city.tick(ms); };
    const on = (name) => {
        const lot = city.lots.concat(city.leaving).find((entry) => entry.id.endsWith(name));
        const [w, , , , , h, , , , , d, , x, y, z] = city.city.buildings.matrices[lot.building];
        return { x, z, y, w, d, h, color: city.city.buildings.colors[lot.building] };
    };
    return { ...loaded, city, at, on };
}

const before = tree(folder('src', file('src', 'a.ts', 100, 5), file('src', 'b.ts', 60, 9)), folder('old', file('old', 'gone.ts', 50, 4)), file('.', 'main.ts', 30, 2));
const after = tree(folder('src', file('src', 'a.ts', 180, 9), file('src', 'b.ts', 60, 9)), folder('new', file('new', 'born.ts', 50, 4)), file('.', 'main.ts', 30, 2));

test('a change of the data goes from what is on screen to the new city, all of it inside the table', () => {
    const { city, at, on } = living(before);
    assert.equal(city.animation, false, 'the first city stands at once');
    const start = ['a.ts', 'gone.ts'].map(on);
    city.processData(after);
    assert.equal(city.animation, true);
    assert.deepEqual(['a.ts', 'gone.ts'].map(on), start, 'the first moment is the city before');
    assert.ok(on('born.ts').h < 0.001);

    const { box, plates, buildings } = city.city;
    for (let ms = 0; ms < city.duration; ms += 50) {
        at(1000 + ms);
        [...plates.matrices.slice(1), ...buildings.matrices].forEach((m) => {
            assert.ok(Math.abs(m[12]) + m[0] / 2 <= box.width / 2 + 1e-6 && Math.abs(m[14]) + m[10] / 2 <= box.depth / 2 + 1e-6, `inside at ${ms} ms`);
        });
    }
    at(1000 + city.duration);
    assert.equal(city.animation, false);
    assert.ok(on('gone.ts').h < 0.001 && on('born.ts').h > 0.02);
    assert.ok(!city.boxes.has('boat-old/gone.ts'), 'what is on its way out answers to nobody');
});

test('a change in the middle of another starts from where everything is', () => {
    const { city, at, on } = living(before);
    city.processData(after);
    at(1000);
    at(2000);
    const names = ['a.ts', 'b.ts', 'main.ts'];
    const half = names.map(on);
    city.processData(before);
    names.map(on).forEach((now, i) => ['x', 'y', 'z', 'w', 'd', 'h'].forEach((key) => assert.ok(Math.abs(now[key] - half[i][key]) < 1e-9, `${names[i]} ${key}`)));
    at(3000);
    at(3000 + city.duration);
    assert.equal(city.animation, false);
    assert.ok(on('gone.ts').h > 0.02, 'a file that comes back stands again');
});

test('the building whose numbers changed lights up, unless they all changed; the same data moves nothing', () => {
    const { city, at, on } = living(before);
    city.processData(JSON.parse(JSON.stringify(before)));
    assert.equal(city.animation, false);
    city.processData(after);
    assert.deepEqual(plain(city.lots.filter((lot) => lot.changed).map((lot) => lot.id)), ['boat-src/a.ts']);
    const dark = on('a.ts').color[2];
    at(1000);
    at(1000 + city.duration * 0.2);
    assert.ok(on('a.ts').color[2] > dark + 0.3);

    const many = (lines) => tree(...Array.from({ length: 10 }, (_, i) => file('.', `f${i}.ts`, lines + i, 1)));
    const all = living(many(10));
    all.city.processData(many(20));
    assert.equal(all.city.lots.filter((lot) => lot.changed).length, 0);
});

test('with less motion asked for, the new city stands at once', () => {
    const { city, on, sandbox } = living(before);
    sandbox.CodeXRCommonRuntime.setHostReducedMotion(true);
    city.processData(after);
    assert.equal(city.animation, false);
    assert.ok(on('gone.ts').h < 0.001 && on('born.ts').h > 0.02);
});

// -- Two cities on one table (#1578) --------------------------------------------------

/** A project like the ones that left most of a half empty: two big folders, many files. */
function project(files) {
    let seed = 11;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    return Array.from({ length: files }, (_, i) => ({
        path: `${i % 2 ? 'src' : 'test'}/m${i % 5}${i % 3 ? `/p${i % 7}` : ''}/f${i}.java`, weight: Math.ceil(5 + 600 * next() ** 3),
    }));
}

const reach = (rects, at, size) => Math.max(...rects.map((r) => r[at] + r[size] / 2)) - Math.min(...rects.map((r) => r[at] - r[size] / 2));
const overlap = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 1e-6 && Math.abs(a.z - b.z) < (a.d + b.d) / 2 - 1e-6;

test('a filled plan reaches the edges of its box, and nothing overlaps or leaves its folder', () => {
    const { sandbox } = load();
    const box = { width: 2.54, depth: 3.02 };
    for (const count of [1, 7, 60, 350]) {
        const layout = sandbox.CodeXRCityLayout.layoutCity(project(count), [], box, false, true);
        const files = [...layout.files].map(([name, rect]) => ({ name, ...rect }));
        const all = [...files, ...layout.districts];
        assert.ok(all.every((rect) => inside(rect, box)), `inside with ${count}`);
        if (count > 7) { assert.ok(reach(all, 'x', 'w') > box.width * 0.95 && reach(all, 'z', 'd') > box.depth * 0.95, `edges with ${count}`); }
        files.forEach((one, i) => files.slice(i + 1).forEach((other) => assert.ok(!overlap(one, other), `${one.name} and ${other.name}`)));
        layout.districts.forEach((district) => files.filter((one) => one.name.startsWith(district.path + '/')).forEach((one) => {
            assert.ok(Math.abs(one.x - district.x) + one.w / 2 <= district.w / 2 + 1e-6 && Math.abs(one.z - district.z) + one.d / 2 <= district.d / 2 + 1e-6, one.name);
        }));
    }
});

test('a much smaller version takes its whole side too, with its buildings at the scale of the other', () => {
    const { chart } = load({ three: smallThree() });
    const rows = (files) => tree(...files.map(({ path: name, weight }) => file('.', name.replace(/\//g, '-'), weight, 1)));
    const files = project(200);
    const small = chart(rows(files.slice(0, 20)), { scaleGroup: 'comparison' });
    const large = chart(rows(files), { scaleGroup: 'comparison' });
    for (const city of [small, large]) {
        assert.ok(reach(city.city.files, 'x', 'w') > city.city.box.width * 0.8 && reach(city.city.files, 'z', 'd') > city.city.box.depth * 0.8);
    }
    small.figures.filter((figure) => !figure.children).forEach((figure) => {
        const twin = large.boxes.get(figure.id).babiaFigure;
        assert.ok(Math.abs(figure.width * figure.depth / (twin.width * twin.depth) - 1) < 1e-6 && figure.height === twin.height, figure.name);
    });
});
