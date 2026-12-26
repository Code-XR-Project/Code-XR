/**
 * #333 drill-down, the scene runtime (templates/components/codexr/drill-down):
 * what a picked Babia element stands for, how the crumbs fit the bar, the
 * status line, the inspector's actions and the messages they send. The
 * server side is test/analysis/drillDownCore.test.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const source = readAssembledRuntime('drill-down', 'drillDownRuntime.js');

/** The runtime without a document: nothing mounts, the pure parts and the API are there. */
function loadRuntime({ mode = 'single', client, mappingUi, timers, document } = {}) {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: timers ? timers.set : () => 0,
        clearTimeout: timers ? timers.clear : () => {},
        CodeXRAnalysisModeRuntime: { getState: () => ({ mode: typeof mode === 'function' ? mode() : mode }) },
        CodeXRCollaborationRuntime: client ? { getClient: () => client } : undefined,
        CodeXRMappingUiRuntime: mappingUi,
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(source, sandbox, { filename: 'drillDownRuntime.js' });
    // Given after loading, so nothing auto-mounts: the cards only need a scene to append to.
    if (document) { sandbox.document = document; }
    return sandbox.CodeXRDrillDownRuntime;
}

const ROOT = '/home/ana/proj';

test('a directory building is a file, a district a folder, and the drilled tree namespace is stripped', () => {
    const { __testing: t } = loadRuntime();
    const context = { viewKind: 'directory', rootPath: ROOT };

    const file = t.targetFromRaw({ filePath: `${ROOT}/src/a.ts`, fileName: 'a.ts' }, context);
    assert.equal(file.type, 'file');
    assert.equal(file.relativePath, 'src/a.ts');
    assert.equal(file.folderPath, `${ROOT}/src`);
    assert.equal(file.folderRelativePath, 'src');
    assert.equal(file.inside, true);

    const district = t.targetFromRaw({ uid: 'drill-down:home/ana/proj/src/util', name: 'util', children: [] }, context);
    assert.equal(district.type, 'folder');
    assert.equal(district.path, `${ROOT}/src/util`);
    assert.equal(district.relativePath, 'src/util');

    const outside = t.targetFromRaw({ filePath: '/elsewhere/x.ts' }, context);
    assert.equal(outside.inside, false);
    assert.equal(t.targetFromRaw({ nothing: true }, context), null);
    assert.equal(t.targetFromRaw(null, context), null);
});

test('a drilled folder resolves its relative district uids from the folder it shows', () => {
    const { __testing: t } = loadRuntime();
    // Drilled into ROOT/src: the tree path is `src/<path>`, hanging from ROOT.
    const context = { viewKind: 'directory', rootPath: ROOT, treeBase: ROOT };
    assert.equal(t.targetFromRaw({ uid: 'drill-down:src/util/net', name: 'net', children: [] }, context).relativePath, 'src/util/net');
    assert.equal(t.targetFromRaw({ uid: 'drill-down:src', name: 'src', children: [] }, context).relativePath, 'src', 'the top district is the folder itself');
});

test('in a file analysis, a building is a function with its line and the district is the file', () => {
    const { __testing: t } = loadRuntime();
    const context = { viewKind: 'file', rootPath: ROOT, currentPath: `${ROOT}/src/a.ts` };
    const fn = t.targetFromRaw({ functionName: 'run', filePath: `${ROOT}/src/a.ts`, lineStart: 12, lineEnd: 30 }, context);
    assert.equal(fn.type, 'function');
    assert.equal(fn.line, 12);
    assert.equal(fn.folderRelativePath, 'src');
    const district = t.targetFromRaw({ uid: 'a.ts', name: 'a.ts', children: [] }, context);
    assert.equal(district.type, 'file');
    assert.equal(district.relativePath, 'src/a.ts');
});

test('paths are normalised the way Babia writes them, and compared without case', () => {
    const { __testing: t } = loadRuntime();
    assert.equal(t.normalizePath('C:\\Proj\\src\\'), '/Proj/src');
    assert.equal(t.normalizePath('a//b/'), '/a/b');
    assert.equal(t.relativeTo('/Proj', '/proj/Src/A.ts'), 'Src/A.ts');
    assert.equal(t.relativeTo('/proj', '/project/a.ts'), null, 'a sibling with the same prefix is outside');
    assert.equal(t.parentPath('/a'), '/');
});

