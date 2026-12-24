/**
 * The texts, buttons, cards and hints each analysis runtime draws with: the
 * exact entities and attributes, against test/analysis/sceneUiAtoms.golden.json.
 * The defaults differ on purpose from one runtime to the next (width, colour,
 * alignment, whether accents are folded), so each one is pinned on its own.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAssembledRuntime, installCommonRuntime } = require('../helpers/runtimeAssembly.cjs');

const GOLDEN = path.join(__dirname, 'sceneUiAtoms.golden.json');
const ACCENTS = 'Años → fin';

function createElement(tag) {
    const attributes = {};
    const el = {
        tag, attributes, children: [], listeners: {}, object3D: { visible: true, position: { set() {} } },
        setAttribute(name, value, detail) { attributes[detail === undefined ? name : `${name}.${value}`] = detail === undefined ? value : detail; },
        getAttribute: (name) => (name in attributes ? attributes[name] : null),
        appendChild(child) { el.children.push(child); return child; },
        addEventListener(name, listener) { (el.listeners[name] ||= []).push(listener); },
    };
    return el;
}

function drawn(el) {
    const listeners = Object.keys(el.listeners);
    return { tag: el.tag, ...el.attributes, ...(listeners.length ? { listens: listeners } : {}), ...(el.children.length ? { children: el.children.map(drawn) } : {}) };
}

/** A runtime's own functions, taken from inside its closure. */
function atomsOf(folder, output, names) {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, clearTimeout() {},
        document: { readyState: 'loading', addEventListener() {}, createElement, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        AFRAME: { components: {}, registerComponent() {}, THREE: {} },
    };
    sandbox.window = sandbox;
    // The scene's font knows no letter outside ASCII, so what folds and what does not shows.
    sandbox.CodeXRTextFont = { supports: (letter) => letter < '\u0080' };
    installCommonRuntime(sandbox);
    const source = readAssembledRuntime(folder, output);
    const end = source.lastIndexOf('})(typeof window');
    vm.runInNewContext(`${source.slice(0, end)}\nroot.__atoms = { ${names.join(', ')} };\n${source.slice(end)}`, sandbox);
    return sandbox.__atoms;
}

function texts(write) {
    return [write(), write(ACCENTS), write('all', '1 2 3', 2, '#123456', 'right', 9), write(0), write(null)].map(drawn);
}

function rewritten({ text, setText }) {
    const node = text('before');
    return [ACCENTS, null, 7, 'x'].map((value, i) => { setText(node, value, i === 3 ? '#abcdef' : undefined); return drawn(node); });
}

function pressed(button) {
    const calls = [];
    button.el.listeners.click.forEach((listener) => listener({ stopPropagation: () => calls.push('stopped') }));
    return calls;
}

function buttons(panelButton) {
    let presses = 0;
    const made = [panelButton('Go', 1, 2, 0.4, () => { presses += 1; }), panelButton(ACCENTS, 0, 0, 2.2, () => { presses += 1; }, '#010203')];
    const stopped = made.map(pressed);
    return { drawn: made.map(({ el, label }) => { assert.equal(el.children[0], label); return drawn(el); }), stopped, presses };
}

function card({ buildCard, fillCard }) {
    const holder = createElement('holder');
    const built = buildCard(holder);
    const empty = drawn(holder);
    const model = (count) => ({ title: `${ACCENTS} ${'t'.repeat(60)}`, subtitle: 's'.repeat(90), accentColor: '#0a0b0c', rows: Array.from({ length: count }, (_, i) => ({ label: `l${i}`, value: `${i} ${'v'.repeat(70)}` })) });
    const filled = [2, 30, 1].map((count) => { fillCard(built, model(count)); return { height: built.height, holder: structuredClone(drawn(holder)) }; });
    return { empty, filled };
}

function hint({ buildHint, showHint, refs }) {
    const holder = createElement('holder');
    refs.hint = buildHint(holder);
    const steps = [drawn(holder)];
    for (const args of [['Title', 'detail'], ['Bad', undefined, true], ['']]) { showHint(...args); steps.push(structuredClone(drawn(holder))); }
    return steps;
}

function everything() {
    const futures = atomsOf('futures', 'futuresRuntime.js', ['text', 'setText', 'panelButton', 'buildCard', 'fillCard', 'buildHint', 'showHint', 'refs']);
    const forecast = atomsOf('forecast', 'forecastRuntime.js', ['text', 'setText', 'panelButton', 'buildCard', 'fillCard', 'buildHint', 'showHint', 'refs']);
    const agentFlow = atomsOf('agent-flow', 'agentFlowRuntime.js', ['text', 'setText', 'panelButton', 'buildHint', 'showHint', 'refs']);
    const drillDown = atomsOf('drill-down', 'drillDownRuntime.js', ['text', 'setText']);
    const graph = atomsOf('dependency-graph', 'dependencyGraphRuntime.js', ['text']);
    const evolution = atomsOf('project-evolution', 'projectEvolutionRuntime.js', ['text', 'smallText']);
    return JSON.parse(JSON.stringify({
        futures: { texts: texts(futures.text), rewritten: rewritten(futures), buttons: buttons(futures.panelButton), card: card(futures), hint: hint(futures) },
        forecast: { texts: texts(forecast.text), rewritten: rewritten(forecast), buttons: buttons(forecast.panelButton), card: card(forecast), hint: hint(forecast) },
        agentFlow: { texts: texts(agentFlow.text), rewritten: rewritten(agentFlow), buttons: buttons(agentFlow.panelButton), hint: hint(agentFlow) },
        drillDown: { texts: texts(drillDown.text), rewritten: rewritten(drillDown) },
        dependencyGraph: { texts: texts(graph.text) },
        evolution: { texts: texts(evolution.text), small: texts(evolution.smallText) },
    }));
}

test('each runtime draws its texts, buttons, cards and hints as it always did', () => {
    const now = everything();
    if (process.env.UPDATE_SCENE_UI_ATOMS) { fs.writeFileSync(GOLDEN, `${JSON.stringify(now, null, 1)}\n`); }
    const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
    for (const runtime of Object.keys(golden)) {
        for (const atom of Object.keys(golden[runtime])) { assert.deepEqual(now[runtime][atom], golden[runtime][atom], `${runtime}: ${atom}`); }
    }
    assert.deepEqual(Object.keys(now), Object.keys(golden));
});

test('the lightning bolts keep every vertex: two crossed ribbons and a branch', () => {
    const T = {
        BufferGeometry: class { setAttribute(name, attribute) { this[name] = attribute; } },
        Float32BufferAttribute: class { constructor(values, size) { this.values = values; this.size = size; } },
    };
    const seeded = () => { let value = 7; return () => { value = (value * 16807) % 2147483647; return value / 2147483647; }; };
    const digest = ({ position }) => [position.size, position.values.length, crypto.createHash('sha256').update(JSON.stringify(position.values)).digest('hex').slice(0, 16)];
    const { unitBoltGeometry } = atomsOf('agent-flow', 'agentFlowRuntime.js', ['unitBoltGeometry']);
    const { boltGeometry } = atomsOf('forecast', 'forecastRuntime.js', ['boltGeometry']);
    assert.deepEqual(digest(unitBoltGeometry(T, seeded())), [3, 360, '952eeda572055a13']);
    assert.deepEqual(digest(boltGeometry(T, { x: 0.4, y: 1.3, z: -0.2 }, { x: 0.1, y: 0.2, z: 0.3 }, seeded())), [3, 324, '3a5ecbfe6bce9651']);
});
