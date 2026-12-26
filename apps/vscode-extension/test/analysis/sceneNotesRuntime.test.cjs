/**
 * #591 (D7): "Add note" on a drill-down card (templates/components/codexr/
 * drill-down/drillDownRuntime/sceneNotes.js): who is offered it, what the note
 * carries, the desktop box and the headset path, and the markers over noted
 * buildings. The note's contract lives in core/agent-prompts/sceneNotes.ts
 * (test/agent_prompts/sceneNotes.test.cjs).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const source = readAssembledRuntime('drill-down', 'drillDownRuntime.js');
const ROOT = '/home/ana/proj';

function element(tag) {
    return {
        tagName: tag.toUpperCase(), nodeType: 1, attributes: {}, children: [], parentNode: null, listeners: {}, style: {},
        classList: { add() {}, remove() {} },
        setAttribute(name, value) { this.attributes[name] = value; if (name === 'id') { this.id = value; } },
        getAttribute(name) { return this.attributes[name]; },
        hasAttribute(name) { return name in this.attributes; },
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        append(...nodes) { nodes.forEach((node) => this.appendChild(node)); },
        removeChild(child) { this.children = this.children.filter((node) => node !== child); child.parentNode = null; return child; },
        contains(node) { for (let at = node; at; at = at.parentNode) { if (at === this) { return true; } } return false; },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        removeEventListener() {},
        querySelectorAll() { return []; },
        focus() {},
        is(state) { return (this.states || []).includes(state); },
    };
}

function fakePage() {
    const scene = element('a-scene');
    const body = element('body');
    const all = () => [scene, body].flatMap(function walk(node) { return [node, ...node.children.flatMap(walk)]; });
    return {
        scene, body,
        document: {
            body,
            createElement: element,
            querySelector: (selector) => (selector === 'a-scene' ? scene : null),
            getElementById: (id) => all().find((node) => node.id === id) || null,
        },
        find: (role) => all().filter((node) => node.attributes['data-codexr-role'] === role),
    };
}

function loadRuntime({ bridge, client, hostname = '127.0.0.1', page, aframe } = {}) {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
        location: { hostname },
        navigator: { platform: 'Linux x86_64' },
        CodeXRAnalysisModeRuntime: { getState: () => ({ mode: 'single' }) },
        CodeXRCollaborationRuntime: client ? { getClient: () => client } : undefined,
        CodeXRHostBridge: bridge,
        AFRAME: aframe,
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(source, sandbox, { filename: 'drillDownRuntime.js' });
    if (page) { sandbox.document = page.document; }
    const runtime = sandbox.CodeXRDrillDownRuntime;
    runtime.applySharedState({ status: 'ready', revision: 1, rootLabel: 'proj', rootPath: ROOT, atHome: true, target: { kind: 'directory', relativePath: '' } });
    return runtime;
}

const fileTarget = (t) => t.targetFromRaw({ filePath: `${ROOT}/src/a.ts` }, { viewKind: 'directory', rootPath: ROOT });
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Add note is offered to the IDE\'s scene and to pages on this machine, never to a guest', () => {
    const room = { sendMessage: () => true };
    const labels = (runtime) => runtime.__testing.cardActions(fileTarget(runtime.__testing), [], null).actions.map((action) => action.label);
    assert.ok(labels(loadRuntime({ bridge: { addSceneNote() {} }, hostname: '127.0.0.1' })).includes('Add note'));
    assert.ok(labels(loadRuntime({ client: room })).includes('Add note'), 'a local page sends it over the room');
    assert.ok(!labels(loadRuntime({ client: room, hostname: 'abc.trycloudflare.com' })).includes('Add note'), 'a guest gets no Add note');
    assert.ok(!labels(loadRuntime({ client: { sendMessage: () => true, isOfflineExport: () => true } })).includes('Add note'), 'nor an exported copy');
    const runtime = loadRuntime({ client: room });
    const fn = runtime.__testing.targetFromRaw({ functionName: 'run', filePath: `${ROOT}/src/a.ts`, lineStart: 3 }, { viewKind: 'file', rootPath: ROOT, currentPath: `${ROOT}/src/a.ts` });
    assert.ok(!runtime.__testing.cardActions(fn, [], null).actions.some((action) => action.label === 'Add note'), 'functions take no note');
    assert.equal(runtime.__testing.buttonRowsOf(4), 2, 'four buttons wrap onto a second row');
    assert.equal(runtime.__testing.buttonRowsOf(3), 1);
});

test('a note carries the node (relative to the analysed folder), the card\'s metrics and the text', () => {
    const { __testing: t } = loadRuntime();
    assert.deepEqual(plain(t.notePayload(fileTarget(t), ['totalLines (height): 500'], 'Split it')), { kind: 'file', path: 'src/a.ts', metrics: ['totalLines (height): 500'], text: 'Split it' });
    const rootDistrict = t.targetFromRaw({ uid: 'home/ana/proj', name: 'proj', children: [] }, { viewKind: 'directory', rootPath: ROOT });
    assert.equal(t.notePayload(rootDistrict, [], '').path, '.', 'the analysed folder itself');
    const tree = { uid: 'src', children: [{ filePath: 'a' }, { uid: 'src/x', children: [{ filePath: 'b' }, { filePath: 'c' }] }] };
    assert.deepEqual(plain(t.noteMetrics({ type: 'folder' }, [], tree)), ['files: 3'], 'a district counts its files');
});

test('on a desktop Add note opens a box; Add note in it sends through the IDE bridge', () => {
    const page = fakePage();
    const notes = [];
    const runtime = loadRuntime({ bridge: { addSceneNote: (note) => notes.push(note) }, page });
    const t = runtime.__testing;
    const action = t.cardActions(fileTarget(t), ['totalLines (height): 500'], null).actions.find((entry) => entry.label === 'Add note');
    action.run();
    const box = page.document.getElementById('codexr-scene-note-editor');
    assert.ok(box, 'the note box is open');
    assert.equal(notes.length, 0, 'nothing is sent before Add note');
    const area = box.children.find((node) => node.tagName === 'TEXTAREA');
    area.value = 'Why is this so long?';
    const add = box.children.at(-1).children.find((node) => node.textContent === 'Add note');
    add.listeners.click[0]();
    assert.deepEqual(plain(notes), [{ kind: 'file', path: 'src/a.ts', metrics: ['totalLines (height): 500'], text: 'Why is this so long?' }]);
    assert.equal(page.document.getElementById('codexr-scene-note-editor'), null, 'the box closes');
    assert.deepEqual(plain(t.noteState.paths), [], 'the room marks the building for everyone, not this page by itself');
    assert.match(runtime.getState().lastError || '', /^$/);
});

test('inside a headset the note goes at once, without text, over the room', () => {
    const page = fakePage();
    page.scene.states = ['vr-mode'];
    const sent = [];
    const runtime = loadRuntime({ client: { sendMessage: (type, payload) => { sent.push([type, payload]); return true; }, onMessage: () => () => {} }, page });
    const t = runtime.__testing;
    const action = t.cardActions(fileTarget(t), [], null).actions.find((entry) => entry.label === 'Add note');
    action.run();
    assert.equal(page.document.getElementById('codexr-scene-note-editor'), null, 'no box in a headset');
    assert.deepEqual(plain(sent), [['scene-note', { kind: 'file', path: 'src/a.ts', metrics: [], text: '' }]]);
});

test('the host\'s marker list replaces the page\'s own, and each noted building gets a marker', () => {
    const page = fakePage();
    const chart = element('a-entity');
    chart.id = 'chart';
    const building = element('a-box');
    building.babiaRawData = { filePath: `${ROOT}/src/a.ts` };
    building.object3D = {};
    const other = element('a-box');
    other.babiaRawData = { filePath: `${ROOT}/src/b.ts` };
    chart.appendChild(building);
    chart.appendChild(other);
    chart.querySelectorAll = () => [building, other];
    page.scene.appendChild(chart);
    // A Box3 stand-in: every element's box is the same, its top centre at (1, 3, 2).
    function Box3() { this.min = { x: 0, y: 0, z: 0 }; this.max = { x: 2, y: 3, z: 4 }; }
    Box3.prototype.setFromObject = function () { return this; };
    Box3.prototype.isEmpty = () => false;
    const runtime = loadRuntime({ client: { sendMessage: () => true }, page, aframe: { THREE: { Box3 } } });
    const t = runtime.__testing;
    assert.equal(t.notePathMatches(`${ROOT}/src/a.ts`, 'src/a.ts'), true);
    assert.equal(t.notePathMatches(`${ROOT}/src/xa.ts`, 'a.ts'), false, 'only at a folder boundary');
    assert.equal(t.notePathMatches('apps/web/package.json', 'package.json'), false, 'another file of that name in the project');
    t.setNoteMarkers(['src/a.ts', '../escape.ts', 'src/a.ts']);
    assert.deepEqual(plain(t.noteState.paths), ['src/a.ts'], 'cleaned and deduplicated');
    assert.deepEqual(plain(t.noteMarkerTargets()), [{ x: 1, y: 3, z: 2 }], 'one marker, over a.ts only');
    const markers = page.find('scene-note marker');
    assert.equal(markers.length, 1);
    assert.equal(markers[0].attributes.position, '1.000 3.000 2.000');
    t.setNoteMarkers([]);
    assert.deepEqual(plain(t.noteState.paths), []);
    assert.equal(page.find('scene-note markers').length, 0);
});

test('a note that went out on the second try says so, not the error of the first', () => {
    let online = false;
    const { __testing: t } = loadRuntime({ client: { sendMessage: () => online } });
    t.sendNote(fileTarget(t), [], 'Look here');
    assert.match(t.statusLine(t.state.entity).text, /^Not connected/);
    online = true;
    t.sendNote(fileTarget(t), [], 'Look here');
    assert.match(t.statusLine(t.state.entity).text, /^Note added/);
});