test('the crumbs keep the root and the current target, collapsing the middle into one jump', () => {
    const { __testing: t } = loadRuntime();
    const crumbs = ['proj', 'src', 'core', 'server', 'analysis', 'collaboration', 'drillDownHostWiring.ts'].map((label, index, all) => ({
        label,
        relativePath: all.slice(1, index + 1).join('/'),
        kind: index === all.length - 1 ? 'file' : 'directory',
    }));
    const short = t.layoutCrumbs(crumbs.slice(0, 3), 10);
    assert.equal(short.length, 3, 'crumbs that fit are left alone');
    const laid = t.layoutCrumbs(crumbs, 3.55, 0.16);
    assert.equal(laid[0].label, 'proj');
    assert.equal(laid[1].ellipsis, true);
    assert.equal(laid.at(-1).relativePath, crumbs.at(-1).relativePath);
    const width = laid.reduce((sum, c) => sum + t.crumbWidth(c.ellipsis ? '...' : c.label) + 0.16, -0.16);
    assert.ok(width <= 3.55 + 1e-9, `the crumbs fit the bar (${width.toFixed(2)} m)`);
    const hidden = crumbs.slice(1, crumbs.length - (laid.length - 2));
    assert.equal(laid[1].relativePath, hidden.at(-1).relativePath, 'the ellipsis jumps to the deepest hidden ancestor');
});

test('the crumbs use the whole bar: a trail that fits is not collapsed (night 11-dic)', () => {
    const { __testing: t } = loadRuntime();
    const barRight = t.BAR.width / 2 - t.BAR.padding;
    assert.ok(Math.abs(t.crumbsStartX() + t.crumbsMaxWidth() - barRight) < 1e-9, 'the crumbs room ends at the padded right edge');
    // proj > src > core > util > main.ts needs 3.51 m: it collapsed at the old 3.4 m limit with 0.18 m of the bar unused.
    const crumbs = ['proj', 'src', 'core', 'util', 'main.ts'].map((label, index, all) => ({
        label, relativePath: all.slice(1, index + 1).join('/'), kind: index === all.length - 1 ? 'file' : 'directory',
    }));
    const width = crumbs.reduce((sum, c) => sum + t.crumbWidth(c.label) + t.CRUMB_GAP, -t.CRUMB_GAP);
    assert.ok(width > 3.4 && width <= t.crumbsMaxWidth(), `the trail (${width.toFixed(2)} m) fits the bar (${t.crumbsMaxWidth().toFixed(2)} m)`);
    const laid = t.layoutCrumbs(crumbs, t.crumbsMaxWidth(), t.CRUMB_GAP);
    assert.deepEqual(laid.map((c) => c.label), ['proj', 'src', 'core', 'util', 'main.ts'], 'every crumb shows');
    // A longer trail still collapses and still ends inside the bar.
    const long = crumbs.concat([{ label: 'aVeryLongFunctionName', relativePath: 'x', kind: 'file' }]);
    const laidLong = t.layoutCrumbs(long, t.crumbsMaxWidth(), t.CRUMB_GAP);
    assert.equal(laidLong[1].ellipsis, true);
    const longWidth = laidLong.reduce((sum, c) => sum + t.crumbWidth(c.ellipsis ? '...' : c.label) + t.CRUMB_GAP, -t.CRUMB_GAP);
    assert.ok(t.crumbsStartX() + longWidth <= barRight + 1e-9, 'the collapsed trail ends inside the bar');
});

test('the status line tells reuse from analysis', () => {
    const { __testing: t } = loadRuntime();
    assert.equal(t.describeReady({ rowCount: 12, analyzedCount: 2, reusedCount: 10, target: { kind: 'directory' } }), '12 files: 10 reused, 2 analysed.');
    assert.equal(t.describeReady({ rowCount: 3, analyzedCount: 0, reusedCount: 3, target: { kind: 'directory' } }), '3 files: all up to date, nothing analysed.');
    assert.equal(t.describeReady({ rowCount: 1, analyzedCount: 0, target: { kind: 'file' } }), '1 function: up to date, nothing analysed.');
    assert.equal(t.formatElapsed(1234), '1.2 s');
    assert.equal(t.formatElapsed(42000), '42 s');
});

test('a shared entity is normalised defensively', () => {
    const { __testing: t } = loadRuntime();
    assert.equal(t.normalizeEntity(null), null);
    const entity = t.normalizeEntity({ status: 'ready', revision: '3', target: { kind: 'weird', relativePath: 'src' }, datasetUrl: '', mapping: 'x' });
    assert.equal(entity.revision, 3);
    assert.equal(entity.target.kind, 'directory');
    assert.equal(entity.datasetUrl, null);
    assert.deepEqual({ ...entity.mapping }, {});
    assert.equal(entity.atHome, true);
    assert.equal(entity.chartId, 'boats');
});

