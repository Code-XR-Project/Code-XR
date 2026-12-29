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

test('the core switch pauses everything but Agent Flow: Forecast, Futures, briefing, file risk, Ask This File', async () => {
    const { PAUSED_FEATURES, PAUSABLE_FEATURES, isFeaturePaused, pausedFeatureIds, pausedFeatureMessage, withFeatureUnpaused } = requireOut('core/analysis/launch/pausedFeatures.js');
    assert.deepEqual({ ...PAUSED_FEATURES }, { forecast: true, futures: true, briefing: true, fileRisk: true, buildingTalk: true });
    assert.deepEqual(pausedFeatureIds(), ['briefing', 'buildingTalk', 'fileRisk', 'forecast', 'futures']);
    assert.deepEqual([...PAUSABLE_FEATURES].sort(), pausedFeatureIds());
    assert.match(pausedFeatureMessage('briefing'), /The project briefing is paused.*Agent Flow/);
    assert.match(pausedFeatureMessage('fileRisk'), /The file risk lens is paused/);
    assert.match(pausedFeatureMessage('buildingTalk'), /Ask This File is paused/);
    // Tests of a paused feature switch it back on around their body, and only there.
    assert.equal(await withFeatureUnpaused('fileRisk', () => isFeaturePaused('fileRisk')), false);
    assert.equal(isFeaturePaused('fileRisk'), true);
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

test('the agents are not offered the paused features\' queries; the analysis ones stay', async () => {
    const { ANALYSIS_QUERIES, ALL_ANALYSIS_QUERIES, FORECAST_ONLY_QUERIES, PAUSABLE_QUERIES, analysisStatusReport } = requireOut('core/agent-context/analysisQueries.js');
    const names = ANALYSIS_QUERIES.map((query) => query.name);
    for (const name of [...FORECAST_ONLY_QUERIES, ...Object.keys(PAUSABLE_QUERIES)]) {
        assert.equal(names.includes(name), false, name);
        assert.ok(ALL_ANALYSIS_QUERIES.some((query) => query.name === name), `${name} keeps its code`);
    }
    assert.deepEqual(Object.keys(PAUSABLE_QUERIES).sort(), ['get_file_risk', 'get_file_story', 'get_project_briefing']);
    for (const kept of ['get_analysis_status', 'get_metrics', 'get_hotspots', 'get_dependencies', 'get_architecture_smells', 'get_evolution', 'get_functions']) {
        assert.ok(names.includes(kept), kept);
    }
    const status = await analysisStatusReport(path.join(projectRoot, 'test', 'ai_agents', 'fixtures', 'agent-context'));
    assert.match(status, /^Metrics \(get_metrics, get_hotspots\): /);
});

test('the scene hides paused analyses, refuses entering them and drops Agent Flow\'s Forecast switch', () => {
    const selector = read('templates/components/codexr/analysis-mode/analysisModeRuntime/selectorAndPanel.js');
    assert.match(selector, /typeof option\.onSelect !== 'function' \|\| isModePaused\(option\.id\)/);
    const transitions = read('templates/components/codexr/analysis-mode/analysisModeRuntime/transitionsAndViews.js');
    assert.match(transitions, /if \(isModePaused\(mode\)\)/);
    const api = read('templates/components/codexr/analysis-mode/analysisModeRuntime/snapshotsAndLifecycles.js');
    assert.match(api, /isModePaused: isModePaused/);
    // One list of switches for the panel and the Director's bar, without Forecast while it is paused.
    const hud = read('templates/components/codexr/agent-flow/agentFlowRuntime/directorControls.js');
    assert.match(hud, /def\[0\] !== 'forecast' \|\| !forecastPaused\(\)/);
    assert.doesNotMatch(hud, /\bHUD_TOGGLES\.map\(/);
    const panel = read('templates/components/codexr/agent-flow/agentFlowRuntime/controllerPanel.js');
    assert.match(panel, /= hudToggles\(\);/);
    assert.doesNotMatch(panel, /'forecast', 'Forecast'/);
});

test('the paused commands are hidden from the Command Palette and still registered', () => {
    const pkg = JSON.parse(read('package.json'));
    const hidden = new Map(pkg.contributes.menus.commandPalette.map((entry) => [entry.command, entry.when]));
    for (const command of ['codeXR.futures.explore', 'codeXR.forecast.trainFailurePredictor', 'codeXR.editor.riskLens.showInXR',
        'codeXR.agents.showProjectBriefing', 'codeXR.editor.riskLens.show', 'codeXR.agents.askAboutFileRisk', 'codeXR.editor.askFile',
        'codeXR.analysis.showTeamGhosts', 'codeXR.analysis.replayTeamHistory', 'codeXR.analysis.newcomerTour']) {
        assert.equal(hidden.get(command), 'false', command);
        assert.ok(pkg.contributes.commands.some((entry) => entry.command === command), `${command} keeps its contribution`);
    }
});

test('#1119 the editor menus, the risk CodeLens and the scene\'s "Ask" read the switch (#1159: voice no longer asks buildings)', () => {
    const pkg = JSON.parse(read('package.json'));
    for (const location of ['editor/context', 'editor/title/context']) {
        const entry = pkg.contributes.menus[location].find((item) => item.command === 'codeXR.editor.askFile');
        assert.match(entry.when, /^!codeXR\.paused\.buildingTalk && /, location);
    }
    const extension = read('src/extension.ts');
    assert.match(extension, /if \(!isFeaturePaused\('fileRisk'\)\) \{\s+registerRiskLens\(context\);/);
    assert.match(extension, /setContext', `codeXR\.paused\.\$\{feature\}`/);
    const talk = read('templates/components/codexr/drill-down/drillDownRuntime/buildingTalk.js');
    assert.match(talk, /return !talkPaused\(\) && !!target/);
    assert.match(talk, /isModePaused\?\.\('buildingTalk'\)/);
});
