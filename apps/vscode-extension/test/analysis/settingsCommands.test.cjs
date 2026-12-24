'use strict';

/**
 * The Analysis Settings commands against the real settings file.
 *
 * The walk at the end goes through every command and keeps, in
 * settingsCommands.golden.json, what a person sees and what is stored: the
 * questions with all their rows, the messages, the settings that changed, the
 * redraws and the rows of the sidebar. Written before ANA-3 put the settings in
 * one table. To accept a wanted change:
 *
 *   CODEXR_WRITE_SETTINGS_GOLDEN=1 node --test test/analysis/settingsCommands.test.cjs
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { withSettingsCommands } = require('../helpers/settingsCommands.cjs');

const MAP_FILE = 'codeXR.analysis.selectDimensionMappingFile';
const MAP_DIRECTORY = 'codeXR.analysis.selectDimensionMappingDirectory';
const RESET = ['codeXR.analysis.resetToDefaults', ['Reset to Defaults']];

test('ANA-B2: choosing a delay leaves auto-analysis off when the person turned it off', async () => {
    await withSettingsCommands(async ({ run, stored }) => {
        await run('codeXR.analysis.toggleAutoAnalysisEnabled');
        assert.equal(stored().autoAnalysisDelay.autoAnalysisEnabled, false);

        await run('codeXR.analysis.selectAutoAnalysisDelay', ['3 Seconds']);
        assert.deepEqual(stored().autoAnalysisDelay, { type: '3s', autoAnalysisEnabled: false });

        await run('codeXR.analysis.selectAutoAnalysisDelay', ['Custom Value...', '700']);
        assert.deepEqual(stored().autoAnalysisDelay, { type: 'Custom', customMs: 700, autoAnalysisEnabled: false });
    });
});

for (const [command, read] of [
    ['codeXR.analysis.toggleAnalysisFileMode', (config) => config.analysisFileMode],
    ['codeXR.analysis.toggleViewTheme', (config) => config.viewTheme],
    ['codeXR.analysis.toggleAutoAnalysisEnabled', (config) => config.autoAnalysisDelay.autoAnalysisEnabled],
]) {
    test(`ANA-B3: ${command} toggles the stored value after a reset`, async () => {
        await withSettingsCommands(async ({ run, stored }) => {
            const byDefault = read(stored());
            await run(command);
            const toggled = read(stored());
            assert.notEqual(toggled, byDefault);

            await run(...RESET);
            assert.equal(read(stored()), byDefault);
            await run(command);
            assert.equal(read(stored()), toggled, 'the first click after the reset works');
        });
    });
}

test('ANA-B4: Reset to Defaults stores the defaults of a new installation', async () => {
    await withSettingsCommands(async ({ run, stored }) => {
        const fresh = stored();
        await run('codeXR.analysis.toggleViewTheme');
        await run('codeXR.analysis.toggleAutoAnalysisEnabled');
        await run('codeXR.analysis.selectChartTypeDirectory', ['Pie Chart']);
        await run('codeXR.analysis.selectLanguageGroupSecondarySorting', ['None']);
        assert.notDeepEqual(stored(), fresh);

        await run(...RESET);
        assert.deepEqual(stored(), fresh);
    });
});

for (const [command, answers, failure, args] of [
    ['codeXR.analysis.toggleAnalysisFileMode', [], 'Failed to toggle analysis file mode: Error: disk full'],
    ['codeXR.analysis.selectAnalysisDirectoryMode', ['LivePanel'], 'Failed to select directory analysis mode: disk full'],
    ['codeXR.analysis.toggleViewTheme', [], 'Failed to toggle view theme: Error: disk full'],
    ['codeXR.analysis.toggleAutoAnalysisEnabled', [], 'Failed to toggle auto-analysis state: Error: disk full'],
    ['codeXR.analysis.selectAutoAnalysisDelay', ['5 Seconds'], 'Failed to set auto-analysis delay to 5s: Error: disk full'],
    ['codeXR.analysis.selectAutoAnalysisDelay', ['Custom Value...', '5'], 'Failed to set custom auto-analysis delay: Error: disk full'],
    ['codeXR.analysis.selectChartTypeFile', ['Pie Chart'], 'Failed to select chart type: disk full'],
    ['codeXR.analysis.selectChartTypeDirectory', ['Pie Chart'], 'Failed to select chart type: disk full'],
    [MAP_FILE, ['Nesting', 'Proceed'], 'Failed to select dimension mapping: disk full', ['color']],
    [MAP_DIRECTORY, ['Nesting'], 'Failed to show dimension mapping selection: disk full', ['color']],
    ['codeXR.analysis.resetToDefaults', ['Reset to Defaults'], 'Failed to reset to defaults: disk full'],
]) {
    test(`${command} says so when the setting cannot be saved`, async () => {
        await withSettingsCommands(async ({ fake, run, storage, stored }) => {
            const before = stored();
            storage.saveConfiguration = async () => { throw new Error('disk full'); };
            await run(command, answers, args);
            const said = fake.messages.filter(({ kind }) => kind !== 'warning').map(({ kind, message }) => [kind, message]);
            assert.deepEqual(said, [['error', failure]]);
            assert.deepEqual(stored(), before);
        });
    });
}

const goldenPath = path.join(__dirname, 'settingsCommands.golden.json');

/** [command (or values stored directly), answers (the label of a row or button, or a text; undefined cancels), arguments]. */
const WALK = [
    ['codeXR.analysis.toggleAnalysisFileMode'],
    ['codeXR.analysis.toggleAnalysisFileMode'],
    ['codeXR.analysis.toggleAnalysisFileMode'],
    ...[undefined, 'LivePanel', 'LivePanel Deep', 'XR', 'XR Deep'].map((row) => ['codeXR.analysis.selectAnalysisDirectoryMode', [row]]),
    ['codeXR.analysis.toggleViewTheme'],
    ['codeXR.analysis.toggleViewTheme'],
    ['codeXR.analysis.toggleViewTheme'],
    ...[undefined, '1 Second', '3 Seconds', '5 Seconds', '10 Seconds', 'Real Time (0s)'].map((row) => ['codeXR.analysis.selectAutoAnalysisDelay', [row]]),
    ...[undefined, '0', '1234', '20000'].map((text) => ['codeXR.analysis.selectAutoAnalysisDelay', ['Custom Value...', text]]),
    ['codeXR.analysis.toggleAutoAnalysisEnabled'],
    ['codeXR.analysis.toggleAutoAnalysisEnabled'],
    ['codeXR.analysis.selectChartTypeFile', [undefined]],
    ['codeXR.analysis.selectChartTypeFile', ['Pie Chart']],
    [MAP_FILE, [undefined], ['size']],
    [MAP_FILE, ['Lines'], ['size']],
    [MAP_FILE, ['Function'], ['key']],
    [MAP_FILE, ['$(clear-all) Clear mapping'], ['size']],
    [MAP_FILE, [], ['no-such-dimension']],
    ['codeXR.analysis.selectChartTypeFile', ['Babia Boats']],
    [MAP_FILE, ['Lines', 'Cancel'], ['area']],
    [MAP_FILE, ['Lines', 'Proceed'], ['area']],
    [MAP_FILE, ['$(circle-slash) None'], ['windows']],
    ['codeXR.analysis.selectChartTypeDirectory', [undefined]],
    ['codeXR.analysis.selectChartTypeDirectory', ['Pie Chart']],
    [MAP_DIRECTORY, ['Lines'], ['size']],
    [MAP_DIRECTORY, [], ['no-such-dimension']],
    ['codeXR.analysis.selectLanguageGroupPrimarySorting', [undefined]],
    ['codeXR.analysis.selectLanguageGroupPrimarySorting', ['Alphabetical Descending']],
    ['codeXR.analysis.selectLanguageGroupPrimarySorting', ['File Count Descending']],
    ['codeXR.analysis.selectLanguageGroupSecondarySorting', [undefined]],
    ['codeXR.analysis.selectLanguageGroupSecondarySorting', ['Alphabetical Descending']],
    ['codeXR.analysis.selectLanguageGroupPrimarySorting', ['Alphabetical Ascending']],
    ['codeXR.analysis.selectLanguageGroupSecondarySorting', ['File Count Ascending']],
    ['codeXR.analysis.selectLanguageGroupSecondarySorting', ['None']],
    ['codeXR.analysis.selectFilesSorting', [undefined]],
    ['codeXR.analysis.selectFilesSorting', ['Last Modified Descending (Newest First)']],
    ['codeXR.analysis.loadProfile'],
    ['codeXR.analysis.deleteProfile'],
    ['codeXR.analysis.saveProfile', [undefined]],
    ['codeXR.analysis.saveProfile', [' Mine ']],
    ['codeXR.analysis.saveProfile', ['Mine', 'Cancel']],
    ['codeXR.analysis.saveProfile', ['Mine', 'Overwrite']],
    ['codeXR.analysis.resetToDefaults', ['Cancel']],
    ['codeXR.analysis.resetToDefaults', ['Reset to Defaults']],
    ['codeXR.analysis.loadProfile', ['Mine', 'Cancel']],
    ['codeXR.analysis.loadProfile', ['Mine', 'Load Profile']],
    ['codeXR.analysis.deleteProfile', [undefined]],
    ['codeXR.analysis.deleteProfile', ['Mine', 'Delete Profile']],
    // Mappings the pickers do not offer, as an edited profile may bring them.
    [{ chartTypeFile: 'boats', dimensionMappingFile: { area: 'lineCount', height: 'lineCount', color: 'complexity', windows: 'functionName', glow: 'gone' } }],
    [{ chartTypeFile: 'pie', dimensionMappingFile: { key: 'complexity', extra: 'complexity' }, chartTypeDirectory: 'no-such-chart' }],
];

