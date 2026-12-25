'use strict';

/**
 * Launching a visualization (features/visualize-data visualizationLauncher):
 * the folder it serves holds everything its page needs to draw the chart.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const extensionPath = path.resolve(__dirname, '..', '..');

/** What a launch of bars over `city` and `people` leaves in the folder of the visualization. */
async function launchBars(data, inspect) {
    const context = { ...fakeExtensionContext(), extensionPath };
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-visualization-'));
    const source = path.join(folder, 'source.json');
    fs.writeFileSync(source, JSON.stringify(data));
    const target = path.join(folder, 'scene');
    fs.mkdirSync(target);
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { VisualizationLauncher } = requireOut('features/visualize-data/services/visualizationLauncher.js');
            const { JsonFieldAnalyzer } = requireOut('features/visualize-data/services/jsonFieldAnalyzer.js');
            const { chartTemplates } = requireOut('core/charts/templateCharts.js');
            const launcher = Object.create(VisualizationLauncher.prototype);
            launcher.context = context;
            const result = await launcher.generateVisualizationFiles({
                selectedChart: chartTemplates.find(({ id }) => id === 'bars'),
                selectedJsonPath: source,
                jsonAnalysis: await JsonFieldAnalyzer.analyzeJsonFile(source),
                dimensionMappings: [{ dimension: 'x_axis', dataField: 'city' }, { dimension: 'height', dataField: 'people' }],
            }, target, 'cities');
            assert.deepEqual(result, { success: true });
        });

        inspect(target);
    } finally {
        context.cleanup();
        fs.rmSync(folder, { recursive: true, force: true });
    }
}

test('the page of a visualization finds every script it loads, and the fields of the data', async () => {
    await launchBars([{ city: 'Madrid', people: 3 }, { city: 'Paris', people: 2 }], (target) => {
        const html = fs.readFileSync(path.join(target, 'index.html'), 'utf8');
        const wanted = [...html.matchAll(/(?:src="|Texture: )\.\/([^"?;]+)/g)].map(([, name]) => name);
        assert.ok(wanted.includes('xrChartMappingUiRuntime.js'), 'the runtime that feeds the chart is loaded');
        assert.deepEqual(wanted.filter((name) => !fs.existsSync(path.join(target, name))), []);

        const config = JSON.parse(/<script id="codexr-tooling-config-xr-mapping-ui"[^>]*>(.*?)<\/script>/s.exec(html)[1]);
        assert.deepEqual(config.dimensions.map(({ id, currentField }) => [id, currentField]), [['x_axis', 'city'], ['height', 'people']]);
        assert.deepEqual(config.dimensions[1].fields, ['people']);
    });
});

test('every row of the data has its own place in the tree the boats are built from', async () => {
    const paths = async (data) => {
        let rows;
        await launchBars(data, (target) => { rows = JSON.parse(fs.readFileSync(path.join(target, 'data.json'), 'utf8')); });
        return rows.map((row) => row.treePath);
    };
    assert.deepEqual(await paths([{ city: 'Rome/Lazio', people: 1 }, { city: 'Oslo', people: 2 }, { city: 'Oslo', people: 3 }, { people: 4 }]),
        ['Rome-Lazio', 'Oslo', 'Oslo (2)', 'Row 4']);
    assert.deepEqual(await paths([{ city: 'Oslo', people: 2, treePath: 'europe/Oslo' }]), ['europe/Oslo']);
    assert.deepEqual(await paths({ city: 'Oslo', people: 2 }), ['Oslo'], 'one object is one row');
});
