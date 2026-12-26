'use strict';

/**
 * The two chart-type settings (chartTypeSetting 'file' and 'directory'),
 * executed from out/ under the fake vscode with the real chart registry and a
 * recording storage: the row each draws, the quick pick, what a pick writes to
 * storage, and the refusals. Their texts differ on purpose.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

/** A storage that records every call and answers getters from `values`. */
function recordingStorage(values) {
    const calls = [];
    const storage = new Proxy({}, {
        get(_target, name) {
            return async (...args) => {
                calls.push(args.length > 0 ? [name, ...args] : [name]);
                if (values[name] instanceof Error) {
                    throw values[name];
                }
                return values[name];
            };
        },
    });
    return { storage, calls };
}

async function withSetting(target, values, body, fakeRegistry) {
    const fake = createFakeVscode();
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { chartTypeSetting } = requireOut('features/analysis/sections/settings/chartTypeSettings.js');
            const { chartTemplates } = requireOut('core/charts/templateCharts.js');
            const { storage, calls } = recordingStorage(values);
            const setting = chartTypeSetting(target, storage, fakeRegistry);
            let refreshes = 0;
            const [command, ...others] = setting.commands(() => { refreshes += 1; });
            assert.deepEqual(others, []);
            await body({ setting, command, calls, fake, charts: chartTemplates, refreshes: () => refreshes });
        });
    } finally {
        context.cleanup();
    }
}

function plainItem(item) {
    return {
        label: item.label,
        collapsibleState: item.collapsibleState,
        command: item.command,
        icon: { id: item.iconPath.id, color: item.iconPath.color.id },
        tooltip: item.tooltip,
        description: item.description,
        contextValue: item.contextValue,
    };
}

const FILE_VALUES = { getAnalysisFileMode: 'LivePanel', getChartTypeFile: 'boats' };
const DIRECTORY_VALUES = { getAnalysisDirectoryMode: 'XRDeep', getDirectoryChartType: 'boats' };

test('file: the row names the chart and always says "for XR mode"', async () => {
    await withSetting('file', FILE_VALUES, async ({ setting, charts }) => {
        const { name } = charts.find(({ id }) => id === 'boats');
        assert.deepEqual(plainItem(await setting.row()), {
            label: `Chart Type (File): ${name}`,
            collapsibleState: 0,
            command: { command: 'codeXR.analysis.selectChartTypeFile', title: 'Select Chart Type for File Analysis', arguments: [] },
            icon: { id: 'graph', color: 'charts.purple' },
            tooltip: `Current chart type: ${name} for LivePanel mode. Click to change chart type.`,
            description: `${name} for XR mode`,
            contextValue: 'chartTypeFileSetting',
        });
    });
    await withSetting('file', { ...FILE_VALUES, getChartTypeFile: 'nope' }, async ({ setting }) => {
        const item = await setting.row();
        assert.equal(item.label, 'Chart Type (File): nope');
        assert.equal(item.description, 'nope for XR mode');
    });
});

test('directory: the row names the chart and the mode', async () => {
    await withSetting('directory', DIRECTORY_VALUES, async ({ setting, charts }) => {
        const { name } = charts.find(({ id }) => id === 'boats');
        assert.deepEqual(plainItem(await setting.row()), {
            label: `Chart Type (Directory): ${name}`,
            collapsibleState: 0,
            command: { command: 'codeXR.analysis.selectChartTypeDirectory', title: 'Select Chart Type for Directory Analysis', arguments: [] },
            icon: { id: 'graph', color: 'charts.purple' },
            tooltip: `Current chart type: ${name} for XRDeep mode. Click to change chart type.`,
            description: 'XRDeep Mode',
            contextValue: 'chartTypeDirectorySetting',
        });
    });
    await withSetting('directory', { ...DIRECTORY_VALUES, getDirectoryChartType: 'nope' }, async ({ setting }) => {
        assert.equal((await setting.row()).label, 'Chart Type (Directory): Unknown Chart');
    });
});

const PICKS = [
    {
        target: 'file', values: FILE_VALUES, supports: 'XR, LivePanel',
        commandId: 'codeXR.analysis.selectChartTypeFile',
        commandDescription: 'Select chart type for file analysis visualization',
        placeHolder: 'Select a chart type for file analysis visualization',
        title: 'Chart Type Selection for LivePanel Analysis',
        confirmation: (name) => `Chart type set to: ${name} for LivePanel mode`,
        modeRead: ['getAnalysisFileMode'],
    },
    {
        target: 'directory', values: DIRECTORY_VALUES, supports: 'XR, XRDeep, LivePanel, LivePanelDeep',
        commandId: 'codeXR.analysis.selectChartTypeDirectory',
        commandDescription: 'Select chart type for directory analysis visualization',
        placeHolder: 'Select a chart type for directory analysis visualization',
        title: 'Chart Type Selection for XRDeep Directory Analysis',
        confirmation: (name) => `Chart type set to: ${name} for XRDeep directory analysis`,
        modeRead: ['getAnalysisDirectoryMode'],
    },
];

for (const pick of PICKS) {
    test(`${pick.target}: the command, the quick pick with every chart, a pick, a dismissal, an empty registry and a failing save`, async () => {
        await withSetting(pick.target, pick.values, async ({ command, calls, fake, charts, refreshes }) => {
            assert.equal(command.id, pick.commandId);
            assert.equal(command.description, pick.commandDescription);

            fake.queueAnswer(undefined);
            await command.handler();
            assert.equal(fake.dialogs.length, 1);
            const { items, options } = fake.dialogs[0].options;
            assert.ok(items.length > 0);
            assert.deepEqual(items.map(({ label, description, detail }) => ({ label, description, detail })), charts.map((chart) => ({
                label: chart.name, description: chart.description, detail: `Category: ${chart.category} | Supports: ${pick.supports}`,
            })));
            assert.deepEqual(options, { placeHolder: pick.placeHolder, title: pick.title, canPickMany: false });
            assert.deepEqual(calls, [pick.modeRead]);
            assert.deepEqual(fake.messages, []);
            assert.equal(refreshes(), 1);

            calls.length = 0;
            fake.queueAnswer(items[1]);
            await command.handler();
            // The chart is saved with its mapping (#1230).
            assert.deepEqual(calls, [pick.modeRead, ['chooseChart', pick.target, charts[1].id]]);
            assert.deepEqual(fake.messages, [{ kind: 'info', message: pick.confirmation(charts[1].name), items: [] }]);
            assert.equal(refreshes(), 2);
        });

        await withSetting(pick.target, pick.values, async ({ command, calls, fake }) => {
            await command.handler();
            assert.deepEqual(fake.dialogs, []);
            assert.deepEqual(fake.messages, [{ kind: 'error', message: 'No chart templates available', items: [] }]);
            assert.deepEqual(calls, [pick.modeRead]);
        }, { getAllCharts: () => [], getChart: () => undefined });

        await withSetting(pick.target, { ...pick.values, chooseChart: new Error('disk full') }, async ({ command, fake, refreshes }) => {
            fake.queueAnswer({ label: 'x', chart: { id: 'bars', name: 'Bars' } });
            await command.handler();
            assert.deepEqual(fake.messages, [{ kind: 'error', message: 'Failed to select chart type: disk full', items: [] }]);
            assert.equal(refreshes(), 1);
        });
    });
}
