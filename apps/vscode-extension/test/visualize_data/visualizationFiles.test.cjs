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

test('the page of a visualization finds every script it loads, and the fields of the data', async () => {
    const context = { ...fakeExtensionContext(), extensionPath };
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-visualization-'));
    const source = path.join(folder, 'source.json');
    fs.writeFileSync(source, '[{"city":"Madrid","people":3},{"city":"Paris","people":2}]');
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

        const html = fs.readFileSync(path.join(target, 'index.html'), 'utf8');
        const wanted = [...html.matchAll(/(?:src="|Texture: )\.\/([^"?;]+)/g)].map(([, name]) => name);
        assert.ok(wanted.includes('xrChartMappingUiRuntime.js'), 'the runtime that feeds the chart is loaded');
        assert.deepEqual(wanted.filter((name) => !fs.existsSync(path.join(target, name))), []);

        const config = JSON.parse(/<script id="codexr-tooling-config-xr-mapping-ui"[^>]*>(.*?)<\/script>/s.exec(html)[1]);
        assert.deepEqual(config.dimensions.map(({ id, currentField }) => [id, currentField]), [['x_axis', 'city'], ['height', 'people']]);
        assert.deepEqual(config.dimensions[1].fields, ['people']);
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
});