const INPUTS = ['', ' ', 'abc', '-1', '0', '20000', '20001', 'a/b', 'a:b'];

/** What a question shows, with what it answers to a few texts in place of its validator. */
function describeDialog({ kind, items, options }) {
    const { validateInput, ...shown } = options;
    return {
        kind,
        ...shown,
        ...(items ? { rows: items.map(({ label, description, detail }) => [label, description?.replace(/^Saved: .*/, 'Saved: <date>'), detail]) } : {}),
        ...(validateInput ? { validates: INPUTS.map((text) => [text, validateInput(text)]) } : {}),
    };
}

function changes(before, after) {
    return Object.fromEntries(Object.keys({ ...before, ...after })
        .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
        .map((key) => [key, after[key]]));
}

test('every settings command asks, stores, says and redraws the same', async () => {
    await withSettingsCommands(async ({ fake, context, requireOut, run, storage, stored, refreshes }) => {
        const { AnalysisSettingsSubsectionProvider } = requireOut('features/analysis/sections/settings/analysisSettingsSubsectionProvider.js');
        const sidebar = new AnalysisSettingsSubsectionProvider(context);
        const rows = async () => {
            const drawn = {};
            for (const row of await sidebar.getChildren()) {
                for (const item of [row, ...await sidebar.getSettingChildren(row)]) {
                    drawn[item.contextValue] = [
                        item.label, item.description, item.tooltip, item.iconPath?.id, item.iconPath?.color?.id,
                        item.command?.command, item.command?.title, item.command?.arguments, item.collapsibleState, item.analysisItemType,
                    ];
                }
            }
            return drawn;
        };

        let drawn = await rows();
        const steps = [{ step: 'start', stored: stored(), rows: drawn }];
        for (const [command, answers = [], args = []] of WALK) {
            const before = stored();
            const redraws = refreshes();
            fake.dialogs.length = 0;
            fake.messages.length = 0;
            await (typeof command === 'string' ? run(command, answers, args) : storage.updateConfiguration(command));
            const now = await rows();
            steps.push({
                step: [(typeof command === 'string' ? command : 'stored directly').replace('codeXR.analysis.', ''), ...args, ...answers.map((answer) => answer ?? '(cancel)')].join(' > '),
                dialogs: fake.dialogs.map(describeDialog),
                messages: fake.messages.map(({ kind, message, items }) => [kind, message, ...items]),
                stored: changes(before, stored()),
                redraws: refreshes() - redraws,
                rows: changes(drawn, now),
            });
            drawn = now;
        }

        const serialized = `[\n${steps.map((step) => JSON.stringify(step)).join(',\n')}\n]\n`;
        if (process.env.CODEXR_WRITE_SETTINGS_GOLDEN === '1') {
            fs.writeFileSync(goldenPath, serialized);
        }
        assert.deepEqual(JSON.parse(serialized), JSON.parse(fs.readFileSync(goldenPath, 'utf8')));
    });
});

test('ANA-B10: a custom delay of 0 ms waits 0 ms, as the setting shows', async () => {
    await withSettingsCommands(async ({ requireOut, run, stored }) => {
        const { ConfigurationConverter } = requireOut('core/analysis/watchers/configurationConverter.js');
        const wait = () => ConfigurationConverter.convertToMilliseconds(stored().autoAnalysisDelay);
        for (const [text, milliseconds] of [['0', 0], ['700', 700]]) {
            await run('codeXR.analysis.selectAutoAnalysisDelay', ['Custom Value...', text]);
            assert.equal(wait(), milliseconds);
        }
        assert.equal(ConfigurationConverter.convertToMilliseconds({ type: 'Custom', autoAnalysisEnabled: true }), 3000, 'no value stored');
    });
});
