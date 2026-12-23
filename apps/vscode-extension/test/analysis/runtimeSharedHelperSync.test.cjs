/**
 * collectConfiguredIds and uniqueElements, which the analysis-mode,
 * dependency-graph and historical-comparison XR runtimes share. They were three
 * copies until XR-5 (#1242) moved them to the common runtime; the input tables
 * below, which kept the copies in step, are the specification of the shared
 * ones. A copy that comes back anywhere under templates/ is reported too.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { inspect, isDeepStrictEqual } = require('node:util');
const { requireAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');
const { collectFiles, readSource } = require('../helpers/sourceText.cjs');

const common = requireAssembledRuntime('common', 'codexrCommonRuntime.js');

const HELPERS = [
    { name: 'collectConfiguredIds', table: collectConfiguredIdsTable },
    { name: 'uniqueElements', table: uniqueElementsTable },
];

// --- shared input tables -------------------------------------------------

function collectConfiguredIdsTable() {
    return [
        { title: 'a scalar id', args: [{ chartId: 'chart-1' }, ['chartId']], expected: ['chart-1'] },
        { title: 'an array of ids', args: [{ chartEntityIds: ['a', 'b'] }, ['chartEntityIds']], expected: ['a', 'b'] },
        {
            title: 'the key list, not the config, sets the order',
            args: [{ chartId: 'c', normalEntityIds: ['a', 'b'] }, ['normalEntityIds', 'chartId']],
            expected: ['a', 'b', 'c'],
        },
        {
            title: 'keys the config does not have are skipped',
            args: [{ chartId: 'c' }, ['normalRootId', 'chartId', 'dataEntityId']],
            expected: ['c'],
        },
        { title: 'no keys, no ids', args: [{ chartId: 'c' }, []], expected: [] },
        {
            // Callers that need distinct ids de-duplicate afterwards; the helper
            // itself reports every configured occurrence.
            title: 'an id repeated within and across keys is reported every time',
            args: [{ chartEntityIds: ['a', 'a'], chartEntityId: 'a' }, ['chartEntityIds', 'chartEntityId']],
            expected: ['a', 'a', 'a'],
        },
        {
            title: 'falsy entries of an array are dropped',
            args: [{ ids: ['', null, undefined, 0, false, NaN, 'x'] }, ['ids']],
            expected: ['x'],
        },
        {
            title: 'falsy scalars are dropped',
            args: [{ a: '', b: 0, c: null, d: false, e: undefined, f: NaN, g: 'kept' }, ['a', 'b', 'c', 'd', 'e', 'f', 'g']],
            expected: ['kept'],
        },
        { title: 'an empty array contributes nothing', args: [{ ids: [], id: 'x' }, ['ids', 'id']], expected: ['x'] },
        {
            title: 'ids that are not strings are stringified',
            args: [{ ids: [7, true, 1.5], id: 42 }, ['ids', 'id']],
            expected: ['7', 'true', '1.5', '42'],
        },
        {
            title: 'a nested object is stringified whole, never traversed',
            args: [{ chart: { id: 'inner' } }, ['chart']],
            expected: ['[object Object]'],
        },
        {
            title: 'a nested array is stringified whole, never flattened',
            args: [{ ids: [['a', 'b'], 'c'] }, ['ids']],
            expected: ['a,b', 'c'],
        },
        { title: 'a null config yields nothing', args: [null, ['chartId']], expected: [] },
        { title: 'an undefined config yields nothing', args: [undefined, ['chartId']], expected: [] },
        { title: 'a config that is not an object yields nothing', args: ['chart-1', ['chartId']], expected: [] },
    ];
}

function uniqueElementsTable() {
    // Stand-ins for DOM elements: identity is what the helper compares.
    const chart = { id: 'chart' };
    const legend = { id: 'legend' };
    const chartTwin = { id: 'chart' };
    return [
        {
            title: 'repeats collapse onto their first occurrence and order is kept',
            args: [[legend, chart, legend, chart]],
            expected: [legend, chart],
        },
        { title: 'identity decides, not structure', args: [[chart, chartTwin, chart]], expected: [chart, chartTwin] },
        {
            title: 'null, undefined and every other falsy entry are dropped',
            args: [[null, chart, undefined, 0, '', false, NaN, legend]],
            expected: [chart, legend],
        },
        { title: 'scalars are compared strictly', args: [['a', 'a', 1, '1', 1]], expected: ['a', 1, '1'] },
        { title: 'a list with nothing to drop comes back whole', args: [[chart, legend]], expected: [chart, legend] },
        { title: 'an empty list', args: [[]], expected: [] },
    ];
}

function sameSequence(actual, expected) {
    return Array.isArray(actual)
        && actual.length === expected.length
        && actual.every((value, index) => value === expected[index]);
}

/** Runs one implementation over a table and returns what it got wrong. */
function tableFailures(implementation, rows) {
    const failures = [];
    for (const row of rows) {
        const argumentsBefore = structuredClone(row.args);
        let actual;
        try {
            actual = implementation(...row.args);
        } catch (error) {
            failures.push(`${row.title}: threw ${error}`);
            continue;
        }
        if (!sameSequence(actual, row.expected)) {
            failures.push(`${row.title}: expected ${inspect(row.expected)}, got ${inspect(actual)}`);
        }
        // The config is parsed once and shared, and the key lists are literals
        // in the callers: a helper that edits either one corrupts the next call.
        if (!isDeepStrictEqual(row.args, argumentsBefore)) {
            failures.push(`${row.title}: the arguments were modified`);
        }
    }
    return failures;
}

