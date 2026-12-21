const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * #1113: Code Forecast and Alternative futures are paused (not deleted) so
 * work concentrates on Agent Flow. One switch in the core
 * (core/analysis/launch/pausedFeatures.ts) and its browser mirror in the
 * analysis-mode runtime decide it; these tests pin both, and that every
 * surface reads them.
 */
const projectRoot = path.resolve(__dirname, '..', '..');
const requireOut = (relative) => require(path.join(projectRoot, 'out', ...relative.split('/')));
const read = (relative) => fs.readFileSync(path.join(projectRoot, ...relative.split('/')), 'utf8');

test('the core switch pauses Code Forecast and Alternative futures, nothing else', () => {
    const { PAUSED_FEATURES, isFeaturePaused, pausedFeatureIds, pausedFeatureMessage } = requireOut('core/analysis/launch/pausedFeatures.js');
    assert.deepEqual({ ...PAUSED_FEATURES }, { forecast: true, futures: true });
    assert.deepEqual(pausedFeatureIds(), ['forecast', 'futures']);
    for (const kept of ['agent-flow', 'single', 'dependency-graph', 'historical-compare', 'project-evolution', 'drill-down', 'constructor', '']) {
        assert.equal(isFeaturePaused(kept), false, kept);
    }
    assert.match(pausedFeatureMessage('forecast'), /Code Forecast is paused.*Agent Flow/);
    assert.match(pausedFeatureMessage('futures'), /Alternative futures is paused.*Agent Flow/);
});

test('the browser mirror in the analysis-mode runtime equals the core switch', () => {
    const { pausedFeatureIds } = requireOut('core/analysis/launch/pausedFeatures.js');
    const source = read('templates/components/codexr/analysis-mode/analysisModeRuntime/constantsAndDomUtils.js');
    const match = /var PAUSED_MODES = new Set\(\[([^\]]*)\]\);/.exec(source);
    assert.ok(match, 'PAUSED_MODES not found');
    const mirror = match[1].split(',').map((item) => item.trim().replace(/^'|'$/g, '')).filter(Boolean).sort();
    assert.deepEqual(mirror, pausedFeatureIds());
});

test('a paused analysis attaches no server service (so Agent Flow gets no forecast weather)', () => {
    const { getServerFeaturesForSurface } = requireOut('core/analysis/launch/analysisTypes.js');
    const { resolveAnalysisServerCapabilities } = requireOut('core/server/analysisServerCapabilities.js');
    const xr = getServerFeaturesForSurface('XR');
    assert.equal(xr.has('forecast'), false);
    assert.equal(xr.has('futures'), false);
    assert.equal(xr.has('agentFlow'), true);
    const capabilities = resolveAnalysisServerCapabilities('XR');
    assert.equal(capabilities.forecast, false);
    assert.equal(capabilities.futures, false);
    assert.equal(capabilities.agentFlow, true);
});

test('the agents are not offered the forecast-only queries; the merged ones stay', () => {
    const { ANALYSIS_QUERIES, FORECAST_ONLY_QUERIES } = requireOut('core/agent-context/analysisQueries.js');
    const names = ANALYSIS_QUERIES.map((query) => query.name);
    for (const name of FORECAST_ONLY_QUERIES) {
        assert.equal(names.includes(name), false, name);
    }
    for (const kept of ['get_analysis_status', 'get_project_briefing', 'get_file_risk', 'get_file_story', 'get_metrics', 'get_dependencies']) {
        assert.ok(names.includes(kept), kept);
    }
});

test('the scene hides paused analyses, refuses entering them and drops Agent Flow\'s Forecast switch', () => {
    const selector = read('templates/components/codexr/analysis-mode/analysisModeRuntime/selectorAndPanel.js');
    assert.match(selector, /typeof option\.onSelect !== 'function' \|\| isModePaused\(option\.id\)/);
    const transitions = read('templates/components/codexr/analysis-mode/analysisModeRuntime/transitionsAndViews.js');
    assert.match(transitions, /if \(isModePaused\(mode\)\)/);
    const api = read('templates/components/codexr/analysis-mode/analysisModeRuntime/snapshotsAndLifecycles.js');
    assert.match(api, /isModePaused: isModePaused/);
    const panel = read('templates/components/codexr/agent-flow/agentFlowRuntime/controllerPanel.js');
    assert.match(panel, /def\[0\] !== 'forecast' \|\| !forecastPaused\(\)/);
    const hud = read('templates/components/codexr/agent-flow/agentFlowRuntime/directorControls.js');
    assert.doesNotMatch(hud, /\bHUD_TOGGLES\.map\(/);
});

test('the paused commands are hidden from the Command Palette and still registered', () => {
    const pkg = JSON.parse(read('package.json'));
    const hidden = new Map(pkg.contributes.menus.commandPalette.map((entry) => [entry.command, entry.when]));
    for (const command of ['codeXR.futures.explore', 'codeXR.forecast.trainFailurePredictor', 'codeXR.editor.riskLens.showInXR']) {
        assert.equal(hidden.get(command), 'false', command);
        assert.ok(pkg.contributes.commands.some((entry) => entry.command === command), `${command} keeps its contribution`);
    }
});
