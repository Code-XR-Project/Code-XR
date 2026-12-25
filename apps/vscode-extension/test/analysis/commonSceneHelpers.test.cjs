'use strict';

/**
 * Scene helpers the analysis runtimes used to copy and now share from
 * templates/components/common/codexrCommonRuntime/ (#844): sceneText,
 * setNodeVisible, trackResource/disposeTracked, isEditableTarget,
 * prefersReducedMotion and watchViewerTakeover, plus the createEntity/truncateText the runtimes now
 * delegate to. The last test pins that the copies stay deleted.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

function element(tagName) {
    const attributes = {};
    return {
        tagName,
        attributes,
        object3D: { visible: true },
        setAttribute(name, value) { attributes[name] = value; },
    };
}

function load(extra = {}) {
    const sandbox = { console, document: { createElement: element }, ...extra };
    sandbox.window = sandbox;
    return installCommonRuntime(sandbox);
}

test('sceneText: ASCII fallback without the text font, the font\'s own rule when installed', () => {
    const common = load();
    assert.equal(common.sceneText('Añadir “fichero” – ¿listo?…'), 'Anadir "fichero" - listo?...');
    assert.equal(common.sceneText(null), '');
    assert.equal(common.sceneText(42), '42');
    assert.equal(common.sceneText('漢字'), '??');

    const font = { displayText: (value) => `font:${value}`, isInstalled: () => true };
    assert.equal(load({ CodeXRTextFont: font }).sceneText('Añadir'), 'font:Añadir');
    // A font runtime that did not install itself falls back to ASCII.
    const idle = { displayText: () => 'unused', isInstalled: () => false };
    assert.equal(load({ CodeXRTextFont: idle }).sceneText('Añadir'), 'Anadir');
});

test('setNodeVisible: the object3D flag and the attribute at once, null-safe', () => {
    const common = load();
    const node = element('a-entity');
    common.setNodeVisible(node, false);
    assert.equal(node.object3D.visible, false);
    assert.equal(node.attributes.visible, 'false');
    common.setNodeVisible(node, 1);
    assert.equal(node.object3D.visible, true);
    assert.equal(node.attributes.visible, 'true');
    const bare = { attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } };
    common.setNodeVisible(bare, true);
    assert.equal(bare.attributes.visible, 'true');
    assert.doesNotThrow(() => common.setNodeVisible(null, true));
    assert.doesNotThrow(() => common.setNodeVisible({}, true));
});

test('trackResource and disposeTracked: every tracked resource disposed once, a throwing one does not stop the rest', () => {
    const common = load();
    const disposed = [];
    const owner = { disposables: [] };
    const a = { dispose() { disposed.push('a'); } };
    const broken = { dispose() { throw new Error('already gone'); } };
    const b = { dispose() { disposed.push('b'); } };
    assert.equal(common.trackResource(owner, a), a);
    assert.equal(common.trackResource(owner, null), null);
    common.trackResource(owner, broken);
    common.trackResource(owner, b);
    common.trackResource(owner, {});
    assert.equal(owner.disposables.length, 4);
    common.disposeTracked(owner);
    assert.deepEqual(disposed, ['a', 'b']);
    assert.equal(owner.disposables.length, 0);
    assert.doesNotThrow(() => common.disposeTracked(null));
    assert.doesNotThrow(() => common.disposeTracked({}));
});

test('createEntity and truncateText keep the contract the runtimes relied on', () => {
    const common = load();
    const el = common.createEntity('a-text', { value: 'x', width: 2 });
    assert.equal(el.tagName, 'a-text');
    assert.deepEqual(el.attributes, { value: 'x', width: 2 });
    // The runtimes' compact(value, max): every caller passes a max of 22 or more.
    assert.equal(common.truncateText('abcdefghij', 8), 'abcde...');
    assert.equal(common.truncateText('abcdefgh', 8), 'abcdefgh');
    assert.equal(common.truncateText(null, 8), '');
});

test('isEditableTarget: text fields and contenteditable only', () => {
    const common = load();
    for (const tagName of ['INPUT', 'textarea', 'Select']) {
        assert.equal(common.isEditableTarget({ tagName }), true, tagName);
    }
    assert.equal(common.isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(common.isEditableTarget({ tagName: 'CANVAS' }), false);
    assert.equal(common.isEditableTarget(null), false);
    assert.equal(common.isEditableTarget(undefined), false);
});

test('prefersReducedMotion reads the media query and survives a missing or throwing matchMedia', () => {
    assert.equal(load({ matchMedia: () => ({ matches: true }) }).prefersReducedMotion(), true);
    assert.equal(load({ matchMedia: () => ({ matches: false }) }).prefersReducedMotion(), false);
    assert.equal(load().prefersReducedMotion(), false);
    assert.equal(load({ matchMedia() { throw new Error('no'); } }).prefersReducedMotion(), false);
});

/** A minimal event target: addEventListener / removeEventListener / dispatch(type, event). */
function eventTarget() {
    const listeners = {};
    return {
        listeners,
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((other) => other !== fn); },
        dispatch(type, event = {}) { (listeners[type] || []).slice().forEach((fn) => fn(event)); },
        count() { return Object.values(listeners).reduce((sum, list) => sum + list.length, 0); },
    };
}

