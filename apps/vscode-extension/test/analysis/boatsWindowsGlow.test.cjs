/**
 * Epic #383: babia-boats windows (whole counts) and glow (0-1) as optional
 * dimensions of the mapping model, their defaults, their validation, and the
 * heat a partial re-analysis has to re-derive.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const out = (...segments) => require(['..', '..', 'out', ...segments].join('/'));
const { buildMappingUiSchema, defaultChartMapping, usableMapping, withOptionalDimensionDefaults } = out('core', 'charts', 'processing', 'mappingUiSchema.js');
const { DimensionValidator } = out('core', 'charts', 'processing', 'dimensionValidator.js');
const { chartTemplates } = out('core', 'charts', 'templateCharts.js');
const { renormalizeHeat, upsertXRFiles, removeDeletedFileFromXRFormat } = out('core', 'analysis', 'watchers', 'directoryReanalysisData.js');

const FIELDS = { fileName: 'text', totalLines: 'numeric', functionCount: 'numeric', highComplexityFunctions: 'numeric', averageMaintainabilityIndex: 'numeric', heat: 'numeric', commentRatio: 'numeric' };
const KINDS = { totalLines: 'count', functionCount: 'count', highComplexityFunctions: 'count', heat: 'ratio', commentRatio: 'ratio' };
const boats = chartTemplates.find((chart) => chart.id === 'boats');

test('boats declares windows (count) and glow (ratio) as optional dimensions, written into the chart', () => {
    const windows = boats.dimensions.find((dimension) => dimension.name === 'windows');
    const glow = boats.dimensions.find((dimension) => dimension.name === 'glow');
    assert.deepEqual([windows.dataType, windows.required, glow.dataType, glow.required], ['count', false, 'ratio', false]);
    assert.match(boats.htmlTemplate, /windows: \{\{WINDOWS_FIELD\}\};/);
    assert.match(boats.htmlTemplate, /glow: \{\{GLOW_FIELD\}\}/);
});

test('the controller offers none plus only the fields of the kind Babia accepts', () => {
    const schema = buildMappingUiSchema('boats', { windows: 'highComplexityFunctions', glow: 'heat' }, true, FIELDS, KINDS);
    const byId = Object.fromEntries(schema.dimensions.map((dimension) => [dimension.id, dimension]));
    assert.deepEqual(byId.windows.fields, ['highComplexityFunctions', 'none', 'totalLines', 'functionCount']);
    assert.deepEqual(byId.glow.fields, ['heat', 'none', 'commentRatio']);
    assert.ok(!byId.windows.fields.includes('averageMaintainabilityIndex'), 'a 0-100 score is not a count');
    assert.deepEqual(schema.defaultMappingsByChart.boats.windows, 'highComplexityFunctions');
    assert.deepEqual(schema.defaultMappingsByChart.boats.glow, 'heat');

    const withoutKinds = buildMappingUiSchema('boats', {}, true, FIELDS);
    const glowWithoutKinds = withoutKinds.dimensions.find((dimension) => dimension.id === 'glow');
    assert.deepEqual(glowWithoutKinds.fields, ['none'], 'an old schema without valueKind can only turn it off');
});

test('a mapping saved before windows/glow gets the defaults per analysis kind; a chosen none stays', () => {
    assert.deepEqual(
        withOptionalDimensionDefaults('boats', { area: 'functionCount', height: 'totalLines', color: 'language' }, true),
        { area: 'functionCount', height: 'totalLines', color: 'language', windows: 'highComplexityFunctions', glow: 'heat' },
    );
    assert.deepEqual(
        withOptionalDimensionDefaults('boats', { area: 'parameters', windows: 'none' }, false),
        { area: 'parameters', windows: 'none', glow: 'heat' },
    );
    assert.equal(withOptionalDimensionDefaults('boats', {}, false).windows, 'maxNestingDepth');
    assert.deepEqual(withOptionalDimensionDefaults('bars', { x_axis: 'fileName' }, true), { x_axis: 'fileName' }, 'other charts untouched');
});

test('validation: none turns windows/glow off, a numeric field is accepted, a text field is not', () => {
    const base = [
        { dimension: 'area', dataField: 'functionCount' },
        { dimension: 'height', dataField: 'totalLines' },
        { dimension: 'color', dataField: 'fileName' },
    ];
    const off = DimensionValidator.validateMappings(boats, [...base, { dimension: 'windows', dataField: 'none' }, { dimension: 'glow', dataField: 'none' }], FIELDS);
    assert.deepEqual(off.errors, []);
    const on = DimensionValidator.validateMappings(boats, [...base, { dimension: 'windows', dataField: 'highComplexityFunctions' }, { dimension: 'glow', dataField: 'heat' }], FIELDS);
    assert.deepEqual(on.errors, []);
    const text = DimensionValidator.validateMappings(boats, [...base, { dimension: 'glow', dataField: 'fileName' }], FIELDS);
    assert.deepEqual(text.errors, ["Dimension 'glow' (Glow) requires numeric data, but 'fileName' is text"]);
    const { heat, ...withoutHeat } = FIELDS;
    const stale = DimensionValidator.validateMappings(boats, [...base, { dimension: 'glow', dataField: 'heat' }], withoutHeat);
    assert.equal(heat, 'numeric');
    assert.deepEqual(stale.errors, [], 'a backend without heat leaves glow off instead of failing the analysis');
    assert.ok(stale.warnings.some((warning) => /'heat' is not available.*'glow' stays off/.test(warning)));
    const required = DimensionValidator.validateMappings(boats, [...base.slice(0, 2), { dimension: 'color', dataField: 'heatless' }], FIELDS);
    assert.deepEqual(required.errors, ["Data field 'heatless' is not available for chart type 'Babia Boats'"]);
});

test('heat follows the hottest file after a partial re-analysis or a deletion', () => {
    const data = [
        { filePath: '/p/a.ts', recentCommits: 4, heat: 1 },
        { filePath: '/p/b.ts', recentCommits: 2, heat: 0.5 },
    ];
    // The re-analysis of b.ts alone normalised it against itself.
    upsertXRFiles(data, [{ filePath: '/p/b.ts', recentCommits: 8, heat: 1 }]);
    assert.deepEqual(data.map((entry) => [entry.filePath, entry.heat]), [['/p/a.ts', 0.5], ['/p/b.ts', 1]]);
    removeDeletedFileFromXRFormat(data, '/p/b.ts');
    assert.deepEqual(data.map((entry) => entry.heat), [1]);

    const untouched = [{ filePath: '/p/x.ts', totalLines: 3 }];
    renormalizeHeat(untouched);
    assert.deepEqual(untouched, [{ filePath: '/p/x.ts', totalLines: 3 }], 'rows from an older backend are left alone');
    const cold = [{ recentCommits: 0, heat: 0.4 }];
    renormalizeHeat(cold);
    assert.equal(cold[0].heat, 0);
});

test('#1230 every chart starts with a mapping the launcher accepts, for a folder and for a file', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const source = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'backend', 'src', 'utils', 'xr_field_schema.py'), 'utf8');
    const fieldsOf = (list) => {
        const start = source.search(new RegExp(`^${list}\\b`, 'm'));
        const block = source.slice(start, source.indexOf('\n]', start));
        return Object.fromEntries([...block.matchAll(/_(numeric|text)_field\(\s*"(\w+)"/g)].map(([, type, name]) => [name, type]));
    };
    for (const [list, directory] of [['XR_FILE_FIELDS', false], ['XR_DIRECTORY_FIELDS', true]]) {
        const fields = fieldsOf(list);
        assert.ok(Object.keys(fields).length > 5, list);
        for (const chart of chartTemplates) {
            const mapping = defaultChartMapping(chart.id, directory);
            const result = DimensionValidator.validateMappings(chart, Object.entries(mapping).map(([dimension, dataField]) => ({ dimension, dataField })), fields);
            assert.equal(result.isValid, true, `${chart.id} ${list}: ${result.errors.join(' ')}`);
            assert.deepEqual(usableMapping(chart.id, {}, directory), mapping, 'an empty one recovers');
        }
    }
    assert.deepEqual(usableMapping('bars', { x_axis: 'fileName', y_axis: '' }, true), { x_axis: 'fileName', y_axis: '' }, 'cleared in part by hand: theirs');
});
