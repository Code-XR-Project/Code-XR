/**
 * #541 (O38): "Show in scene" for an agent turn, scene side. The
 * analysis-table runtime (sceneHighlight.js) matches the host's relative
 * paths to the classic chart's elements or to Agent Flow's buildings and
 * outlines them; Agent Flow (highlightBoxes.js) hands out its buildings and
 * their world boxes. The server side is test/servers/sceneHighlight.test.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const tableSource = readAssembledRuntime('analysis-table', 'analysisTableRuntime.js');
const agentFlowSource = readAssembledRuntime('agent-flow', 'agentFlowRuntime.js');

class FakeElement {
    constructor(tag) {
        this.tagName = tag;
        this.children = [];
        this.attributes = {};
        this.parentNode = null;
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    removeChild(child) { this.children = this.children.filter((entry) => entry !== child); child.parentNode = null; return child; }
    querySelectorAll() {
        const all = [];
        const walk = (node) => node.children.forEach((child) => { all.push(child); walk(child); });
        walk(this);
        return all;
    }
}

class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
}
class Box3 {
    constructor(min, max) { this.min = min; this.max = max; }
    setFromObject(object) { this.min = object.box?.min; this.max = object.box?.max; return this; }
    isEmpty() { return !this.min; }
}

function loadScene({ hostname = '127.0.0.1', mode = 'single', client, agentFlow } = {}) {
    const scene = new FakeElement('a-scene');
    const chart = new FakeElement('a-entity');
    const intervals = [];
    const keyListeners = [];
    const state = { mode };
    const document = {
        createElement: (tag) => new FakeElement(tag),
        getElementById: (id) => (id === 'chart' ? chart : null),
        querySelector: (selector) => (selector === 'a-scene' ? scene : null),
        addEventListener: (type, listener) => { if (type === 'keydown') { keyListeners.push(listener); } },
    };
    const sandbox = {
        console: { log() {}, warn() {}, error() {}, table() {} },
        document,
        location: { hostname },
        CustomEvent: class { constructor(type) { this.type = type; } },
        setTimeout() { return 0; },
        clearTimeout() {},
        setInterval(callback, delay) { intervals.push({ callback, delay, cleared: false }); return intervals.length; },
        clearInterval(id) { if (intervals[id - 1]) { intervals[id - 1].cleared = true; } },
        AFRAME: { components: {}, registerComponent(name, definition) { this.components[name] = definition; }, THREE: { Box3, Vector3 } },
        CodeXRAnalysisModeRuntime: { getState: () => ({ mode: state.mode }) },
        CodeXRCollaborationRuntime: client ? { getClient: () => client } : undefined,
        CodeXRAgentFlowRuntime: agentFlow,
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(tableSource, sandbox, { filename: 'analysisTableRuntime.js' });
    return { sandbox, scene, chart, intervals, keyListeners, state };
}

function element(chart, { label, raw, box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 2, z: 1 } } }) {
    const node = new FakeElement('a-entity');
    if (label) { node.setAttribute('babia-name', label); }
    if (raw) { node.babiaRawData = raw; }
    node.object3D = { box };
    chart.appendChild(node);
    return node;
}

const highlightRoot = (scene) => scene.children.find((child) => child.attributes['data-codexr-role'] === 'scene-highlight');
const items = (scene) => highlightRoot(scene)?.children ?? [];

test('#541 path matching: exact relative path, then case, then an absolute path ending in it, then a unique bare name', () => {
    const { sandbox } = loadScene();
    const { highlightPathMatcher } = sandbox.CodeXRSceneHighlight.__testing;
    const files = [{ path: 'src/app/main.ts', functions: [] }, { path: 'lib/util.ts', functions: [] }, { path: 'test/util.ts', functions: [] }];
    const match = highlightPathMatcher(files);
    assert.equal(match('src/app/main.ts'), files[0]);
    assert.equal(match('./src\\app\\main.ts'), files[0], 'Windows separators and ./');
    assert.equal(match('SRC/App/Main.ts'), files[0], 'case folded');
    assert.equal(match('/home/me/project/src/app/main.ts'), files[0], 'absolute path');
    assert.equal(match('C:\\work\\project\\lib\\util.ts'), files[1], 'Windows absolute path');
    assert.equal(match('/home/me/project/xsrc/app/main.ts'), null, 'only at a folder boundary');
    assert.equal(match('main.ts'), files[0], 'a bare name owned by one file');
    assert.equal(match('util.ts'), null, 'a bare name two files share is ambiguous');
    assert.equal(match('src/other.ts'), null);
    assert.equal(match(''), null);
});

test('#541 function matching: exact, or the same last segment of a qualified name', () => {
    const { highlightFunctionMatches } = loadScene().sandbox.CodeXRSceneHighlight.__testing;
    assert.equal(highlightFunctionMatches(['render'], 'render'), true);
    assert.equal(highlightFunctionMatches(['View.render'], 'render'), true);
    assert.equal(highlightFunctionMatches(['render'], 'Widget::render'), true);
    assert.equal(highlightFunctionMatches(['render'], 'rerender'), false);
    assert.equal(highlightFunctionMatches([], 'render'), false);
});

test('#541 the payload is validated: relative paths, no climbing out, names trimmed', () => {
    const { highlightFilesOf } = loadScene().sandbox.CodeXRSceneHighlight.__testing;
    assert.equal(highlightFilesOf({ action: 'clear' }), null);
    assert.equal(highlightFilesOf({ action: 'set', files: [] }), null);
    assert.equal(highlightFilesOf({ action: 'set', files: [{ path: '../secret' }] }), null);
    const files = highlightFilesOf({ action: 'set', files: [{ path: '.\\src\\a.ts', functions: [' run ', '', 3] }, { path: 'b.ts' }] });
    assert.deepEqual(JSON.parse(JSON.stringify(files)), [{ path: 'src/a.ts', functions: ['run'] }, { path: 'b.ts', functions: [] }]);
});

test('#541 the classic city outlines the edited files and named functions, and clears', () => {
    const { sandbox, scene, chart, intervals } = loadScene();
    element(chart, { raw: { relativePath: 'src/a.ts', fileName: 'a.ts' }, box: { min: { x: 1, y: 0, z: 1 }, max: { x: 2, y: 3, z: 2 } } });
    element(chart, { raw: { relativePath: 'src/b.ts' } });
    element(chart, { raw: { functionName: 'run', filePath: '/work/p/src/c.ts', lineStart: 3 } });
    element(chart, { raw: { functionName: 'other', filePath: '/work/p/src/c.ts' } });
    element(chart, { raw: { uid: 'src', children: [] } });
    element(chart, { label: 'lib/d.ts' });

    const count = sandbox.CodeXRSceneHighlight.apply({ action: 'set', files: [{ path: 'src/a.ts' }, { path: 'src/c.ts', functions: ['run'] }, { path: 'lib/d.ts' }] });
    assert.equal(count, 3);
    const drawn = items(scene);
    assert.deepEqual(drawn.map((item) => item.attributes['data-codexr-role']), ['highlight-file', 'highlight-function', 'highlight-file']);
    assert.equal(drawn[0].attributes.position, '1.5 1.5 1.5', 'centred on the element');
    assert.ok(drawn[0].children.some((child) => child.attributes['data-codexr-role'] === 'highlight-plate'), 'a file gets a roof plate');
    assert.ok(!drawn[1].children.some((child) => child.attributes['data-codexr-role'] === 'highlight-plate'), 'a function only its outline');
    const label = drawn[1].children.find((child) => child.attributes['data-codexr-role'] === 'highlight-label');
    assert.equal(label.attributes.value, 'run');
    const outline = drawn[0].children.find((child) => child.attributes['data-codexr-role'] === 'highlight-outline');
    assert.match(outline.attributes.material, /shader: flat/);
    assert.doesNotMatch(outline.attributes.material, /emissive|glow/);
    assert.deepEqual(JSON.parse(JSON.stringify(sandbox.CodeXRSceneHighlight.getState())), { active: true, mode: 'single', count: 3, files: ['src/a.ts', 'src/c.ts', 'lib/d.ts'] });

    // A second highlight replaces the first.
    assert.equal(sandbox.CodeXRSceneHighlight.apply({ action: 'set', files: [{ path: 'src/b.ts' }] }), 1);
    assert.equal(scene.children.length, 1);
    assert.equal(items(scene).length, 1);
    assert.equal(intervals.filter((entry) => !entry.cleared).length, 1, 'one watch at a time');

    assert.equal(sandbox.CodeXRSceneHighlight.apply({ action: 'clear' }), 0);
    assert.equal(scene.children.length, 0);
    assert.equal(sandbox.CodeXRSceneHighlight.getState().active, false);
    assert.equal(intervals.filter((entry) => !entry.cleared).length, 0);
});

test('#541 other analyses show no highlight; switching away clears it', () => {
    for (const mode of ['dependency-graph', 'historical-compare', 'project-evolution', 'selection']) {
        const { sandbox, scene, chart } = loadScene({ mode });
        element(chart, { raw: { relativePath: 'src/a.ts' } });
        assert.equal(sandbox.CodeXRSceneHighlight.apply({ action: 'set', files: [{ path: 'src/a.ts' }] }), 0, mode);
        assert.equal(scene.children.length, 0);
    }
    const { sandbox, scene, chart, intervals, state } = loadScene();
    element(chart, { raw: { relativePath: 'src/a.ts' } });
    sandbox.CodeXRSceneHighlight.apply({ action: 'set', files: [{ path: 'src/a.ts' }] });
    state.mode = 'dependency-graph';
    intervals.at(-1).callback();
    assert.equal(scene.children.length, 0);
    assert.equal(sandbox.CodeXRSceneHighlight.getState().active, false);
});

test('#541 the watch redraws a city that moved, and Escape in the scene clears', () => {
    const client = { handlers: {}, onMessage(type, handler) { this.handlers[type] = handler; } };
    const { scene, chart, intervals, keyListeners } = loadScene({ client });
    const node = element(chart, { raw: { relativePath: 'src/a.ts' } });
    client.handlers['highlight-in-scene']({ payload: { action: 'set', files: [{ path: 'src/a.ts' }] } });
    assert.equal(items(scene)[0].attributes.position, '0.5 1 0.5');
    node.object3D.box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 4, z: 1 } };
    intervals.at(-1).callback();
    assert.equal(items(scene)[0].attributes.position, '0.5 2 0.5', 'redrawn at the new height');
    keyListeners.forEach((listener) => listener({ key: 'Enter' }));
    assert.equal(scene.children.length, 1);
    keyListeners.forEach((listener) => listener({ key: 'Escape' }));
    assert.equal(scene.children.length, 0);
});

test('#541 only a page on this machine listens to the room', () => {
    const client = { handlers: {}, onMessage(type, handler) { this.handlers[type] = handler; } };
    loadScene({ hostname: 'abc.trycloudflare.com', client });
    assert.equal(client.handlers['highlight-in-scene'], undefined);
    loadScene({ hostname: 'localhost', client });
    assert.equal(typeof client.handlers['highlight-in-scene'], 'function');
});

test('#541 Agent Flow: buildings by path, function floors by name, boxes from the city', () => {
    const boxes = [];
    const agentFlow = {
        highlightEntities: () => [
            { index: 0, path: 'src/a.ts', deleted: false, functions: [{ name: 'run', floor: 0, gone: false }, { name: 'stop', floor: 1, gone: false }, { name: 'old', floor: 2, gone: true }] },
            { index: 1, path: 'src/b.ts', deleted: true, functions: [] },
            { index: 2, path: 'src/c.ts', deleted: false, functions: [] },
        ],
        highlightBox: (index, floor) => {
            boxes.push([index, floor]);
            return { min: { x: index, y: floor === undefined ? 0 : floor, z: 0 }, max: { x: index + 1, y: floor === undefined ? 2 : floor + 0.5, z: 1 } };
        },
    };
    const { sandbox, scene } = loadScene({ mode: 'agent-flow', agentFlow });
    const count = sandbox.CodeXRSceneHighlight.apply({ action: 'set', files: [{ path: 'src/a.ts', functions: ['run', 'old'] }, { path: 'src/b.ts' }] });
    assert.equal(count, 2, 'the building and its live floor; a deleted building and a removed function are skipped');
    assert.deepEqual(boxes, [[0, undefined], [0, 0]]);
    assert.deepEqual(items(scene).map((item) => item.attributes['data-codexr-role']), ['highlight-file', 'highlight-function']);
    const label = items(scene)[0].children.find((child) => child.attributes['data-codexr-role'] === 'highlight-label');
    assert.equal(label.attributes.color, sandbox.CodeXRSceneHighlight.__testing.HIGHLIGHT_COLORS.labelLight, 'light labels over the dark city');
});

test('#541 Agent Flow hands out its buildings and their world boxes (highlightBoxes.js)', () => {
    const partSource = fs.readFileSync(path.join(projectRoot, 'templates', 'components', 'codexr', 'agent-flow', 'agentFlowRuntime', 'highlightBoxes.js'), 'utf8');
    const THREE = {
        Vector3,
        Box3: class extends Box3 {
            applyMatrix4(matrix) {
                this.min = new Vector3(this.min.x + matrix.dx, this.min.y + matrix.dy, this.min.z);
                this.max = new Vector3(this.max.x + matrix.dx, this.max.y + matrix.dy, this.max.z);
                return this;
            }
        },
    };
    const part = new Function('three', 'standingFloorRects', 'accordionTopY', 'placesOf', `${partSource}\nreturn { highlightEntitiesOf, highlightBoxOf };`)(
        () => THREE, (v, index) => v.city.getStandingFloorRects(index), (v) => v.openTop ?? null, () => null);
    const view = {
        files: [
            { path: 'src/a.ts', floors: [{ name: 'run', diedStep: -1 }, { name: 'gone', diedStep: 4 }] },
            { path: 'src/b.ts', deleted: true },
            { path: '' },
        ],
        heights: [0.4, 0, 0],
        heightAnims: {},
        city: {
            getBuildingBase: () => ({ x: 1, y: 0.1, z: 2 }),
            getFootprint: () => ({ w: 0.2, d: 0.4 }),
            getStandingFloorRects: () => [{ floor: 0, y0: 0.1, y1: 0.3 }],
        },
        cityEl: { object3D: { matrixWorld: { dx: 10, dy: 1 }, updateMatrixWorld() {} } },
    };
    assert.deepEqual(part.highlightEntitiesOf(view), [
        { index: 0, path: 'src/a.ts', deleted: false, functions: [{ name: 'run', floor: 0, gone: false }, { name: 'gone', floor: 1, gone: true }] },
        { index: 1, path: 'src/b.ts', deleted: true, functions: [] },
    ]);
    const near = (actual, expected) => Object.keys(expected).forEach((key) => assert.ok(Math.abs(actual[key] - expected[key]) < 1e-9, `${key}: ${actual[key]} vs ${expected[key]}`));
    const building = part.highlightBoxOf(view, 0);
    near(building.min, { x: 10.9, y: 1.1, z: 1.8 });
    near(building.max, { x: 11.1, y: 1.5, z: 2.2 });
    const floor = part.highlightBoxOf(view, 0, 0);
    near(floor.min, { y: 1.1 });
    near(floor.max, { y: 1.3 });
    near(part.highlightBoxOf({ ...view, openTop: 0.9 }, 0).max, { y: 1.9 });
    assert.equal(part.highlightBoxOf(view, 0, 1), null, 'a floor that does not stand');
    assert.equal(part.highlightBoxOf(view, 1), null, 'a building of no height');
    assert.equal(part.highlightBoxOf(null, 0), null);
});

test('#541 the assembled Agent Flow runtime exposes the two calls', () => {
    assert.match(agentFlowSource, /highlightEntities: function \(\) \{ return highlightEntitiesOf\(view\); \}/);
    assert.match(agentFlowSource, /highlightBox: function \(index, floor\) \{ return highlightBoxOf\(view, index, floor\); \}/);
});