test('watchViewerTakeover: the one "viewer took the camera" detector (flight, briefing tour, Director)', () => {
    const doc = eventTarget();
    const win = eventTarget();
    doc.createElement = element;
    const sandbox = { console, document: doc };
    Object.assign(sandbox, { addEventListener: win.addEventListener, removeEventListener: win.removeEventListener });
    sandbox.window = sandbox;
    const common = installCommonRuntime(sandbox);
    const scene = eventTarget();
    let active = true;
    let acceptKeys = true;
    const taken = [];
    const watcher = common.watchViewerTakeover(scene, {
        active: () => active,
        acceptKey: () => acceptKeys,
        onTakeover: (reason) => taken.push(reason),
    });
    const key = (k, extra = {}) => doc.dispatch('keydown', { key: k, target: { tagName: 'CANVAS' }, ...extra });
    for (const k of ['w', 'A', 's', 'd', 'q', 'E', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown']) { key(k); }
    assert.equal(taken.length, 12, 'every movement key hands the camera back');
    taken.length = 0;
    key('x');
    key('w', { ctrlKey: true });
    key('w', { metaKey: true });
    key('w', { altKey: true });
    key('w', { target: { tagName: 'INPUT' } });
    key('w', { target: { tagName: 'DIV', isContentEditable: true } });
    acceptKeys = false;
    key('w');
    acceptKeys = true;
    assert.deepEqual(taken, [], 'not other keys, shortcuts, typing, or a key the caller turns down');
    scene.dispatch('wheel');
    scene.dispatch('touchmove');
    assert.deepEqual(taken.splice(0), ['manual', 'manual'], 'the wheel and a touch move');
    scene.dispatch('pointerdown', { clientX: 100, clientY: 100 });
    win.dispatch('pointermove', { clientX: 102, clientY: 102 });
    assert.deepEqual(taken, [], 'a click that moves 4 px or less is still a click');
    win.dispatch('pointermove', { clientX: 103, clientY: 102 });
    assert.deepEqual(taken.splice(0), ['manual'], 'a drag of more than 4 px');
    win.dispatch('pointermove', { clientX: 140, clientY: 140 });
    assert.deepEqual(taken, [], 'once per drag');
    scene.dispatch('pointerdown', { clientX: 0, clientY: 0 });
    win.dispatch('pointerup');
    win.dispatch('pointermove', { clientX: 50, clientY: 0 });
    assert.deepEqual(taken, [], 'moving after the release is no drag');
    scene.dispatch('enter-vr');
    assert.deepEqual(taken.splice(0), ['immersive'], 'entering a headset session');
    active = false;
    key('w');
    scene.dispatch('wheel');
    scene.dispatch('enter-vr');
    assert.deepEqual(taken, [], 'nothing while the caller is not driving the camera');
    active = true;
    scene.dispatch('pointerdown', { clientX: 0, clientY: 0 });
    watcher.resetDrag();
    win.dispatch('pointermove', { clientX: 50, clientY: 0 });
    assert.deepEqual(taken, [], 'resetDrag forgets a drag in progress');
    watcher.unbind();
    assert.equal(doc.count() + win.count() + scene.count(), 0, 'unbind removes every listener');
    assert.equal(common.watchViewerTakeover(null, { active: () => true }), null, 'no scene, no watcher');
});

test('pressable: one kind of button, which keeps its click to itself (#1177)', () => {
    const common = load();
    const listeners = {};
    const el = { ...element('a-plane'), addEventListener(type, listener) { listeners[type] = listener; } };
    let pressed = 0;
    let stopped = 0;
    assert.equal(common.pressable(el, () => { pressed += 1; }, 'marker'), el);
    assert.equal(el.attributes.class, 'babiaxraycasterclass marker');
    assert.equal(el.attributes['data-codexr-interactive'], 'true');
    listeners.click({ stopPropagation() { stopped += 1; } });
    listeners.click();
    assert.deepEqual([pressed, stopped], [2, 1]);
});

test('hostRoute: the IDE bridge, a page of this machine, never a guest or an export (#1177)', () => {
    const sent = [];
    const connection = { sendMessage: (...message) => { sent.push(message); return true; }, isOfflineExport: () => false };
    const at = (hostname, client = connection, extra = {}) => load({ location: { hostname }, CodeXRCollaborationRuntime: { getClient: () => client }, ...extra });
    ['localhost', '127.0.0.1', '127.1.2.3', '[::1]'].forEach((hostname) => assert.equal(at(hostname).hostRoute('openInEditor'), 'room', hostname));
    ['192.168.1.20', 'abc.trycloudflare.com', '127.0.0.1.example.com', 'localhost.example.com'].forEach((hostname) => {
        assert.equal(at(hostname).canOpenInEditor(), false, hostname);
        assert.equal(at(hostname).openInEditor({ path: 'a.ts' }), false);
    });
    assert.equal(at('localhost', { ...connection, isOfflineExport: () => true }).hostRoute('openInEditor'), null);
    assert.equal(sent.length, 0);
    assert.equal(at('localhost').openInEditor({ path: 'a.ts', line: 3 }), true);
    assert.deepEqual(sent, [['open-in-editor', { path: 'a.ts', line: 3 }]]);
    const opened = [];
    const ide = at('tauri.localhost', connection, { CodeXRHostBridge: { openInEditor: (target) => opened.push(target) } });
    assert.equal(ide.openInEditor({ path: 'b.ts' }), true);
    assert.deepEqual([opened, sent.length], [[{ path: 'b.ts' }], 1]);
});

test('the analysis runtimes no longer carry their own copies of the shared helpers', () => {
    const runtimes = [
        ['agent-flow', 'agentFlowRuntime.js'],
        ['forecast', 'forecastRuntime.js'],
        ['futures', 'futuresRuntime.js'],
        ['drill-down', 'drillDownRuntime.js'],
        ['project-evolution', 'projectEvolutionRuntime.js'],
        ['dependency-graph', 'dependencyGraphRuntime.js'],
        ['voice', 'codexrVoiceRuntime.js'],
    ];
    const copies = [
        ['sceneText', /\[\\u00bf\\u00a1\]/],
        ['setNodeVisible', /object3D\.visible = !!visible;\s*\}?\s*node\.setAttribute\?\.\('visible'/],
        ['trackResource', /owner\.disposables\.push\(/],
        ['disposeTracked', /owner\.disposables = \[\];/],
        ['createEntity', /Object\.keys\(attr(ibute)?s \|\| \{\}\)\.forEach\(function \(key\) \{ el(ement)?\.setAttribute/],
        ['isEditableTarget', /tag === 'input' \|\| tag === 'textarea'/],
        ['prefersReducedMotion', /try \{ return root\.matchMedia/],
        // The "viewer took the camera" detection: the movement keys and the drag threshold.
        ['watchViewerTakeover', /arrowup: 1, arrowdown: 1|> 4\) \{ stopTour|_DRAG_PX/],
        ['isHostComputerPage', /=== 'localhost'/],
        ['openInEditor', /'open-in-editor'/],
    ];
    for (const [folder, output] of runtimes) {
        const source = readAssembledRuntime(folder, output);
        for (const [name, pattern] of copies) {
            assert.doesNotMatch(source, pattern, `${output} has its own ${name}: call CodeXRCommonRuntime.${name}`);
        }
    }
    const common = readAssembledRuntime('common', 'codexrCommonRuntime.js');
    for (const [name] of copies) {
        assert.match(common, new RegExp(`\\b${name}: ${name}\\b`), `common runtime exports ${name}`);
    }
});

// Babia's own tree building (babia-treebuilder 1.5.0 processData, no build_root).
function babiaTree(rows, field) {
    const tree = [];
    for (const row of rows) {
        let siblings = tree;
        let uid = '';
        for (const part of String(row[field]).split('/')) {
            if (!part) { continue; }
            let node = siblings.find((candidate) => candidate.name === part);
            if (!node) {
                node = { name: part, uid: uid ? `${uid}/${part}` : part, children: [] };
                siblings.push(node);
            }
            siblings = node.children;
            uid = node.uid;
        }
    }
    return tree;
}

test('rerootBoatsTree drops the empty districts above the analysed folder, nothing else (night 11-dic)', () => {
    const common = load();
    const rows = [
        { filePath: '/home/ana/work/proj/src/a.ts', relativePath: 'src/a.ts' },
        { filePath: '/home/ana/work/proj/src/util/b.ts', relativePath: 'src/util/b.ts' },
        { filePath: '/home/ana/work/proj/README.md', relativePath: 'README.md' },
    ];
    const tree = babiaTree(rows, 'filePath');
    assert.equal(tree[0].name, 'home', 'Babia starts the city at /home');
    const rerooted = common.rerootBoatsTree(tree, rows, 'filePath');
    assert.equal(rerooted.length, 1);
    assert.equal(rerooted[0].name, 'proj', 'the analysed folder is the one top district');
    assert.equal(rerooted[0].uid, 'home/ana/work/proj', 'uids are kept: picking and drill-down resolve them as before');
    assert.deepEqual(rerooted[0].children.map((node) => node.name), ['src', 'README.md']);

    // A project whose only child is a folder keeps that folder (it is inside the project).
    const single = [{ filePath: '/p/proj/src/a.ts', relativePath: 'src/a.ts' }];
    assert.equal(common.rerootBoatsTree(babiaTree(single, 'filePath'), single, 'filePath')[0].name, 'proj');

    // Unchanged: an already-rooted tree (drill-down drillPath), a file analysis treePath,
    // rows without relativePath, rows that disagree on the root.
    const drilled = [{ drillPath: 'util/b.ts', relativePath: 'b.ts' }];
    const drilledTree = babiaTree(drilled, 'drillPath');
    assert.equal(common.rerootBoatsTree(drilledTree, drilled, 'drillPath'), drilledTree);
    const functions = [{ treePath: 'a.ts/run', relativePath: 'src/a.ts' }];
    const functionTree = babiaTree(functions, 'treePath');
    assert.equal(common.rerootBoatsTree(functionTree, functions, 'treePath'), functionTree);
    const legacy = [{ filePath: '/home/ana/proj/a.ts' }];
    const legacyTree = babiaTree(legacy, 'filePath');
    assert.equal(common.rerootBoatsTree(legacyTree, legacy, 'filePath'), legacyTree);
    const mixed = [{ filePath: '/x/proj/a.ts', relativePath: 'a.ts' }, { filePath: '/y/proj/b.ts', relativePath: 'b.ts' }];
    const mixedTree = babiaTree(mixed, 'filePath');
    assert.equal(common.rerootBoatsTree(mixedTree, mixed, 'filePath'), mixedTree);
    assert.equal(common.rerootBoatsTree([], [], 'filePath').length, 0);
});

test('controllerPanelReady: a view waits for the panel once and is registered as soon as it exists', () => {
    const waiting = [];
    let ready = false;
    const common = load({ CodeXRMappingUiRuntime: { isPanelReady: () => ready, whenPanelReady: (callback) => waiting.push(callback) } });
    const refs = {};
    let retried = 0;
    assert.equal(common.controllerPanelReady(refs, () => { retried += 1; }), false);
    assert.equal(common.controllerPanelReady(refs, () => { retried += 1; }), false);
    assert.equal(waiting.length, 1, 'asked for once, however often the mount retries');
    ready = true;
    waiting[0]();
    assert.equal(retried, 1);
    assert.equal(refs.panelMountQueued, false);
    assert.equal(common.controllerPanelReady(refs, () => { retried += 1; }), true);
    assert.equal(retried, 1);
});

test('wheelTurns: a notch of a mouse wheel is one turn; the small steps of a trackpad add up to what the fingers moved', () => {
    const { wheelTurns, wholeTurns } = load().canvasPanel;
    for (const event of [{ deltaY: 100 }, { deltaY: 53 }, { deltaY: 240 }, { deltaY: 3, deltaMode: 1 }, { deltaY: 1, deltaMode: 2 }]) {
        assert.equal(wheelTurns(event), 1, JSON.stringify(event));
        assert.equal(wheelTurns({ ...event, deltaY: -event.deltaY }), -1, JSON.stringify(event));
    }
    assert.equal(wheelTurns({ deltaX: 30, deltaY: 0 }), 0, 'to the side');
    assert.ok(Math.abs(Array.from({ length: 20 }, () => wheelTurns({ deltaY: 4 })).reduce((sum, turns) => sum + turns) - 0.8) < 1e-9);

    const rows = wholeTurns();
    assert.deepEqual([1, -1, 0.4, 0.4, 0.4, 0.5, -1].map((turns) => rows(turns)), [1, -1, 0, 0, 1, 0, -1], 'a list that moves row by row');
});
