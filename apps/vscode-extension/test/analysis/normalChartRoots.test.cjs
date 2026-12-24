/**
 * Which entities are "the normal chart" (the classic analysis every other mode
 * parks and restores): the ids the scene's config names, then its selector, then
 * the marked entities, each once and in that order. The analysis-mode runtime
 * also counts the root that holds the chart; the other two do not.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readAssembledRuntime, installCommonRuntime } = require('../helpers/runtimeAssembly.cjs');

const RUNTIMES = [
    ['analysis-mode', 'analysisModeRuntime.js', true],
    ['historical-comparison', 'historicalComparisonRuntime.js', false],
    ['dependency-graph', 'dependencyGraphRuntime.js', false],
];

/** The runtime's own answer, asked from inside its closure. */
function normalRootsOf(folder, output, config, page) {
    const element = (id) => ({ id, setAttribute() {}, getAttribute: () => null, querySelectorAll: () => [], addEventListener() {} });
    const byId = new Map(page.ids.map((id) => [id, element(id)]));
    const sandbox = {
        console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, clearTimeout() {},
        document: {
            readyState: 'loading',
            addEventListener() {},
            getElementById: (id) => (id === 'codexr-tooling-config-xr-mapping-ui' ? { textContent: JSON.stringify(config) } : byId.get(id) || null),
            querySelector: (selector) => (selector === '.chart' ? byId.get('selected') : null),
            querySelectorAll: (selector) => (selector.includes('data-codexr-normal-visualization') ? page.marked.map((id) => byId.get(id)) : []),
        },
        AFRAME: { components: {}, registerComponent() {} },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    const source = readAssembledRuntime(folder, output);
    const end = source.lastIndexOf('})(typeof window');
    vm.runInNewContext(`${source.slice(0, end)}\nroot.__normalRoots = getNormalVisualizationRoots;\n${source.slice(end)}`, sandbox);
    return Array.from(sandbox.__normalRoots(config), (root) => root.id);
}

for (const [folder, output, withHolder] of RUNTIMES) {
    test(`${folder}: the normal chart is what the config names, selects and marks, once each`, () => {
        const holder = withHolder ? ['holder'] : [];
        const page = { ids: ['holder', 'a', 'b', 'c', 'd', 'e', 'selected', 'marked'], marked: ['marked', 'a'] };
        const config = {
            chartId: 'e', chartEntityId: 'd', chartEntityIds: ['c', 'a'], visualizationEntityIds: ['b', 'gone'],
            normalEntityIds: ['a', ''], normalRootId: 'holder', chartSelector: '.chart',
        };
        assert.deepEqual(normalRootsOf(folder, output, config, page), [...holder, 'a', 'b', 'c', 'd', 'e', 'selected', 'marked']);
        assert.deepEqual(normalRootsOf(folder, output, {}, page), ['marked', 'a']);
        assert.deepEqual(normalRootsOf(folder, output, { chartId: 'gone' }, { ids: [], marked: [] }), []);
    });
}
