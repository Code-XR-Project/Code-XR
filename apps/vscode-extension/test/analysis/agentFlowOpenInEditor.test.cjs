// #526: "Open in editor" on Agent Flow's pinned building and function cards,
// through the same bridge-or-room contract as the drill-down inspector (#16).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const runtimeSource = readAssembledRuntime('agent-flow', 'agentFlowRuntime.js');

/** Just enough of an element for the legends: attributes, children, click listeners. */
class FakeElement {
    constructor(tag) {
        this.tagName = tag;
        this.nodeType = 1;
        this.attributes = {};
        this.children = [];
        this.parentNode = null;
        this.listeners = {};
    }
    setAttribute(name, value) { this.attributes[name] = value; }
    getAttribute(name) { return this.attributes[name]; }
    removeAttribute(name) { delete this.attributes[name]; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    removeChild(child) { this.children = this.children.filter((other) => other !== child); child.parentNode = null; }
    addEventListener(type, listener) { (this.listeners[type] = this.listeners[type] || []).push(listener); }
    removeEventListener() {}
    click() {
        let stopped = false;
        const event = { stopPropagation() { stopped = true; } };
        (this.listeners.click || []).forEach((listener) => listener(event));
        return stopped;
    }
    all() { return this.children.reduce((list, child) => list.concat([child], child.all()), []); }
}

function fakeTooltip(options) {
    const root = new FakeElement('a-entity');
    return { root, width: options.width, height: 0.6, updates: [] };
}

/** The runtime with a host bridge (IDE) or a local room client (VS Code / IDE browser path). */
function load({ bridge = false, hostname = '127.0.0.1', offline = false } = {}) {
    const opened = [];
    const sent = [];
    const connection = {
        sendMessage(type, payload) { sent.push(JSON.parse(JSON.stringify({ type, payload }))); return true; },
        onMessage() { return () => {}; },
        registerEntityRuntime() {},
        getSessionInfoAsync: async () => ({ capabilities: {} }),
        isOfflineExport: () => offline,
    };
    const sandbox = {
        console, Date, Math, JSON,
        setTimeout() { return 1; },
        clearTimeout() {},
        location: { hostname },
        document: {
            readyState: 'loading',
            addEventListener() {},
            createElement: (tag) => new FakeElement(tag),
            getElementById() { return null; },
            querySelector() { return null; },
            querySelectorAll() { return []; },
        },
        CodeXRCollaborationRuntime: { getClient: () => connection },
        CodeXRCommonRuntime: {
            createTooltip: fakeTooltip,
            updateTooltip(tooltip, model, position, options) {
                tooltip.height = 1 + (options.footerReserve || 0);
                tooltip.updates.push({ model, footerReserve: options.footerReserve || 0 });
                return true;
            },
            hideTooltip() {},
        },
    };
    if (bridge) {
        sandbox.CodeXRHostBridge = { openInEditor(target) { opened.push(JSON.parse(JSON.stringify(target))); } };
    }
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'agentFlowRuntime.js' });
    return { api: sandbox.CodeXRAgentFlowRuntime.__testing, opened, sent, sandbox };
}

function view() {
    const file = (name, extra) => ({
        path: 'src/' + name, name, dir: 'src', loc: 40, floors: [], turns: [], touches: { reads: 0, writes: 0, searches: 0 }, dependents: 0, h: 1, ...extra,
    });
    return {
        rootEl: new FakeElement('a-entity'),
        files: [
            file('a.py', { floors: [
                { name: 'parse', lineStart: 12, lineEnd: 30, bornStep: -1, diedStep: -1 },
                { name: 'gone', lineStart: 40, lineEnd: 44, bornStep: -1, diedStep: 3 },
            ] }),
            file('b.py', { deleted: true }),
        ],
        outside: [false, false],
        dataset: { rootName: 'proj' },
        cityState: null,
        city: {
            getBuildingTop: () => ({ x: 0, y: 1, z: 0 }),
            getFloorRects: () => [{ floor: 0, y0: 0, y1: 0.5 }, { floor: 1, y0: 0.5, y1: 1 }],
        },
        hoverFile: -1, hoverFloor: -1, hoverStation: null,
    };
}

const editorButtons = (v) => v.rootEl.all().filter((el) => el.attributes['data-codexr-role'] === 'agent-flow legend open-in-editor');
const clickable = (el) => /babiaxraycasterclass/.test(el.attributes.class || '') && el.attributes.visible === 'true';

