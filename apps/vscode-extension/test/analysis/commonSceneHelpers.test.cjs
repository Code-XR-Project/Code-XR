'use strict';

/**
 * Scene helpers the analysis runtimes used to copy and now share from
 * templates/components/common/codexrCommonRuntime.js (#844): sceneText,
 * setNodeVisible, trackResource/disposeTracked, isEditableTarget and
 * prefersReducedMotion, plus the createEntity/truncateText the runtimes now
 * delegate to. The last test pins that the copies stay deleted.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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

test('the analysis runtimes no longer carry their own copies of the shared helpers', () => {
    const runtimes = [
        ['agent-flow', 'agentFlowRuntime.js'],
        ['forecast', 'forecastRuntime.js'],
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
    ];
    for (const [folder, output] of runtimes) {
        const source = readAssembledRuntime(folder, output);
        for (const [name, pattern] of copies) {
            assert.doesNotMatch(source, pattern, `${output} has its own ${name}: call CodeXRCommonRuntime.${name}`);
        }
    }
    const common = fs.readFileSync(path.join(projectRoot, 'templates', 'components', 'common', 'codexrCommonRuntime.js'), 'utf8');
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

