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

/** The charts and fields that the controller of the scene offers. */
function controllerOf(folder) {
    const html = fs.readFileSync(path.join(folder, 'index.html'), 'utf8');
    return JSON.parse(/<script id="codexr-tooling-config-xr-mapping-ui"[^>]*>(.*?)<\/script>/s.exec(html)[1]);
}

/** What a launch of bars over these two fields leaves in the folder of the visualization. */
async function launchBars(data, inspect, label = 'city', height = 'people') {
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
                dimensionMappings: [{ dimension: 'x_axis', dataField: label }, { dimension: 'height', dataField: height }],
            }, target, 'cities');
            assert.deepEqual(result, { success: true });
        });

        await inspect(target);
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

        const config = controllerOf(target);
        assert.deepEqual(config.dimensions.map(({ id, currentField }) => [id, currentField]), [['x_axis', 'city'], ['height', 'people']]);
        assert.deepEqual(config.dimensions[1].fields, ['people']);
        assert.equal(config.chartEntityId, 'chart', 'and not the entity with its rows, which never becomes a chart to wait for');
    });
});

test('the name of a field may have any character of HTML', async () => {
    const [label, height] = ['the "city" <b>', 'R&D ${cost}'];
    await launchBars([{ [label]: 'Oslo', [height]: 3 }], (target) => {
        const html = fs.readFileSync(path.join(target, 'index.html'), 'utf8');
        const [, chart] = /babia-bars="([^"]*)"/.exec(html);
        assert.match(chart, /x_axis: the &quot;city&quot; &lt;b&gt;;/);
        assert.match(chart, /height: R&amp;D &#36;&#123;cost&#125;;/);
    }, label, height);
});

test('a visualization stored without its scripts gets them when it is opened again', async () => {
    const context = { ...fakeExtensionContext(), extensionPath };
    await launchBars([{ city: 'Madrid', people: 3 }], async (target) => {
        // What 1.2.1 left: the page and the data only, and a page that knows no fields.
        const html = fs.readFileSync(path.join(target, 'index.html'), 'utf8')
            .replace(/<script id="codexr-tooling-config-xr-mapping-ui".*?<\/script>/s, '');
        fs.rmSync(target, { recursive: true });
        fs.mkdirSync(target);
        fs.writeFileSync(path.join(target, 'index.html'), html);
        fs.writeFileSync(path.join(target, 'data.json'), '[{"city":"Madrid","people":3}]');
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            requireOut('core/server/launchServerWithFile.js').launchServerWithFile = async () => ({ success: true });
            const { VisualizationRestorer } = requireOut('features/visualize-data/services/visualizationRestorer.js');
            await new VisualizationRestorer(context).launchVisualization({ name: 'cities', folderPath: target, indexPath: path.join(target, 'index.html'), isValid: true });
        });
        assert.ok(fs.existsSync(path.join(target, 'xrChartMappingUiRuntime.js')));
        assert.deepEqual(controllerOf(target).dimensions.map(({ id, currentField }) => [id, currentField]), [['x_axis', 'city'], ['height', 'people']]);
        assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'data.json'), 'utf8'))[0].treePath, 'Madrid');
    }).finally(() => context.cleanup());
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
    assert.deepEqual(await paths([{ city: 'Oslo', people: 1 }, { city: 'Oslo (2)', people: 1 }, { city: 'Oslo', people: 1 }, { city: 'Oslo', people: 2, treePath: 'Oslo' }]),
        ['Oslo (2)', 'Oslo (2) (2)', 'Oslo (3)', 'Oslo'], 'a path that the data brings is taken too');
});

test('a text among the numbers of the chart is no value, and does not break the others', async () => {
    let rows;
    await launchBars([{ city: 'Oslo', people: 1 }, { city: 'N/A', people: 'N/A' }, { city: 'Rome', people: '3' }, { city: 'Bern', people: '' }], (target) => {
        rows = JSON.parse(fs.readFileSync(path.join(target, 'data.json'), 'utf8'));
    });
    assert.deepEqual(rows.map(({ city, people }) => [city, people]), [['Oslo', 1], ['N/A', null], ['Rome', '3'], ['Bern', '']]);
});

test('the numbers that a spreadsheet wrote as people read them are drawn whole', async () => {
    const drawn = async (people) => {
        let rows;
        await launchBars(people.map((value, index) => ({ city: `City ${index}`, people: value })), (target) => {
            assert.deepEqual(controllerOf(target).dimensions[1].fields, ['people']);
            rows = JSON.parse(fs.readFileSync(path.join(target, 'data.json'), 'utf8')).map((row) => row.people);
        });
        return rows;
    };
    // The towns under a thousand carry no separator: only they were drawn, or the cities as smaller than them.
    assert.deepEqual(await drawn(['3,332,035', '190,633', '78', '-1,204.5', 'N/A', 12]), [3332035, 190633, 78, -1204.5, null, 12]);
    assert.deepEqual(await drawn(['3.332.035', '190.633', '78', '18,5', '']), [3332035, 190633, 78, 18.5, '']);
    assert.deepEqual(await drawn(['604,3', '18', '0,125']), [604.3, 18, 0.125]);
    // France, Poland and Sweden group with a space (Excel writes the narrow one), Switzerland with an apostrophe, India by two.
    assert.deepEqual(await drawn(['3 332 035', '190\u202f633,5', '78', 'N/A']), [3332035, 190633.5, 78, null]);
    assert.deepEqual(await drawn(['32 500', '9 250', '1 041 200']), [32500, 9250, 1041200]);
    assert.deepEqual(await drawn(["3'332'035", '190’633', '78.5']), [3332035, 190633, 78.5]);
    assert.deepEqual(await drawn(['12,34,567', '1,20,300', '78']), [1234567, 120300, 78]);
});

test('a text with commas or dots that is no number stays as it is written', async () => {
    const lists = [{ version: '1.20.3', code: '007', people: '9.250', phone: '612 345 678' }, { version: '1.2.0', code: '010', people: '3', phone: '+34 600 111 222' }];
    await launchBars(lists, (target) => {
        const rows = JSON.parse(fs.readFileSync(path.join(target, 'data.json'), 'utf8'));
        assert.deepEqual(rows.map(({ version, code, people, phone }) => [version, code, people, phone]), [['1.20.3', '007', '9.250', '612 345 678'], ['1.2.0', '010', '3', '+34 600 111 222']]);
    }, 'version');
});

test('thousands of rows with the same text are prepared at once', () => {
    const { prepareRowsForScene } = require('../../out/features/visualize-data/services/jsonText.js');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-rows-'));
    const file = path.join(folder, 'data.json');
    const milliseconds = (rows) => {
        fs.writeFileSync(file, JSON.stringify(Array.from({ length: rows }, (_, value) => ({ country: 'Spain', value }))));
        const start = process.cpuUsage();
        prepareRowsForScene(file);
        const { user, system } = process.cpuUsage(start);
        return (user + system) / 1000;
    };
    try {
        milliseconds(1000);
        // 8 times the rows: it took 64 times as long, 23 seconds for 20,000.
        assert.ok(milliseconds(16000) < Math.max(milliseconds(2000), 10) * 24);
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).at(-1).treePath, 'Spain (2000)');
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
});
