/**
 * The complexity bands of both LivePanels, at every boundary: the counts, the
 * donut and bar segments, and the class of each row and cell. The two panels
 * draw the same 5 / 10 / 20 ladder; this pins what each one shows of it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const templates = path.resolve(__dirname, '..', '..', 'templates');
const sharedDir = path.join(templates, 'components', 'livepanel');
const SIZES = [0, 512, 2048, 5 * 1024 * 1024];
const CCNS = [0, 1, 5, 5.5, 6, 10, 10.5, 11, 20, 20.5, 21];

/** Runs one panel's bundle over a fake page and records what it gives its charts and tables. */
function loadPanel(script) {
    const elements = new Map();
    const element = (id) => {
        if (!elements.has(id)) {
            elements.set(id, { id, style: {}, textContent: '', get innerHTML() { return this.textContent; }, set innerHTML(html) {}, classList: { add() {}, remove() {}, contains: () => false }, setAttribute() {}, appendChild() {}, addEventListener() {} });
        }
        return elements.get(id);
    };
    const sandbox = {
        console: { log() {}, warn() {}, error(...args) { throw new Error(args.join(' ')); } },
        document: { getElementById: element, createElement: () => element('created'), addEventListener() {}, head: element('head'), body: element('body'), documentElement: {} },
        localStorage: { getItem: () => null, setItem() {} },
        setTimeout: () => 0,
        clearTimeout() {},
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.addEventListener = () => {};
    const context = vm.createContext(sandbox);
    const shared = fs.readdirSync(sharedDir).filter((name) => name.endsWith('.js')).sort().map((name) => path.join(sharedDir, name));
    for (const file of [...shared, path.join(templates, 'analysis_livePanel', script)]) {
        vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: path.basename(file) });
    }
    const charts = {};
    const tables = {};
    sandbox.record = (id, segments) => { charts[id] = segments.map((s) => [s.label, s.value, s.colorClass, s.detail].filter((v) => v !== undefined).join(' | ')); };
    sandbox.recordTable = (id, options, rows) => { tables[id] = { options, rows }; };
    vm.runInContext(`
        for (const name of ['CodexrDonutChart', 'CodexrBarChart']) {
            const stub = class { constructor(id) { this.id = id; } setData(segments) { record(this.id, segments); } };
            if (name === 'CodexrDonutChart') { CodexrDonutChart = stub; } else { CodexrBarChart = stub; }
        }
        upsertDataTable = recordTable;`, context);
    const text = (...ids) => ids.map((id) => String(element(id).textContent));
    return { run: (code) => vm.runInContext(code, context), charts: () => JSON.parse(JSON.stringify(charts)), tables, text };
}

test('directory LivePanel: a file goes to the same band in the counts, the donut, the bars and its row', () => {
    const { run, charts, tables, text } = loadPanel('directory/directoryAnalysismain.js');
    run(`fileData = ${JSON.stringify(CCNS)}.map((ccn, i) => ({ fileName: 'f' + i, cyclomaticComplexityNumber: ccn }));
        updateComplexityDistribution(); updateComplexityOverview(); renderFileDetailsTable();`);
    assert.deepEqual(text('simple-count', 'moderate-count', 'complex-count', 'very-complex-count'), ['3', '3', '3', '2']);
    assert.deepEqual(charts(), {
        'complexity-distribution-chart': ['Low (≤5) | 3 | codexr-status-good', 'Medium (6-10) | 3 | codexr-status-warning', 'High (11-20) | 3 | codexr-status-serious', 'Critical (>20) | 2 | codexr-status-critical'],
        'complexity-chart': ['Low (≤5) | 3 | codexr-status-good | files', 'Medium (6-10) | 3 | codexr-status-warning | files', 'High (11-20) | 3 | codexr-status-serious | files', 'Critical (>20) | 2 | codexr-status-critical | files'],
    });
    const { options, rows } = tables['file-details-table'];
    assert.deepEqual([...rows].map((row) => options.rowClass(row).replace('-complexity', '')),
        ['low', 'low', 'low', 'medium', 'medium', 'medium', 'high', 'high', 'high', 'critical', 'critical']);

    run('fileData = []; updateComplexityDistribution();');
    assert.deepEqual(text('simple-count', 'moderate-count', 'complex-count', 'very-complex-count'), ['0', '0', '0', '0']);
    assert.deepEqual(charts()['complexity-distribution-chart'].map((segment) => segment.split(' | ')[1]), ['0', '0', '0', '0'], 'the donut empties with the counts');
});