test('the inspector offers Analyze file and Analyze folder, and refuses targets outside the root', () => {
    const sent = [];
    const runtime = loadRuntime({ client: { sendMessage: (type, payload) => { sent.push([type, payload]); return true; } } });
    const t = runtime.__testing;
    runtime.applySharedState({ status: 'ready', revision: 1, rootLabel: 'proj', rootPath: ROOT, atHome: true, target: { kind: 'directory', relativePath: '' } });

    const file = t.targetFromRaw({ filePath: `${ROOT}/src/a.ts` }, { viewKind: 'directory', rootPath: ROOT });
    const { actions, note } = t.cardActions(file);
    assert.equal(note, '');
    assert.deepEqual(JSON.parse(JSON.stringify(actions.map((a) => [a.label, a.enabled]))), [['Analyze file', true], ['Analyze folder', true]]);
    actions[0].run();
    actions[1].run();
    assert.deepEqual(sent.map(([type, payload]) => [type, payload.kind, payload.path]), [
        ['drilldown-open', 'file', `${ROOT}/src/a.ts`],
        ['drilldown-open', 'directory', `${ROOT}/src`],
    ]);

    const outside = t.targetFromRaw({ filePath: '/elsewhere/x.ts' }, { viewKind: 'directory', rootPath: ROOT });
    const refused = t.cardActions(outside);
    assert.ok(refused.actions.every((a) => !a.enabled));
    assert.equal(refused.note, 'Outside proj');
});

test('the public API sends the navigation messages, and an exported copy explains why it cannot', () => {
    const sent = [];
    const runtime = loadRuntime({ client: { sendMessage: (type, payload) => { sent.push([type, payload]); return true; } } });
    runtime.back();
    runtime.forward();
    runtime.home();
    runtime.goto('src', 'directory');
    assert.deepEqual(sent.map(([type]) => type), ['drilldown-back', 'drilldown-forward', 'drilldown-home', 'drilldown-goto']);
    assert.deepEqual({ ...sent[3][1] }, { relativePath: 'src', kind: 'directory' });

    const offline = loadRuntime({ client: { sendMessage: () => true, isOfflineExport: () => true } });
    assert.equal(offline.back(), false);
    assert.match(offline.getState().lastError, /exported copy/);
});

test('the card lists a building\'s three metrics from the chart\'s own mapping, and none for a district', () => {
    const { __testing: t } = loadRuntime();
    const chart = { getAttribute: (name) => (name === 'babia-boats' ? { height: 'totalLines', area: 'functionCount', color: 'cyclomaticComplexityNumber' } : null) };
    const lines = t.chartMetrics(chart, { totalLines: 500, functionCount: 23, cyclomaticComplexityNumber: 5.0833 });
    assert.deepEqual([...lines], ['totalLines (height): 500', 'functionCount (area): 23', 'cyclomaticComplexityNumber (color): 5.08']);
    assert.deepEqual([...t.chartMetrics(chart, { uid: 'src', children: [] })], []);
    assert.deepEqual([...t.chartMetrics(chart, { totalLines: 3 })], ['totalLines (height): 3'], 'a metric the row lacks is left out');
    assert.deepEqual([...t.chartMetrics({ getAttribute: () => null }, { totalLines: 3 })], [], 'not a boats chart');
});

function babiaLegend() {
    const attributes = { 'babia-lookat': '[camera]' };
    return {
        nodeType: 1, tagName: 'A-PLANE', attributes,
        hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attributes, name),
        setAttribute(name, value) { attributes[name] = value; },
    };
}

/** A chart element whose babia-boats data answers getAttribute like A-Frame's (an object once loaded). */
function boatsChart(id, data) {
    const calls = [];
    return {
        nodeType: 1, id, parentNode: null, calls,
        getAttribute: (name) => (name === 'babia-boats' ? data : null),
        setAttribute(name, prop, value) { calls.push([name, prop, value]); if (typeof data === 'object') { data[prop] = value; } },
    };
}

