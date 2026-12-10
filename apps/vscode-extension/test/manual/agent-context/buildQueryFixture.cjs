'use strict';

/**
 * Regenerates test/ai_agents/fixtures/agent-context/, the small analysis
 * folder the agent-context query tests read (#632): a six-file "shop"
 * project with a data.json, a dependency graph whose architecture smells are
 * computed by the real computeArchitectureSmells (one cycle, one hub), a
 * Code Forecast dataset, and a five-frame evolution movie whose anomalies
 * come from the real detectEvolutionAnomalies.
 *
 *   npm run compile-tests
 *   node test/manual/agent-context/buildQueryFixture.cjs
 */
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..', '..');
const { computeArchitectureSmells } = require(path.join(projectRoot, 'out', 'core', 'dependencies', 'architectureSmells.js'));
const { detectEvolutionAnomalies } = require(path.join(projectRoot, 'out', 'core', 'history', 'evolutionAnomalies.js'));

const target = path.join(projectRoot, 'test', 'ai_agents', 'fixtures', 'agent-context');
const ANALYSED = '/work/shop/src';

const FILES = {
    'app.ts': { totalLines: 80, codeLines: 64, functionCount: 4, maxComplexity: 3, highComplexityFunctions: 0, criticalComplexityFunctions: 0, averageMaintainabilityIndex: 72 },
    'core/cart.ts': { totalLines: 720, codeLines: 610, functionCount: 22, maxComplexity: 27, highComplexityFunctions: 4, criticalComplexityFunctions: 1, averageMaintainabilityIndex: 41 },
    'core/pricing.ts': { totalLines: 260, codeLines: 220, functionCount: 9, maxComplexity: 12, highComplexityFunctions: 1, criticalComplexityFunctions: 0, averageMaintainabilityIndex: 58 },
    'core/model.ts': { totalLines: 120, codeLines: 100, functionCount: 2, maxComplexity: 2, highComplexityFunctions: 0, criticalComplexityFunctions: 0, averageMaintainabilityIndex: 80 },
    'util/log.ts': { totalLines: 40, codeLines: 30, functionCount: 3, maxComplexity: 1, highComplexityFunctions: 0, criticalComplexityFunctions: 0, averageMaintainabilityIndex: 90 },
    'ui/view.ts': { totalLines: 150, codeLines: 120, functionCount: 6, maxComplexity: 5, highComplexityFunctions: 0, criticalComplexityFunctions: 0, averageMaintainabilityIndex: 70 },
};

const EDGES = [
    ['app.ts', 'core/cart.ts'], ['app.ts', 'ui/view.ts'], ['app.ts', 'core/model.ts'],
    ['core/cart.ts', 'core/pricing.ts'], ['core/pricing.ts', 'core/cart.ts'],
    ['core/cart.ts', 'core/model.ts'], ['core/pricing.ts', 'core/model.ts'],
    ['ui/view.ts', 'core/model.ts'], ['util/log.ts', 'core/model.ts'], ['core/cart.ts', 'util/log.ts'],
];