for (const helper of HELPERS) {
    test(`${helper.name} returns the results of the shared input table`, () => {
        assert.deepEqual(tableFailures(common[helper.name], helper.table()), []);
    });

    test(`${helper.name} is defined in the common runtime and nowhere else under templates/`, () => {
        const definition = new RegExp(`(?<![\\w$.])function\\s+${helper.name}\\s*\\(|(?<![\\w$])${helper.name}\\s*[:=]\\s*(?:async\\s+)?(?:function\\b|\\(|[A-Za-z_$][\\w$]*\\s*=>)`);
        const owners = collectFiles('templates', { extensions: ['.js', '.html'] }).filter((file) => definition.test(readSource(file)));
        assert.deepEqual(owners, ['templates/components/common/codexrCommonRuntime/normalChart.js']);
    });
}

test('the shared input tables accept a faithful rewrite of each helper and reject the plausible wrong ones', () => {
    const configuredValues = (config, key) => [].concat(config?.[key] ?? []);
    const rewrites = {
        collectConfiguredIds: {
            faithful: (config, keys) => keys.flatMap((key) => configuredValues(config, key).filter(Boolean).map(String)),
            wrong: {
                'de-duplicates': (config, keys) => [...new Set(keys.flatMap((key) => configuredValues(config, key).filter(Boolean).map(String)))],
                'does not stringify': (config, keys) => keys.flatMap((key) => configuredValues(config, key).filter(Boolean)),
                'only drops null and undefined': (config, keys) => keys.flatMap((key) => configuredValues(config, key).filter((id) => id !== null && id !== undefined).map(String)),
                'flattens nested arrays': (config, keys) => keys.flatMap((key) => configuredValues(config, key).flat(Infinity).filter(Boolean).map(String)),
                'follows the config key order': (config, keys) => Object.keys(config || {})
                    .filter((key) => keys.includes(key))
                    .flatMap((key) => configuredValues(config, key).filter(Boolean).map(String)),
                'requires a config object': (config, keys) => keys.flatMap((key) => [].concat(config[key] ?? []).filter(Boolean).map(String)),
                'consumes the key list': (config, keys) => {
                    const ids = [];
                    while (keys.length > 0) {
                        ids.push(...configuredValues(config, keys.shift()).filter(Boolean).map(String));
                    }
                    return ids;
                },
            },
        },
        uniqueElements: {
            faithful: (elements) => [...new Set(elements)].filter(Boolean),
            wrong: {
                'keeps falsy entries': (elements) => elements.filter((element, index) => elements.indexOf(element) === index),
                'compares by structure': (elements) => {
                    const seen = new Set();
                    return elements.filter((element) => {
                        const key = JSON.stringify(element);
                        return !!element && !seen.has(key) && !!seen.add(key);
                    });
                },
                'keeps the last occurrence': (elements) => elements.filter((element, index) => !!element && elements.lastIndexOf(element) === index),
                'de-duplicates in place': (elements) => {
                    for (let index = elements.length - 1; index >= 0; index -= 1) {
                        if (!elements[index] || elements.indexOf(elements[index]) !== index) {
                            elements.splice(index, 1);
                        }
                    }
                    return elements;
                },
            },
        },
    };

    for (const helper of HELPERS) {
        const { faithful, wrong } = rewrites[helper.name];

        // The tables pin results, not the shape of the implementation.
        assert.deepEqual(tableFailures(faithful, helper.table()), []);
        for (const [flaw, implementation] of Object.entries(wrong)) {
            assert.notEqual(
                tableFailures(implementation, helper.table()).length,
                0,
                `no row of the ${helper.name} table notices an implementation that ${flaw}`,
            );
        }
    }
});
