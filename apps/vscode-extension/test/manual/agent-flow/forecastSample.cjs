'use strict';
/**
 * Agent Flow meets Code Forecast (#633): the sample session with a forecast
 * attached, for the harness's forecast section, the runtime tests and the
 * screenshots. The forecast is hand-made (deterministic, shaped like
 * forecastModels.ts ForecastDataset) over the sample city's real paths; the
 * join is the real one (src/core/agent-flow/agentFlowForecast.ts).
 *
 * `node test/manual/agent-flow/forecastSample.cjs` (after `npm run compile-tests`)
 * writes `forecast-dataset.json` next to this file.
 */
const fs = require('fs');
const path = require('path');

const EXT_ROOT = path.resolve(__dirname, '..', '..', '..');
const SAMPLE = path.join(__dirname, 'sample-dataset.json');
const OUTPUT = path.join(__dirname, 'forecast-dataset.json');

const LABELS = {
    changesRecent: 'commits in the last window',
    changes3w: 'commits in the last 3 windows',
    churn3w: 'lines churned in the last 3 windows',
    authors3w: 'authors in the last 3 windows',
    fixes3w: 'bug-fix commits in the last 3 windows',
    fixesAll: 'bug-fix commits ever',
    coupling: 'co-changed files in the last 3 windows',
};
const reason = (feature, value, contribution) => ({ feature, label: LABELS[feature], value, contribution });

// [path suffix, weather, pFix, pChange, recent changes, recent fixes]
const SKY = [
    ['dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js', 'storm', 0.46, 0.71, 12, 3],
    ['dependency-graph/dependencyGraphRuntime/datasetProjection.js', 'storm', 0.38, 0.64, 9, 3],
    ['src/core/server/analysis/analysisFeatureHost.ts', 'storm', 0.31, 0.58, 11, 2],
    ['test/analysis/dependencyGraph.test.cjs', 'storm', 0.27, 0.62, 8, 2],
    ['src/core/history/gitRepositoryService.ts', 'storm', 0.22, 0.41, 6, 2],
    ['src/core/dependencies/dependencyGraphService.ts', 'rain', 0.09, 0.55, 7, 0],
    ['src/core/server/analysis/dependencyGraphBridge.ts', 'rain', 0.07, 0.49, 6, 0],
    ['templates/components/livepanel/dependencySummaryPanel.js', 'rain', 0.06, 0.47, 5, 1],
    ['src/core/history/historicalComparisonService.ts', 'rain', 0.05, 0.44, 5, 0],
    ['src/core/charts/templateCharts.ts', 'rain', 0.05, 0.4, 4, 0],
    ['src/core/history/projectEvolutionService.ts', 'rain', 0.04, 0.38, 4, 1],
    ['src/core/dependencies/dependencyGraphModels.ts', 'cloud', 0.03, 0.3, 3, 0],
    ['dependency-graph/dependencyGraphRuntime/edgesAndHighlights.js', 'cloud', 0.03, 0.28, 3, 0],
    ['dependency-graph/dependencyGraphRuntime/scalesAndControls.js', 'cloud', 0.02, 0.26, 2, 0],
    ['templates/components/common/codexrCommonRuntime.js', 'cloud', 0.02, 0.25, 2, 0],
    ['src/core/history/gitTimelineBlobIndex.ts', 'cloud', 0.02, 0.22, 2, 0],
];

/** The hand-made forecast over the sample city: every file, most of them under a clear sky. */
function sampleForecast(sample) {
    const flagged = new Map();
    for (const [suffix, weather, pFix, pChange, changes, fixes] of SKY) {
        const file = sample.files.find((entry) => entry.path.endsWith(suffix));
        if (!file) { throw new Error(`forecast sample: no city file ends with ${suffix}`); }
        flagged.set(file.path, { weather, pFix, pChange, changes, fixes });
    }
    const byFix = [...flagged.entries()].sort((a, b) => b[1].pFix - a[1].pFix).map(([p]) => p);
    const byChange = [...flagged.entries()].sort((a, b) => b[1].pChange - a[1].pChange).map(([p]) => p);
    const files = sample.files.filter((file) => file.existed !== false && !file.created).map((file) => {
        const sky = flagged.get(file.path);
        const pFix = sky ? sky.pFix : 0.01;
        const pChange = sky ? sky.pChange : 0.05;
        const changes = sky ? sky.changes : 0;
        const fixes = sky ? sky.fixes : 0;
        return {
            path: file.path,
            loc: file.loc,
            complexity: file.complexity ?? null,
            pChange,
            pFix,
            rankChange: sky ? byChange.indexOf(file.path) + 1 : 99,
            rankFix: sky ? byFix.indexOf(file.path) + 1 : 99,
            weather: sky ? sky.weather : 'clear',
            recent: { changes, fixes, authors: sky ? 2 : 0, churn: changes * 37, idle: sky ? 0 : 40 },
            reasons: {
                fix: sky ? [reason('fixes3w', fixes, 0.9), reason('changes3w', changes, 0.6), reason('churn3w', changes * 37, 0.3)] : [],
                change: sky ? [reason('changesRecent', Math.ceil(changes / 3), 0.7), reason('coupling', 6, 0.4), reason('authors3w', 2, 0.2)] : [],
            },
        };
    });
    return {
        schemaVersion: 1,
        status: 'ready',
        generatedAt: Date.parse('2026-12-10T08:00:00Z'),
        rootName: sample.rootName,
        revision: 1,
        files,
    };
}

function buildForecastSample() {
    const { buildAgentFlowForecast } = require(path.join(EXT_ROOT, 'out', 'core', 'agent-flow', 'agentFlowForecast.js'));
    const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
    const forecast = buildAgentFlowForecast(sample, { status: 'ready', dataset: sampleForecast(sample) });
    return { ...sample, session: { ...sample.session, id: `${sample.session.id}-forecast`, label: `${sample.session.label} (forecast)` }, forecast };
}

module.exports = { sampleForecast, buildForecastSample };

if (require.main === module) {
    const dataset = buildForecastSample();
    fs.writeFileSync(OUTPUT, `${JSON.stringify(dataset, null, 2)}\n`);
    console.log(`wrote ${path.relative(EXT_ROOT, OUTPUT)}: ${dataset.forecast.storms} storms, ${dataset.forecast.riskyEdits.length} risky edits`);
}
