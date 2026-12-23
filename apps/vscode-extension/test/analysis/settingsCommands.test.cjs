'use strict';

/** The Analysis Settings commands against the real settings file. */

const test = require('node:test');
const assert = require('node:assert/strict');

const { withSettingsCommands } = require('../helpers/settingsCommands.cjs');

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