function write(relative, value) {
    const file = path.join(target, ...relative.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`);
}

function rows(scale = 1, extra = {}) {
    return Object.entries(FILES).map(([relativePath, metrics]) => ({
        fileName: path.posix.basename(relativePath),
        filePath: `${ANALYSED}/${relativePath}`,
        relativePath,
        language: 'TypeScript',
        ...metrics,
        totalLines: Math.round(metrics.totalLines * scale * (extra[relativePath] ?? 1)),
        codeLines: Math.round(metrics.codeLines * scale * (extra[relativePath] ?? 1)),
        maxComplexity: Math.round(metrics.maxComplexity * (extra[relativePath] ?? 1)),
        cyclomaticComplexityNumber: metrics.maxComplexity / 2,
    }));
}

function graph() {
    const id = (file) => `file:${file}`;
    const fanIn = (file) => EDGES.filter(([, to]) => to === file).length;
    const fanOut = (file) => EDGES.filter(([from]) => from === file).length;
    const dataset = {
        schemaVersion: 2, revision: 1, sourceRevision: 1, targetType: 'directory', targetRelativePath: '',
        nodes: Object.keys(FILES).map((file) => ({
            id: id(file), kind: 'file', label: path.posix.basename(file), relativePath: file, language: 'TypeScript', external: false,
            metrics: { totalLines: FILES[file].totalLines, fanIn: fanIn(file), fanOut: fanOut(file), degree: fanIn(file) + fanOut(file), cycleSize: file.startsWith('core/cart') || file.startsWith('core/pricing') ? 2 : 0 },
        })),
        edges: EDGES.map(([from, to], index) => ({ id: `edge:${index}`, source: id(from), target: id(to), kind: 'import', confidence: 'exact', occurrences: 1 })),
        warnings: [], capabilities: {}, generatedAt: '2026-12-10T10:00:00.000Z',
    };
    dataset.architectureSmells = computeArchitectureSmells(dataset);
    return dataset;
}

function reason(feature, label, value, contribution) {
    return { feature, label, value, contribution };
}

function forecast() {
    const files = [
        { path: 'core/cart.ts', pChange: 0.62, pFix: 0.41, weather: 'storm', recent: { changes: 9, fixes: 5, authors: 3, churn: 840, idle: 0 },
            reasons: { change: [reason('changes3w', 'commits in the last 3 windows', 9, 0.9)], fix: [reason('fixes3w', 'bug-fix commits in the last 3 windows', 5, 1.2), reason('churn3w', 'lines churned in the last 3 windows', 840, 0.6)] } },
        { path: 'core/pricing.ts', pChange: 0.48, pFix: 0.12, weather: 'rain', recent: { changes: 6, fixes: 1, authors: 2, churn: 300, idle: 1 },
            reasons: { change: [reason('changesRecent', 'commits in the last window', 3, 0.8), reason('coupling', 'co-changed files in the last 3 windows', 4, 0.3)], fix: [] } },
        { path: 'app.ts', pChange: 0.2, pFix: 0.05, weather: 'cloud', recent: { changes: 2, fixes: 0, authors: 1, churn: 40, idle: 4 }, reasons: { change: [], fix: [] } },
        { path: 'core/model.ts', pChange: 0.08, pFix: 0.02, weather: 'clear', recent: { changes: 1, fixes: 0, authors: 1, churn: 10, idle: 9 }, reasons: { change: [], fix: [] } },
        { path: 'util/log.ts', pChange: 0.03, pFix: 0.01, weather: 'clear', recent: { changes: 0, fixes: 0, authors: 0, churn: 0, idle: 20 }, reasons: { change: [], fix: [] } },
        { path: 'ui/view.ts', pChange: 0.1, pFix: 0.03, weather: 'clear', recent: { changes: 1, fixes: 0, authors: 1, churn: 12, idle: 6 }, reasons: { change: [], fix: [] } },
    ];
    const rank = (key) => files.slice().sort((a, b) => b[key] - a[key]).map((file) => file.path);
    const byChange = rank('pChange');
    const byFix = rank('pFix');
    const backtest = (precision, auc) => ({ folds: 3, samples: 54, positives: 12, baseRate: 0.22, precisionAt10: precision, recallAt10: 0.7, auc, baseline: { name: 'most recently busy', precisionAt10: 0.3, recallAt10: 0.5, auc: 0.61 } });
    const model = (target, bt) => ({ target, coefficients: {}, intercept: -1, trainingSamples: 90, trainingPositives: 20, backtest: bt });
    return {
        schemaVersion: 1, status: 'ready', generatedAt: 1796900000000, rootName: 'shop', revision: 1,
        history: { commits: 240, windowedCommits: 200, windows: 10, windowSize: 20, fixCommits: 41, authors: 4, bulkCommits: 1, firstCommitAt: 1700000000, lastCommitAt: 1796900000, head: 'abc1234' },
        features: [], models: { change: model('change', backtest(0.6, 0.79)), fix: model('fix', backtest(0.5, 0.74)) },
        files: files.map((file) => ({ loc: FILES[file.path].codeLines, complexity: FILES[file.path].maxComplexity, rankChange: byChange.indexOf(file.path) + 1, rankFix: byFix.indexOf(file.path) + 1, ...file, knowledge: fileKnowledge(file.path) })),
        top: { change: byChange.slice(0, 3), fix: byFix.slice(0, 3) },
        metricsSource: 'analysis',
        knowledge: knowledge(),
    };
}

/** The Knowledge layer (#640): Ann and Bob are active, Cy left; app.ts has one active owner, ui/view.ts none. */
const KNOWLEDGE_FILES = {
    'core/cart.ts': [[0, 0.6, 1, true], [1, 0.4, 0.8, true]],
    'core/pricing.ts': [[0, 0.5, 1, true], [1, 0.5, 0.9, true]],
    'app.ts': [[1, 0.7, 1, true], [0, 0.3, 0.6, false]],
    'core/model.ts': [[0, 0.6, 1, true], [1, 0.4, 0.8, true]],
    'util/log.ts': [[0, 0.5, 1, true], [1, 0.5, 1, true]],
    'ui/view.ts': [[2, 0.8, 1, true], [0, 0.2, 0.5, false]],
};
const ACTIVE = [true, true, false];

function fileKnowledge(path) {
    const owners = KNOWLEDGE_FILES[path].map(([author, share, doa, significant]) => ({ author, share, doa, significant }));
    const activeOwners = owners.filter((owner) => owner.significant && ACTIVE[owner.author]).length;
    return { owners, main: owners[0].author, orphaned: activeOwners === 0, activeOwners };
}

function knowledge() {
    return {
        model: 'doa-recency', inactiveWindows: 3, halfLifeWindows: 3, threshold: 0.75, activeSince: 1790000000000,
        authors: [
            { name: 'Ann Lee', initials: 'A.L.', commits: 120, lastCommitAt: 1796900000000, active: true, files: 4, owned: 4 },
            { name: 'Bob Diaz', initials: 'B.D.', commits: 90, lastCommitAt: 1796800000000, active: true, files: 5, owned: 1 },
            { name: 'Cy Old', initials: 'C.O.', commits: 30, lastCommitAt: 1720000000000, active: false, files: 1, owned: 1 },
        ],
        files: 6, orphaned: 1, singleOwner: 1,
        truckFactor: { value: 2, authors: [1, 0], orphanedShare: 1, classic: { value: 2, authors: [1, 0] } },
    };
}

function evolution() {
    const frames = [
        rows(0.5), rows(0.55), rows(0.6), rows(0.62),
        rows(0.65, { 'core/cart.ts': 3.2 }), // a burst of growth and complexity in cart.ts
        rows(0.66, { 'core/cart.ts': 3.2 }),
    ].map((frameRows) => frameRows.map((row) => ({ ...row, filePath: `/shop/src/${row.relativePath}` })));
    const commits = ['c0ffee1', 'c0ffee2', 'c0ffee3', 'c0ffee4', 'c0ffee5', 'c0ffee6'];
    const anomalies = detectEvolutionAnomalies(frames.map((frameRows, index) => ({ commit: commits[index], rows: frameRows })), { minTransitions: 3 });
    const manifest = {
        revision: 2, mode: 'project-evolution', generatedAt: '2026-12-10T10:00:00.000Z', manifestUrl: '/evolution/revision-2/manifest.json', excludedSources: [],
        frames: frames.map((_, index) => ({
            index, label: commits[index], date: `2026-11-0${index + 1}`, url: `/evolution/revision-2/data${index + 1}.json`, itemCount: 6, missingTarget: false, warnings: [],
            source: { kind: 'gitRef', commitSha: commits[index], description: `2026-11-0${index + 1} commit ${index + 1}` },
        })),
        anomalies,
    };
    frames.forEach((frameRows, index) => write(`evolution/revision-2/data${index + 1}.json`, frameRows));
    write('evolution/revision-2/manifest.json', manifest);
    return anomalies;
}

fs.rmSync(target, { recursive: true, force: true });
write('data.json', rows());
const dataset = graph();
write('dependency-graph.json', dataset);
write('forecast/forecast.json', forecast());
const anomalies = evolution();
console.log(`[agent-context fixture] ${dataset.architectureSmells.smells.length} smells, ${anomalies.length} anomalies -> ${target}`);