test('babia-boats has no legend switch: the cards\' views set legend_scale to 0, and leaving them gives it back', () => {
    let mode = 'single';
    const classic = boatsChart('chart', { legend_scale: 0.25 });
    const drilled = boatsChart('codexrDrillDownChart', { legend_scale: 0 });
    const other = boatsChart('someoneElse', { legend_scale: 0.25 });
    const charts = { chart: classic, codexrDrillDownChart: drilled, someoneElse: other };
    const document = { getElementById: (id) => charts[id] || null, querySelector: () => null };
    const { __testing: t } = loadRuntime({ document, mode: () => mode });

    assert.equal(t.syncBabiaLegends(), 1, 'the classic chart is muted; the drilled one was built muted');
    assert.deepEqual(classic.calls, [['babia-boats', 'legend_scale', 0]]);
    assert.equal(t.syncBabiaLegends(), 0, 'already muted: no second update (each one redraws the chart)');
    assert.equal(other.calls.length, 0, 'another component\'s chart is left alone');

    mode = 'project-evolution';
    assert.equal(t.syncBabiaLegends(), 1, 'the classic chart gets its own scale back');
    assert.deepEqual(classic.calls.at(-1), ['babia-boats', 'legend_scale', 0.25]);
    assert.equal(drilled.calls.length, 0, 'a scale we did not change is not ours to restore');
});

/** A babia-boats component whose interactions pin like Babia's (alreadyActive) and drop on request. */
function boatsWithPins(chart, ids) {
    const boxes = new Map(ids.map((id) => [id, { id, alreadyActive: true }]));
    const dropped = [];
    chart.components = { 'babia-boats': { boxes, interactions: { drop(el) { el.alreadyActive = false; dropped.push(el.id); }, update() {} } } };
    return dropped;
}

test('Babia\'s own pins never outlive the muted views: a click drops them, and so does giving the scale back', () => {
    let mode = 'single';
    const classic = boatsChart('chart', { legend_scale: 0.25 });
    const dropped = boatsWithPins(classic, ['boat-a.py']);
    const document = { getElementById: (id) => (id === 'chart' ? classic : null), querySelector: () => null };
    const { __testing: t } = loadRuntime({ document, mode: () => mode });

    assert.equal(t.syncBabiaLegends(), 1);
    assert.deepEqual(dropped, ['boat-a.py'], 'muting drops what Babia had pinned');

    // A click while muted: Babia pins its invisible legend before our handler runs.
    classic.components['babia-boats'].boxes.get('boat-a.py').alreadyActive = true;
    t.handleSceneClick({ target: null });
    assert.deepEqual(dropped, ['boat-a.py', 'boat-a.py'], 'the card is the pin: Babia\'s goes at once');

    // One slipped through (pinned between two syncs): leaving must not reveal it.
    classic.components['babia-boats'].boxes.get('boat-a.py').alreadyActive = true;
    mode = 'selection';
    assert.equal(t.syncBabiaLegends(), 1, 'the scale comes back');
    assert.deepEqual(dropped.length, 3, 'but the unseen pin was dropped first, so nothing floats over the table');
    assert.equal(t.dropBabiaPins({}), 0, 'a chart without Babia interactions is left alone');
});

test('a chart still carrying its declarative string is muted too', () => {
    const classic = boatsChart('chart', 'from: tree;\nlegend_scale: 0.25;\nheight: totalLines');
    const document = { getElementById: (id) => (id === 'chart' ? classic : null), querySelector: () => null };
    const { __testing: t } = loadRuntime({ document });
    assert.equal(t.syncBabiaLegends(), 1);
    assert.deepEqual(classic.calls, [['babia-boats', 'legend_scale', 0]]);
});

/** Timers the test fires by hand: `fire()` runs the newest one still pending. */
function manualTimers() {
    const pending = new Map();
    let next = 0;
    return {
        pending,
        set: (fn, ms) => { next += 1; pending.set(next, { fn, ms }); return next; },
        clear: (id) => { pending.delete(id); },
        last: () => [...pending.values()].at(-1),
        fire() {
            const [id, timer] = [...pending.entries()].at(-1);
            pending.delete(id);
            timer.fn();
            return timer.ms;
        },
    };
}

