const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const { combineMetric } = require(path.join(projectRoot, 'out', 'core', 'analysis', 'utils', 'combinedMetric.js'));
const { evolutionReport, metricsReport } = require(path.join(projectRoot, 'out', 'core', 'agent-context', 'metricReports.js'));

function loadRuntime() {
    const sandbox = { document: { readyState: 'loading', addEventListener() {} }, console, setTimeout, clearTimeout };
    sandbox.window = sandbox;
    vm.runInNewContext(readAssembledRuntime('historical-comparison', 'historicalComparisonRuntime.js'), sandbox);
    return sandbox.CodeXRHistoricalComparisonRuntime.__testing;
}

// Three functions of complexity 4, one of complexity 8, and a file of constants.
const FILES = [
    { relativePath: 'src/a.py', totalLines: 90, functionCount: 3, cyclomaticComplexityNumber: 4, maxComplexity: 6, commentRatio: 0.1, averageMaintainabilityIndex: 60, minMaintainabilityIndex: 50, heat: 0.5 },
    { relativePath: 'src/b.py', totalLines: 10, functionCount: 1, cyclomaticComplexityNumber: 8, maxComplexity: 8, commentRatio: 0.5, averageMaintainabilityIndex: 40, minMaintainabilityIndex: 40, heat: 1 },
    { relativePath: 'src/c.py', totalLines: 0, functionCount: 0, cyclomaticComplexityNumber: 0, maxComplexity: 0, commentRatio: 0, averageMaintainabilityIndex: 0, minMaintainabilityIndex: 0, heat: 0 },
];
const EXPECTED = {
    totalLines: 100,
    functionCount: 4,
    cyclomaticComplexityNumber: 5,
    maxComplexity: 8,
    commentRatio: 0.14,
    averageMaintainabilityIndex: 55,
    minMaintainabilityIndex: 40,
    heat: 0.5,
};

test('a folder adds up its counts, and averages its averages by function and by line', () => {
    for (const [metric, expected] of Object.entries(EXPECTED)) {
        assert.ok(Math.abs(combineMetric(FILES, metric) - expected) < 1e-9, `${metric}: ${combineMetric(FILES, metric)}`);
    }
    assert.equal(combineMetric(FILES, 'neverReported'), null);
    assert.equal(combineMetric([], 'cyclomaticComplexityNumber'), null);
    assert.equal(combineMetric([FILES[2]], 'cyclomaticComplexityNumber'), 0);
    assert.equal(combineMetric([FILES[2]], 'minMaintainabilityIndex'), 0);
});

test('the comparison table of the scene shows the same values as the extension', () => {
    const runtime = loadRuntime();
    const functions = [
        { functionCount: 2, complexity: 3, cyclomaticDensity: 0.2, maxNestingDepth: 1 },
        { functionCount: 2, complexity: 5, cyclomaticDensity: 0.4, maxNestingDepth: 3 },
    ];
    for (const [rows, metrics] of [[FILES, Object.keys(EXPECTED)], [functions, ['complexity', 'cyclomaticDensity', 'maxNestingDepth']]]) {
        const mapping = Object.fromEntries(metrics.map((metric) => [metric, metric]));
        const table = runtime.getMappedMetricDeltas(mapping, { left: rows, right: [] });
        assert.equal(table.length, metrics.length);
        for (const row of table) {
            assert.equal(row.left, combineMetric(rows, row.metric), row.metric);
            assert.equal(row.right, 0);
            assert.equal(row.delta, -row.left);
        }
    }
});

test('the same files in another order are no change', () => {
    const { getMappedMetricDeltas } = loadRuntime();
    const rows = [[0.1, 3], [0.2, 7], [0.3, 9]].map(([value, weight]) => ({ commentRatio: value, totalLines: weight, totalHalsteadBugs: value }));
    const renamed = [...rows].reverse();
    for (const metric of ['commentRatio', 'totalHalsteadBugs']) {
        assert.equal(combineMetric(rows, metric), combineMetric(renamed, metric), metric);
        assert.equal(getMappedMetricDeltas({ x: metric }, { left: rows, right: renamed })[0].delta, 0, metric);
    }
});

test('an agent reads the averages of a folder, not their sum', () => {
    const frames = [{ frame: { date: '2026-01-01', label: 'v1' }, records: FILES }];
    assert.match(evolutionReport(frames, 'src', 'cyclomaticComplexityNumber'), /cyclomaticComplexityNumber=5 over 3 files/);
    assert.match(evolutionReport(frames, 'src', 'totalLines'), /totalLines=100 over 3 files/);
    assert.match(evolutionReport(frames, 'src', 'complexityy'), /complexityy=not measured/);
    const summary = metricsReport(FILES, 'src');
    assert.match(summary, /avg cyclomaticComplexityNumber: 5\n/);
    assert.match(summary, /avg averageMaintainabilityIndex: 55\b/);
    assert.match(summary, /avg commentRatio: 0\.14\b/);
});

test('the comparison table keeps two digits of a small value', () => {
    const { formatMetricValue } = loadRuntime();
    const shown = [[0.234, '0.23'], [0.0042, '0.0042'], [-0.018, '-0.018'], [0, '0'], [4.26, '4.3'], [12, '12'], [1530, '1.5k']];
    for (const [value, text] of shown) {
        assert.equal(formatMetricValue(value), text);
    }
});

test('the git heat of the working copy beside a revision, which has none, is no change', () => {
    const { getMappedMetricDeltas } = loadRuntime();
    const revision = FILES.map((row) => ({ ...row, heat: 0 }));
    const table = getMappedMetricDeltas({ height: 'totalLines', glow: 'heat' }, { left: revision, right: FILES });
    assert.deepEqual(Array.from(table, ({ metric, delta }) => [metric, delta]), [['totalLines', 0]]);
    const { isComparable } = require(path.join(projectRoot, 'out', 'core', 'history', 'historicalEntryChanges.js'));
    assert.equal(isComparable({ metric: 'heat', left: 0, right: 0.5 }), false);
    assert.equal(isComparable({ metric: 'heat', left: 0.2, right: 0.5 }), true);
    assert.equal(isComparable({ metric: 'totalLines', left: 0, right: 5 }), true);
});