test('editor targets: the file, at the function\'s first line for a floor card', () => {
    const { api } = load();
    const v = view();
    assert.deepEqual(JSON.parse(JSON.stringify(api.editorTargetOf(v.files[0], -1))), { path: 'src/a.py' });
    assert.deepEqual(JSON.parse(JSON.stringify(api.editorTargetOf(v.files[0], 0))), { path: 'src/a.py', line: 12 });
    assert.deepEqual(JSON.parse(JSON.stringify(api.editorTargetOf(v.files[0], 1))), { path: 'src/a.py' }, 'a removed function has no span left');
    assert.equal(api.editorTargetOf(v.files[1], -1), null, 'a deleted file has nothing to open');
});

test('a pinned function card opens its line through CodeXRHostBridge (IDE)', () => {
    const { api, opened, sent } = load({ bridge: true, hostname: 'tauri.localhost' });
    const v = view();
    api.togglePin(v, 0, 0);
    const buttons = editorButtons(v);
    assert.equal(buttons.length, 2, 'one on the building card, one on the function card');
    assert.ok(buttons.every(clickable), 'both carry the raycaster class (XR laser and 2D cursor)');
    const [building, floor] = buttons;
    assert.equal(v.legends.pinned.building.updates.at(-1).footerReserve, 0.3, 'the card reserves the footer the button sits in');
    assert.equal(floor.click(), true, 'the click does not fall through to the city');
    building.click();
    assert.deepEqual(opened, [{ path: 'src/a.py', line: 12 }, { path: 'src/a.py' }]);
    assert.deepEqual(sent, []);
});

test('without the bridge, a page on this machine asks the analysis server (VS Code)', () => {
    const { api, sent } = load();
    const v = view();
    api.togglePin(v, 0, 0);
    editorButtons(v)[1].click();
    assert.deepEqual(sent, [{ type: 'open-in-editor', payload: { path: 'src/a.py', line: 12 } }]);
});

test('no button for a guest, an offline export, a hover card or a deleted file', () => {
    for (const options of [{ hostname: '192.168.1.20' }, { offline: true }]) {
        const { api } = load(options);
        const v = view();
        api.togglePin(v, 0, 0);
        assert.equal(editorButtons(v).length, 0, JSON.stringify(options));
    }
    const { api } = load({ bridge: true });
    const v = view();
    api.showTooltip(v, 0, 0);
    assert.equal(editorButtons(v).length, 0, 'hover previews never carry buttons');
    api.togglePin(v, 1, -1);
    assert.equal(editorButtons(v).length, 0, 'a deleted file');
});

test('unpinning leaves no clickable button behind', () => {
    const { api } = load({ bridge: true });
    const v = view();
    api.togglePin(v, 0, 0);
    api.togglePin(v, 0, 0);
    const buttons = editorButtons(v);
    assert.equal(buttons.length, 2);
    assert.ok(buttons.every((el) => !clickable(el)), 'hidden and out of the raycaster');
});

test('a building in front of the pinned card: the click the cursor hands it belongs to the card (#1140)', () => {
    const { api, opened, sandbox } = load({ bridge: true, hostname: 'tauri.localhost' });
    const v = view();
    api.togglePin(v, 0, -1);
    const [button] = editorButtons(v);
    // The cursor's ray crosses the card; a taller neighbour is nearer, so the click lands on the buildings.
    let onCard = true;
    v.placer = { labelOnRay: (origin, direction, ids) => (onCard && ids.includes('legend:pinned') ? { id: 'legend:pinned', distance: 3 } : null) };
    const raycaster = { ray: { origin: { x: 0, y: 1, z: 4 }, direction: { x: 0, y: 0, z: -1 } } };
    v.raycasterEls = [{ components: { raycaster: { data: { enabled: true }, raycaster, getIntersection: () => ({ distance: 0.8, object: {} }) } } }];
    let onButton = true;
    sandbox.CodeXRCommonRuntime.buttonOnRay = (caster, els) => {
        assert.equal(caster, raycaster, 'the pointer\'s own ray');
        return onButton && els.includes(button) ? button : null;
    };
    v.buildingsEl = new FakeElement('a-entity');
    api.bindLegendClicks(v);
    assert.equal(api.pointerOnLegend(v), true, 'the card takes the pointer though a building is nearer');
    assert.equal(v.buildingsEl.click(), true, 'the click does not reach the building in front');
    assert.deepEqual(opened, [{ path: 'src/a.py' }], 'it is the button\'s: the file opens');
    assert.equal(v.pin.file, 0, 'the pin stays');
    onButton = false;
    assert.equal(v.buildingsEl.click(), true, 'on the card\'s face: nothing');
    assert.equal(opened.length, 1);
    assert.equal(v.pin.file, 0);
    onCard = false;
    assert.equal(api.pointerOnLegend(v), false, 'off the card the buildings take the pointer again');
});