/** Just enough of a document for the cards: elements that nest, listen and carry attributes. */
function fakeDocument() {
    const make = (tag) => ({
        tagName: tag.toUpperCase(), nodeType: 1, attributes: {}, children: [], parentNode: null, listeners: {},
        classList: { add() {}, remove() {} },
        setAttribute(name, value) { this.attributes[name] = value; },
        getAttribute(name) { return this.attributes[name]; },
        hasAttribute(name) { return name in this.attributes; },
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        removeChild(child) { this.children = this.children.filter((node) => node !== child); child.parentNode = null; return child; },
        contains(node) { for (let at = node; at; at = at.parentNode) { if (at === this) { return true; } } return false; },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        removeEventListener() {},
    });
    const scene = make('a-scene');
    const find = (node, role) => [node, ...node.children.flatMap((child) => find(child, role))].filter((el) => el.attributes?.['data-codexr-role'] === role);
    return {
        scene,
        find: (role) => find(scene, role),
        document: { createElement: make, querySelector: (selector) => (selector === 'a-scene' ? scene : null), getElementById: () => null },
    };
}

function chartWithBuildings(names) {
    const chart = { nodeType: 1, id: 'chart', parentNode: null };
    const buildings = names.map((name) => ({ nodeType: 1, id: '', parentNode: chart, legend: babiaLegend(), babiaRawData: { filePath: `${ROOT}/src/${name}`, fileName: name } }));
    return { chart, buildings };
}

test('resting the pointer previews a building after a moment; leaving first opens nothing', () => {
    const timers = manualTimers();
    const dom = fakeDocument();
    const { __testing: t } = loadRuntime({ timers, document: dom.document });
    const { buildings: [a] } = chartWithBuildings(['a.ts']);

    t.handleSceneHover({ target: a });
    assert.equal(timers.last().ms, t.HOVER.open, 'the preview waits for the pointer to rest');
    t.handleSceneLeave({ target: a });
    assert.equal(timers.pending.size, 0, 'leaving before then cancels it');
    assert.equal(dom.find('drill-down preview').length, 0);

    t.handleSceneHover({ target: { nodeType: 1, id: '', parentNode: null } });
    assert.equal(timers.pending.size, 0, 'outside a chart nothing is scheduled');
});

test('a preview carries no buttons and goes as soon as the pointer leaves; sliding to a neighbour swaps it', () => {
    const timers = manualTimers();
    const dom = fakeDocument();
    const runtime = loadRuntime({ timers, document: dom.document });
    const t = runtime.__testing;
    const { buildings: [a, b] } = chartWithBuildings(['a.ts', 'b.ts']);

    t.handleSceneHover({ target: a });
    timers.fire();
    const [preview] = dom.find('drill-down preview');
    assert.ok(preview, 'the preview is up');
    assert.equal(dom.find('drill-down close').length, 0, 'no X: nothing on a preview to aim at');
    assert.equal(dom.find('drill-down hint').length, 1, 'it says a click pins it');
    assert.equal(runtime.getState().preview.path, `${ROOT}/src/a.ts`);

    t.handleSceneLeave({ target: a });
    assert.equal(timers.last().ms, t.HOVER.close);
    assert.ok(t.HOVER.close <= 120, 'gone promptly, not after a long linger');
    timers.fire();
    assert.equal(dom.find('drill-down preview').length, 0, 'gone once the pointer left');

    t.handleSceneHover({ target: a });
    timers.fire();
    t.handleSceneLeave({ target: a });
    t.handleSceneHover({ target: b });
    assert.equal(timers.pending.size, 1, 'entering the neighbour cancels the close');
    assert.equal(timers.last().ms, t.HOVER.swap, 'and swaps quicker than a first open');
    timers.fire();
    const previews = dom.find('drill-down preview');
    assert.equal(previews.length, 1, 'one preview at a time');
    assert.equal(previews[0].attributes['data-codexr-card-key'], `file:${ROOT}/src/b.ts:`);
});