test('file LivePanel: the density section empties when the file loses its functions', () => {
    const { run, text } = loadPanel('file/fileAnalysismain.js');
    const ids = ['highest-density-function', 'highest-density-value', 'lowest-density-function', 'lowest-density-value', 'high-density-count', 'high-density-warning', 'density-simple-count', 'density-moderate-count', 'density-high-count', 'density-very-high-count'];
    run(`analysisData = { functions: [{ name: 'hot', complexity: 9, lineCount: 3 }] }; renderDensityVisualization();`);
    assert.deepEqual(text(...ids), ['hot', '3.000', 'hot', '3.000', '1', '1 function needs attention', '0', '0', '0', '1']);
    run('analysisData = { functions: [] }; renderDensityVisualization();');
    assert.deepEqual(text(...ids), ['-', '-', '-', '-', '0', 'No functions to analyze', '0', '0', '0', '0']);
});

test('file LivePanel: a function goes to the same band in its bar, its row and its CCN cell', () => {
    const { run, charts, tables, text } = loadPanel('file/fileAnalysismain.js');
    const functions = CCNS.map((ccn, i) => ({ name: `f${i}`, complexity: ccn, lineStart: 1, lineEnd: 2, parameters: 0 }));
    run(`analysisData = { functions: ${JSON.stringify(functions)} }; renderTopFunctionsChart(); renderFunctionsTable(); renderDistribution();`);
    const bands = ['low', 'low', 'low', 'medium', 'medium', 'medium', 'high', 'high', 'high', 'critical', 'critical'];
    const { options, rows } = tables['functions-table'];
    assert.deepEqual([...rows].map((row) => options.rowClass(row)), bands.map((band) => `${band}-complexity`));
    const cell = { low: 'simple', medium: 'moderate', high: 'complex', critical: 'critical' };
    const ccnColumn = [...options.columns].find((column) => column.key === 'complexity');
    assert.deepEqual([...rows].map((row) => ccnColumn.render(row)), CCNS.map((ccn, i) => `<span class="complexity ${cell[bands[i]]}">${ccn}</span>`));
    const color = { low: 'good', medium: 'warning', high: 'serious', critical: 'critical' };
    assert.deepEqual(charts()['top-functions-chart'].map((segment) => segment.split(' | ')[2]),
        bands.slice(1).reverse().map((band) => `codexr-status-${color[band]}`));
    // The donut counts whole CCN values only: 5.5, 10.5 and 20.5 cannot come from a function.
    assert.deepEqual(text('simple-count', 'moderate-count', 'complex-count', 'very-complex-count'), ['2', '2', '2', '1']);
});

test('file LivePanel: a file without functions shows its name, language and lines', async () => {
    const { run, text } = loadPanel('file/fileAnalysismain.js');
    const summary = { fileName: 'settings.py', language: 'Python', totalLines: 40, codeLines: 30, commentLines: 4, blankLines: 6, classCount: 2, functionCount: 0, fileSizeBytes: 900 };
    const files = { './data.json': [], './file-summary.json': [summary] };
    run(`fetch = async (url) => ({ ok: true, json: async () => (${JSON.stringify(files)})[url.split('?')[0]] }); loadAnalysisData();`);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(text('file-name', 'file-language', 'total-lines', 'code-lines', 'comment-lines', 'blank-lines', 'class-count', 'function-count', 'file-size'),
        ['settings.py', 'Python', '40', '30', '4', '6', '2', '0', '900 B']);
});

test('both LivePanels write a file size the same way', () => {
    const directory = loadPanel('directory/directoryAnalysismain.js');
    directory.run('fileData = []; renderFileDetailsTable();');
    const sizeColumn = [...directory.tables['file-details-table'].options.columns].find((column) => column.key === 'fileSizeBytes');
    const file = loadPanel('file/fileAnalysismain.js');
    const expected = ['0 KB', '512 B', '2.0 KB', '5.00 MB'];
    assert.deepEqual(SIZES.map((fileSizeBytes) => sizeColumn.render({ fileSizeBytes })), expected);
    assert.deepEqual(SIZES.map((fileSizeBytes) => {
        file.run(`analysisData = { fileSizeBytes: ${fileSizeBytes} }; renderBasicMetrics();`);
        return file.text('file-size')[0];
    }), expected);
});

test('directory LivePanel: 4,365 lines read the same in a browser in German, next to 35.4 %', () => {
    const { run, tables, text } = loadPanel('directory/directoryAnalysismain.js');
    run(`const inBrowser = Number.prototype.toLocaleString;
        Number.prototype.toLocaleString = function (locale) { return inBrowser.call(this, locale || 'de-DE'); };
        fileData = [{ fileName: 'core.py' }];
        analysisData = { summary: { totalLines: 4365, totalComments: 1544, totalBlankLines: 1774, averageComplexity: 4.5, minMaintainabilityIndex: 22.7 } };
        updateSummary(); renderFileDetailsTable();`);
    assert.deepEqual(text('total-lines', 'total-comments', 'total-blank-lines'), ['4,365', '1,544', '1,774']);
    const lines = tables['file-details-table'].options.columns.find((column) => column.key === 'totalLines');
    assert.equal(lines.render({ totalLines: 4365 }), '4,365');
});
