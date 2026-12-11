'use strict';

/**
 * Regenerates test/manual/forecast/sample-briefing.json, the Briefing tour
 * fixture of the forecast harness (#646): the Project briefing the server
 * would attach to the sample forecast, built with the compiled core
 * (buildProjectBriefing, the call forecastBriefing.ts makes).
 *
 *   npm run compile-tests
 *   node test/manual/forecast/buildSampleBriefing.cjs
 *
 * The sample forecast is real; the dependency cycle and the history event
 * are small synthetic stand-ins over files the sample city draws (the
 * harness has no dependency graph or evolution movie), so the tour shows
 * every kind of stop. test/analysis/forecastBriefingTour.test.cjs checks the
 * committed files are exactly what this builds.
 *
 * N29: also sample-briefing.es.json, the Spanish twin the server writes as
 * briefing-<rev>.es.json; a Spanish harness page (Playwright locale es-ES)
 * fetches it the way the scene does.
 */
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..', '..');
const sample = require('./sample-dataset.json');

const CYCLE = [
    'apps/vscode-extension/src/core/agent-context/analysisQueries.ts',
    'apps/vscode-extension/src/core/agent-context/riskReports.ts',
    'apps/vscode-extension/src/core/agent-context/analysisFiles.ts',
];
const EVENT_FILES = [
    'apps/vscode-extension/templates/components/codexr/agent-flow/agentFlowRuntime/constructionSite.js',
    'apps/vscode-extension/templates/components/codexr/agent-flow/agentFlowRuntime/directorCamera.js',
    'apps/vscode-extension/test/runners/run-agent-flow-harness.cjs',
];

function sampleBriefingInputs() {
    const ids = CYCLE.map((_, index) => `m${index}`);
    const graph = {
        nodes: CYCLE.map((file, index) => ({ id: ids[index], relativePath: file, label: path.basename(file) })),
        architectureSmells: {
            version: 1,
            relationKinds: ['import'],
            thresholds: { hubFanIn: 10, sdpMinimumGap: 0.3 },
            summary: { modules: 3, dependencies: 3, cycles: 1, modulesInCycles: 3, hubs: 0, sdpViolations: 0 },
            smells: [{
                id: 'cycle:1', kind: 'cycle', severity: 'medium', score: 3, title: 'Cycle of 3 modules',
                explanation: 'Three modules import each other in a loop.', nodeIds: ids.slice().sort(),
                edges: [], loop: ids.slice(), metrics: { size: 3 },
            }],
        },
    };
    const frames = Array.from({ length: 6 }, (_, index) => ({
        label: `#${index + 1}`, date: `2026-12-0${index + 3}`,
        source: { commitSha: `c${index}`, description: index === 5 ? '2026-12-08 Agent Flow: the director films the construction site' : `commit ${index}` },
    }));
    const movie = {
        frames,
        anomalies: [{
            frameIndex: 5, commit: 'c5', kind: 'churn-burst', severity: 6.4, level: 'strong', files: EVENT_FILES,
            explanation: '+1,180 / -240 LOC across 3 files, 5.2x the usual frame',
        }],
    };
    return { records: [], forecast: sample, graph, movie };
}

function buildSampleBriefing(locale = 'en') {
    const { buildProjectBriefing } = require(path.join(projectRoot, 'out', 'core', 'briefing', 'projectBriefing.js'));
    const { TOUR_BRIEFING_LIMIT } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'forecastBriefing.js'));
    return buildProjectBriefing(sampleBriefingInputs(), { limit: TOUR_BRIEFING_LIMIT, locale });
}

/** The committed fixture of `locale`: sample-briefing.json, sample-briefing.es.json. */
function sampleBriefingPath(locale = 'en') {
    return path.join(__dirname, locale === 'en' ? 'sample-briefing.json' : `sample-briefing.${locale}.json`);
}

module.exports = { sampleBriefingInputs, buildSampleBriefing, sampleBriefingPath, SAMPLE_LOCALES: ['en', 'es'] };

if (require.main === module) {
    for (const locale of module.exports.SAMPLE_LOCALES) {
        const briefing = buildSampleBriefing(locale);
        const target = sampleBriefingPath(locale);
        fs.writeFileSync(target, `${JSON.stringify(briefing, null, 1)}\n`);
        console.log(`[briefing-sample] ${locale}: ${briefing.items.length} items -> ${target}`);
        briefing.items.forEach((item) => console.log(`  ${item.rank}. ${item.kind} ${item.title} (${item.level}, ${item.score})`));
    }
}