test('a click pins a card; several stay pinned, a second click or the X closes one, the oldest gives way past the cap', () => {
    const timers = manualTimers();
    const dom = fakeDocument();
    const runtime = loadRuntime({ timers, document: dom.document });
    const t = runtime.__testing;
    const names = Array.from({ length: t.HOVER.maxPinned + 1 }, (_, index) => `f${index}.ts`);
    const { buildings } = chartWithBuildings(names);
    const [a, b] = buildings;

    t.handleSceneHover({ target: a });
    timers.fire();
    t.handleSceneClick({ target: a });
    assert.equal(dom.find('drill-down preview').length, 0, 'the click turns the preview into a pinned card');
    t.handleSceneClick({ target: b });
    assert.equal(dom.find('drill-down inspector').length, 2, 'two cards pinned at once');
    assert.equal(dom.find('drill-down close').length, 2, 'each with its own X');
    assert.deepEqual([...runtime.getState().cards].map((card) => card.path), [`${ROOT}/src/f0.ts`, `${ROOT}/src/f1.ts`]);

    t.handleSceneHover({ target: a });
    assert.equal(timers.pending.size, 0, 'no preview over a pinned building');

    t.handleSceneClick({ target: a });
    assert.equal(dom.find('drill-down inspector').length, 1, 'a second click unpins it');

    const [close] = dom.find('drill-down close');
    close.listeners.click[0]({ stopPropagation() {} });
    assert.equal(dom.find('drill-down inspector').length, 0, 'the X closes its own card');

    buildings.forEach((building) => t.handleSceneClick({ target: building }));
    assert.equal(dom.find('drill-down inspector').length, t.HOVER.maxPinned, 'capped');
    assert.equal(runtime.getState().cards[0].path, `${ROOT}/src/f1.ts`, 'the oldest went');

    t.handleSceneHover({ target: { nodeType: 1, id: '', parentNode: null } });
    runtime.closeCard();
    assert.equal(dom.find('drill-down inspector').length + dom.find('drill-down preview').length, 0, 'the table changing closes every card');
});

test('a pinned card clears its pinned neighbours: beside them first, above them once the row is full', () => {
    const { __testing: t } = loadRuntime();
    const ahead = { x: 0, z: -1 };
    t.refs.pinned = [{ at: { x: 0, y: 2, z: 0 }, height: 1 }];
    const beside = t.freeSpot({ x: 0.5, y: 2, z: 0 }, 1, ahead);
    assert.equal(beside.y, 2, 'kept at the same height');
    assert.ok(Math.abs(beside.x - 0) >= 2.2 * 0.95, 'moved sideways, as the viewer sees it');
    assert.deepEqual({ ...t.freeSpot({ x: 9, y: 2, z: 0 }, 1, ahead) }, { x: 9, y: 2, z: 0 }, 'far away it keeps its place');

    const step = 2.2 + 0.12;
    t.refs.pinned = [-2, -1, 0, 1, 2].map((slot) => ({ at: { x: slot * step, y: 2, z: 0 }, height: 1 }));
    const above = t.freeSpot({ x: 0, y: 2, z: 0 }, 1, ahead);
    assert.ok(above.y >= 3, 'the row is full: it goes above');
    t.refs.pinned = [];
    assert.ok(t.cardLayout(3, true, false).height < t.cardLayout(3, true, true).height, 'a preview, without buttons, is shorter');
});

