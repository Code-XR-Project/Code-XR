/**
 * Every button of the controller panel can be pressed from anywhere (#1588): the
 * table never hides one, and a redraw that changes nothing keeps the buttons,
 * because a press whose button is replaced between down and up is lost.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readAssembledRuntime, installCommonRuntime } = require('../helpers/runtimeAssembly.cjs');

function createElement(tag) {
    const attributes = {};
    const el = {
        tag, attributes, children: [], object3D: { visible: true, position: { set() {} } },
        get firstChild() { return el.children[0] || null; },
        setAttribute(name, value) { attributes[name] = value; },
        getAttribute: (name) => attributes[name] ?? null,
        appendChild(child) { el.children.push(child); return child; },
        removeChild(child) { el.children.splice(el.children.indexOf(child), 1); },
        addEventListener() {},
    };
    return el;
}

/** Some functions of a runtime, taken from inside its closure. */
function insideOf(folder, output, names, table) {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, clearTimeout() {},
        document: {
            readyState: 'loading', addEventListener() {}, createElement, getElementById: () => null, querySelectorAll: () => [],
            querySelector: (selector) => (selector === '[codexr-analysis-table]' ? table : null),
        },
        AFRAME: { components: {}, registerComponent() {}, THREE: {} },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    const source = readAssembledRuntime(folder, output);
    const end = Math.max(source.lastIndexOf('})(typeof window'), source.lastIndexOf('return runtime;'));
    vm.runInNewContext(`${source.slice(0, end)}\nroot.__inside = { ${names.join(', ')} };\n${source.slice(end)}`, sandbox);
    return sandbox.__inside;
}

test('the lowest edge of the controller panel is above the tabletop, however tall the panel is', () => {
    const table = { components: { 'codexr-analysis-table': { data: { anchorY: 1 } } } };
    const { clearOfTabletop, refs } = insideOf('xr-chart-mapping-ui', 'xrChartMappingUiRuntime.js', ['clearOfTabletop', 'refs'], table);
    const config = { panelRotation: '-28 -138 0' };
    assert.equal(clearOfTabletop(config, 1.24), 1.24, 'a panel not drawn yet stays where it was');
    refs.panelBorder = createElement('a-plane');
    for (const height of [2, 4.5, 6.85]) {
        refs.panelBorder.setAttribute('height', height);
        const y = clearOfTabletop(config, 1.24);
        assert.ok(y >= 1.24);
        assert.ok(y - height / 2 * 0.2 * Math.cos(28 * Math.PI / 180) >= 1 - 1e-9, `height ${height}: ${y}`);
    }
    assert.equal(clearOfTabletop(config, 3), 3, 'a panel already higher is not moved');
});

test('the dependency controls are only redrawn when what they say changes', () => {
    const { renderControls, refs, state } = insideOf('dependency-graph', 'dependencyGraphRuntime.js', ['renderControls', 'refs', 'state']);
    refs.controls = createElement('a-entity');
    const snapshot = { status: 'ready', revision: 1, layout: 'force-3d', scope: { kind: 'directory', relativePath: '' }, mapping: { size: 'degree' }, message: '' };
    state.snapshot = snapshot;
    renderControls();
    const [first] = refs.controls.children;
    assert.ok(first);

    // The answer of the server to a press: the same choices, another revision.
    state.snapshot = { ...snapshot, revision: 2, message: 'Ready' };
    renderControls();
    assert.equal(refs.controls.children[0], first, 'the buttons are the same');
    assert.equal(refs.status.getAttribute('value'), 'Ready');

    state.snapshot = { ...snapshot, layout: 'hierarchical' };
    renderControls();
    assert.notEqual(refs.controls.children[0], first);
});