test('a card faces the viewer: the yaw points from the card to the camera', () => {
    const { __testing: t } = loadRuntime();
    const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ~ ${expected}`);
    near(t.faceYaw({ x: 0, z: 0 }, { x: 0, z: 5 }), 0);
    near(t.faceYaw({ x: 0, z: 0 }, { x: 5, z: 0 }), Math.PI / 2);
    near(t.faceYaw({ x: 1, z: 1 }, { x: 1, z: -4 }), Math.PI);
});

test('the controller drives the drilled chart, switching to the file schema the server sends for the functions of a file', () => {
    const entity = (kind, controllerSchema = null) => ({ target: { kind, relativePath: 'src' }, homeKind: 'directory', chartId: 'boats', mapping: { height: 'nloc' }, controllerSchema });
    const plain = (value) => JSON.parse(JSON.stringify(value));
    const fileSchema = { chartId: 'boats', targetType: 'file', dimensions: [{ id: 'height' }], availableCharts: [], dimensionsByChart: {}, defaultMappingsByChart: {} };

    const alone = loadRuntime().__testing;
    assert.deepEqual(plain(alone.drillChartSpec(entity('directory'))), { chartId: 'boats', mapping: { height: 'nloc' }, controllerDriven: false }, 'no controller in the page');

    const controller = { chartId: 'bars', lastKnownGoodMapping: { height: 'totalLines', x_axis: 'fileName' } };
    const t = loadRuntime({ mappingUi: { getState: () => controller } }).__testing;
    assert.deepEqual(plain(t.drillChartSpec(entity('directory'))), { chartId: 'bars', mapping: { height: 'totalLines', x_axis: 'fileName' }, controllerDriven: true }, 'a folder of a project');
    assert.equal(t.controllerSchemaFor(entity('directory', fileSchema)), null, 'same kind: the controller keeps its own schema');
    assert.equal(t.controllerSchemaFor(entity('file', fileSchema)), fileSchema, 'a file of a project: the file schema');
    assert.equal(plain(t.drillChartSpec(entity('file', fileSchema))).controllerDriven, true, 'the controller drives the functions of a file too');
    assert.deepEqual(plain(t.drillChartSpec(entity('file'))), { chartId: 'boats', mapping: { height: 'nloc' }, controllerDriven: false }, 'an older server without the schema');
});

test('the controller plate names what the table shows: the drilled target, or the session\'s own', () => {
    const { __testing: t } = loadRuntime();
    const entity = {
        target: { kind: 'file', relativePath: 'src/main.js' },
        homeKind: 'directory',
        rootLabel: 'proj',
        crumbs: [{ label: 'proj' }, { label: 'src' }, { label: 'main.js' }],
        homeCrumbs: [{ label: 'proj' }, { label: 'src' }],
    };
    const plain = (value) => JSON.parse(JSON.stringify(value));
    assert.deepEqual(plain(t.tableScope(entity, true)), { label: 'main.js', kind: 'file' });
    assert.deepEqual(plain(t.tableScope(entity, false)), { label: 'src', kind: 'directory' });
    assert.deepEqual(plain(t.tableScope({ ...entity, homeCrumbs: [] }, false)), { label: 'proj', kind: 'directory' }, 'the root label when there is no crumb');
    assert.equal(t.tableScope(null, true), null);
});

test('a shared entity keeps a well-formed controller schema and drops anything else', () => {
    const { __testing: t } = loadRuntime();
    const schema = { chartId: 'boats', dimensions: [] };
    assert.equal(t.normalizeEntity({ controllerSchema: schema }).controllerSchema, schema);
    assert.equal(t.normalizeEntity({ controllerSchema: { dimensions: 'x' } }).controllerSchema, null);
    assert.equal(t.normalizeEntity({}).controllerSchema, null);
});

test('a card cuts long names and paths in the middle, so the end that tells two files apart stays readable', () => {
    const { __testing: t } = loadRuntime();
    const context = { viewKind: 'directory', rootPath: ROOT };
    const name = (i) => `a_really_really_long_file_name_that_goes_on_${i}.spec.ts`;
    const first = t.targetFromRaw({ filePath: `${ROOT}/src/very_long_directory_name_for_the_feature_module/sub/${name(3)}`, fileName: name(3) }, context);
    const second = t.targetFromRaw({ filePath: `${ROOT}/src/very_long_directory_name_for_the_feature_module/sub/${name(6)}`, fileName: name(6) }, context);
    assert.notEqual(t.cardTitle(first), t.cardTitle(second), 'two long names stay distinct');
    assert.match(t.cardTitle(first), /\.\.\..*_3\.spec\.ts$/);
    assert.ok(t.cardTitle(first).length <= 'File: '.length + 30);
    assert.match(t.cardSubtitle(first), /_3\.spec\.ts$/, 'the path line ends on the file name');
    assert.ok(t.cardSubtitle(first).length <= 44);
    assert.equal(t.compactMiddle('short.ts', 30), 'short.ts');
});

test('the bar waits for the scene to load: an entity that arrives earlier draws nothing until `loaded`', () => {
    // A-Frame has no systems before the scene loads: a plane appended then
    // throws in its material update, never loads, and the whole scene hangs.
    const dom = fakeDocument();
    dom.scene.hasLoaded = false;
    const runtime = loadRuntime({ document: dom.document });
    const t = runtime.__testing;
    t.state.initialized = true;
    runtime.applySharedState({ status: 'ready', revision: 1, atHome: true, crumbs: [{ label: 'proj', relativePath: '', kind: 'directory', home: true }], rootLabel: 'proj' });
    assert.equal(dom.find('drill-down breadcrumb bar').length, 0, 'nothing appended to a scene that has not loaded');
    assert.equal((dom.scene.listeners.loaded || []).length, 1, 'one wait for the scene');
    runtime.applySharedState({ status: 'ready', revision: 2, atHome: true, crumbs: [], rootLabel: 'proj' });
    assert.equal((dom.scene.listeners.loaded || []).length, 1, 'a second entity does not stack another wait');

    dom.scene.hasLoaded = true;
    dom.scene.listeners.loaded[0]();
    assert.equal(dom.find('drill-down breadcrumb bar').length, 1, 'drawn once the scene has loaded');
});

/** A chart that answers its own metrics, with buildings that stand in it. */
function liveChart(dom, rows) {
    const chart = dom.document.createElement('a-entity');
    chart.id = 'chart';
    chart.setAttribute('babia-boats', { height: 'totalLines' });
    dom.scene.appendChild(chart);
    dom.document.getElementById = (id) => (id === 'chart' ? chart : null);
    const add = (name, totalLines) => {
        const building = chart.appendChild(Object.assign(dom.document.createElement('a-box'), { id: '', isConnected: true }));
        building.babiaRawData = { filePath: `${ROOT}/src/${name}`, fileName: name, totalLines };
        return building;
    };
    const buildings = rows.map((row) => add(...row));
    return {
        chart, buildings, add,
        remove(building) { chart.removeChild(building); building.isConnected = false; },
    };
}

test('the open cards follow the data: new numbers when the project is analysed again, and none for a file that is gone', () => {
    const timers = manualTimers();
    const dom = fakeDocument();
    const runtime = loadRuntime({ timers, document: dom.document });
    const t = runtime.__testing;
    const { chart, buildings: [a, b, c], add, remove } = liveChart(dom, [['a.ts', 42], ['b.ts', 7], ['c.ts', 5]]);
    runtime.applySharedState({ status: 'ready', revision: 1, rootLabel: 'proj', rootPath: ROOT, atHome: true, target: { kind: 'directory', relativePath: '' } });
    const metrics = (role) => dom.find(role).map((card) => card.children.filter((el) => el.attributes['data-codexr-role'] === 'drill-down metric').map((el) => el.attributes.value ?? el.attributes.text?.value ?? el.attributes.text).join());
    const update = (building, totalLines) => { building.babiaRawData = { ...building.babiaRawData, totalLines }; };
    const settle = () => { if (t.cardsBehind()) { t.refreshCards(); } };

    t.handleSceneClick({ target: a });
    t.handleSceneClick({ target: b });
    t.handleSceneHover({ target: c });
    timers.fire();
    assert.equal(t.cardsBehind(), false);
    const before = dom.find('drill-down inspector');
    settle();
    assert.equal(dom.find('drill-down inspector')[0], before[0], 'nothing changed: the cards are left alone');

    update(a, 29);
    update(c, 6);
    chart.components = { 'babia-boats': { animation: true } };
    assert.equal(t.cardsBehind(), false, 'the buildings are still moving: a card waits to stand on where they end');
    chart.components['babia-boats'].animation = false;
    settle();
    assert.deepEqual(metrics('drill-down inspector').sort(), ['totalLines (height): 29', 'totalLines (height): 7']);
    assert.deepEqual(metrics('drill-down preview'), ['totalLines (height): 6'], 'the one under the pointer too');
    assert.equal(dom.find('drill-down leader').length <= 2, true);

    remove(a);
    settle();
    assert.deepEqual(metrics('drill-down inspector'), ['totalLines (height): 7'], 'its file is gone, and so is its card');
    assert.equal(runtime.getState().cards.length, 1);

    // The chart is built again (another chart setting): empty for a moment, then with other boxes.
    [b, c].forEach(remove);
    settle();
    assert.equal(runtime.getState().cards.length, 1, 'an empty chart is one still being drawn');
    add('b.ts', 8);
    settle();
    assert.deepEqual(metrics('drill-down inspector'), ['totalLines (height): 8']);
    assert.equal(t.cardsBehind(), false);
});

test('the bars of an opened folder wait for the list of its largest rows, and never draw all of them', () => {
    const timers = manualTimers();
    const dom = fakeDocument();
    const live = (rows) => ({ 'babia-queryjson': { notiBuffer: { data: rows } } });
    const list = { id: 'list', components: null };
    const built = [];
    let producer = null;
    const runtime = loadRuntime({ timers, document: dom.document, mappingUi: {
        getState: () => ({ chartId: 'bars' }),
        prepareChartDataSlice: () => (producer?.components ? list : null),
        buildDeclarativeChartEntity: (options) => { built.push(options); return dom.document.createElement('a-entity'); },
    } });
    const t = runtime.__testing;
    t.renderView({ datasetUrl: 'data.json', revision: 1, chartId: 'bars', mapping: { x_axis: 'fileName' }, target: { kind: 'directory', relativePath: 'src' } });
    producer = t.refs.data;
    assert.equal(built.length, 0, 'the rows are not in the page yet');
    timers.fire();
    producer.components = live([{ fileName: 'a' }]);
    timers.fire();
    assert.equal(built.length, 0, 'the list is not live yet');
    list.components = live([{ fileName: 'a' }]);
    timers.fire();
    assert.deepEqual(built.map((options) => options.sourceId), ['list']);
});
