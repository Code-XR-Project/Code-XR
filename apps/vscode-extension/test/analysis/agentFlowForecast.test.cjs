'use strict';

/**
 * Agent Flow meets Code Forecast (#633, docs/agent-flow/forecast-weather.md):
 * the host-side join of the folder's forecast to the agent's city (paths,
 * renames by the agent, a missing or failed forecast, the risky edits and
 * the per-turn storm counts), the service that attaches it to every dataset
 * and the adapter over the forecast service.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', ...parts));

const { buildAgentFlowForecast, joinForecastFiles, forecastTurns, normalizeForecastPath, AGENT_FLOW_FORECAST_REASONS } = out('agent-flow', 'agentFlowForecast.js');
const { AgentFlowService } = out('agent-flow', 'agentFlowService.js');
const { PushAgentTraceSource } = out('agent-flow', 'agentTraceSources.js');
const { agentFlowForecastSource, linkAgentFlowForecast } = out('server', 'analysis', 'agentFlowHostWiring.js');

const reason = (label, value) => ({ feature: 'x', label, value, contribution: 1 });

function forecastFile(filePath, weather, extra = {}) {
    return {
        path: filePath, loc: 100, complexity: null,
        pChange: weather === 'clear' ? 0.05 : 0.6, pFix: weather === 'storm' ? 0.46 : 0.04,
        rankChange: 1, rankFix: 1, weather,
        recent: { changes: 12, fixes: 3, authors: 2, churn: 300, idle: 0 },
        reasons: {
            fix: [reason('bug-fix commits in the last 3 windows', 3), reason('commits in the last 3 windows', 12), reason('authors in the last 3 windows', 2), reason('lines churned', 300)],
            change: [reason('commits in the last window', 4)],
        },
        ...extra,
    };
}

function forecastDataset(files, extra = {}) {
    return { schemaVersion: 1, status: 'ready', revision: 2, generatedAt: 1700000000000, rootName: 'demo', files, ...extra };
}

const cityFile = (index, filePath) => ({ index, path: filePath });

function city() {
    return {
        files: [
            cityFile(0, 'src/parser.ts'),
            cityFile(1, 'src/lexer.ts'),
            cityFile(2, 'src/util/strings.ts'),
            cityFile(3, 'src/renamed.ts'),
            cityFile(4, 'README.md'),
            cityFile(5, 'src/old.ts'),
        ],
        turns: [{ index: 0 }, { index: 1 }],
        steps: [
            { seq: 0, turn: 0, kind: 'read', files: [0] },
            { seq: 1, turn: 0, kind: 'search', files: [0, 1, 2] },
            { seq: 2, turn: 1, kind: 'write', files: [0] },
            { seq: 3, turn: 1, kind: 'write', files: [5, 3], moves: [[5, 3]] },
            { seq: 4, turn: 1, kind: 'write', files: [3] },
            { seq: 5, turn: 1, kind: 'write', files: [1] },
        ],
    };
}

test('paths join whatever the slashes, a leading ./ or the case', () => {
    assert.equal(normalizeForecastPath('.\\src\\a.ts'), 'src/a.ts');
    assert.equal(normalizeForecastPath('/src//a.ts'), 'src/a.ts');
    const entries = joinForecastFiles(city(), forecastDataset([
        forecastFile('./src/parser.ts', 'storm'),
        forecastFile('src\\lexer.ts', 'rain'),
        forecastFile('SRC/util/Strings.ts', 'cloud'),
        forecastFile('README.md', 'clear'),
        forecastFile('src/gone.ts', 'storm'),
    ]));
    assert.deepEqual(entries.map((entry) => [entry.file, entry.weather]), [[0, 'storm'], [1, 'rain'], [2, 'cloud']], 'a clear sky and a file outside the city are left out');
    const storm = entries[0];
    assert.equal(storm.pFix, 0.46);
    assert.equal(storm.recentChanges, 12);
    assert.equal(storm.recentFixes, 3);
    assert.equal(storm.reasons.length, AGENT_FLOW_FORECAST_REASONS, 'the card has room for three reasons');
    assert.equal(storm.reasons[0].label, 'bug-fix commits in the last 3 windows', 'a storm explains its fix risk');
    assert.equal(entries[1].reasons[0].label, 'commits in the last window', 'rain explains its change risk');
});

test('an exact path wins over a case-folded one', () => {
    const data = { files: [cityFile(0, 'src/A.ts')], steps: [], turns: [] };
    const entries = joinForecastFiles(data, forecastDataset([forecastFile('src/a.ts', 'rain'), forecastFile('src/A.ts', 'storm')]));
    assert.equal(entries[0].weather, 'storm');
});

test('a file the agent renamed keeps the forecast of the path it came from', () => {
    const entries = joinForecastFiles(city(), forecastDataset([forecastFile('src/old.ts', 'storm')]));
    assert.deepEqual(entries.map((entry) => [entry.file, entry.weather, entry.forecastPath]), [[3, 'storm', 'src/old.ts'], [5, 'storm', undefined]]);
    // The new path's own forecast is not overwritten by the old one.
    const own = joinForecastFiles(city(), forecastDataset([forecastFile('src/old.ts', 'storm'), forecastFile('src/renamed.ts', 'rain')]));
    assert.equal(own.find((entry) => entry.file === 3).weather, 'rain');
});

test('risky edits are writes on storm buildings; turns count the storms they touched', () => {
    const data = city();
    const entries = joinForecastFiles(data, forecastDataset([forecastFile('src/parser.ts', 'storm'), forecastFile('src/lexer.ts', 'rain'), forecastFile('src/old.ts', 'storm')]));
    const { riskyEdits, turns } = forecastTurns(data, entries);
    assert.deepEqual(riskyEdits, [
        { seq: 2, turn: 1, file: 0 },
        { seq: 3, turn: 1, file: 5 }, { seq: 3, turn: 1, file: 3 },
        { seq: 4, turn: 1, file: 3 },
    ], 'a write on rain (lexer) is not a risky edit');
    assert.deepEqual(turns, [
        { turn: 0, stormFiles: [0], riskyFiles: [] },
        { turn: 1, stormFiles: [0, 3, 5], riskyFiles: [0, 3, 5] },
    ]);
});

test('no forecast, an idle one, one being computed, a failed one and too little history', () => {
    const data = city();
    assert.equal(buildAgentFlowForecast(data, null), undefined, 'no forecast on the server: no block');
    assert.equal(buildAgentFlowForecast(data, { status: 'idle', dataset: null }), undefined);
    const loading = buildAgentFlowForecast(data, { status: 'loading', message: 'Reading the Git history...', dataset: null });
    assert.equal(loading.status, 'loading');
    assert.equal(loading.message, 'Reading the Git history...');
    assert.deepEqual(loading.files, []);
    const failed = buildAgentFlowForecast(data, { status: 'error', message: 'not a git repository', dataset: null });
    assert.equal(failed.status, 'unavailable');
    assert.equal(failed.message, 'not a git repository');
    const thin = buildAgentFlowForecast(data, { status: 'ready', dataset: forecastDataset([], { status: 'insufficient-history', message: 'Only 4 commits.' }) });
    assert.equal(thin.status, 'unavailable');
    assert.equal(thin.message, 'Only 4 commits.');
    // A recompute in flight keeps showing the previous forecast.
    const stale = buildAgentFlowForecast(data, { status: 'loading', dataset: forecastDataset([forecastFile('src/parser.ts', 'storm')]) });
    assert.equal(stale.status, 'ready');
    assert.equal(stale.storms, 1);
});

test('a ready forecast: files, storms, risky edits and turns in one block', () => {
    const block = buildAgentFlowForecast(city(), { status: 'ready', dataset: forecastDataset([forecastFile('src/parser.ts', 'storm'), forecastFile('src/lexer.ts', 'rain')]) });
    assert.equal(block.status, 'ready');
    assert.equal(block.revision, 2);
    assert.equal(block.storms, 1);
    assert.deepEqual(block.riskyEdits, [{ seq: 2, turn: 1, file: 0 }]);
    assert.deepEqual(block.turns.map((turn) => turn.stormFiles.length), [1, 1]);
});

// ---- the service and the host adapter ----------------------------------------

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

/** A stand-in for ForecastService: entity, dataset, listeners, run(). */
function fakeForecastService(initial = 'idle') {
    const listeners = new Set();
    const service = {
        entity: { entityKind: 'forecast', entityId: 'main', status: initial, revision: 0, datasetUrl: null },
        dataset: null,
        runs: 0,
        getEntity: () => ({ ...service.entity }),
        getDataset: () => service.dataset,
        isBusy: () => service.entity.status === 'loading',
        onEntity: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
        run: () => {
            service.runs += 1;
            service.entity = { ...service.entity, status: 'loading' };
            listeners.forEach((listener) => listener(service.getEntity()));
            return Promise.resolve(service.getEntity());
        },
        finish: (dataset) => {
            service.dataset = dataset;
            service.entity = { ...service.entity, status: 'ready', revision: dataset.revision };
            listeners.forEach((listener) => listener(service.getEntity()));
        },
        listenerCount: () => listeners.size,
    };
    return service;
}

const T0 = 1764320000000;
const sessionEvents = () => [
    { type: 'turn-start', at: T0, prompt: 'Fix the parser' },
    { type: 'step', at: T0 + 10, id: 'r1', kind: 'read', tool: 'Read', title: 'Read parser.ts', status: 'done', locations: [{ path: '/work/demo/src/parser.ts' }] },
    { type: 'step', at: T0 + 20, id: 'w1', kind: 'write', tool: 'Edit', title: 'Edit parser.ts', status: 'done', locations: [{ path: '/work/demo/src/parser.ts' }], added: 3, removed: 1 },
    { type: 'turn-end', at: T0 + 30 },
];

test('the service joins the forecast to its datasets, computes one on open and rebuilds when it lands', async () => {
    const staticRoot = tmpDir('codexr-af-forecast-');
    fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify([{ relativePath: 'src/parser.ts', codeLines: 120 }, { relativePath: 'src/lexer.ts', codeLines: 80 }]));
    const forecast = fakeForecastService('idle');
    const service = new AgentFlowService({ root: '/work/demo', staticRoot, throttleMs: 1 });
    const flow = { service, reason: '' };
    const disposables = [];
    linkAgentFlowForecast(flow, { service: forecast }, disposables);
    assert.equal(forecast.runs, 0, 'nothing runs before a session opens');

    const source = new PushAgentTraceSource('ide-chat:forecast', 'ide-acp', 'Claude Code', 'Parser');
    source.push(sessionEvents());
    service.openSource(source);
    assert.equal(forecast.runs, 1, 'opening a session starts the first forecast, in the background');
    let dataset = service.rebuildNow();
    assert.equal(dataset.forecast.status, 'loading', 'Agent Flow does not wait for it');

    forecast.finish(forecastDataset([forecastFile('src/parser.ts', 'storm')]));
    // A machine that is busy rebuilds later (the wait grows with the last rebuild): up to 2 s.
    for (let i = 0; i < 200 && service.getDataset().forecast.status !== 'ready'; i += 1) { await new Promise((resolve) => setTimeout(resolve, 10)); }
    dataset = service.getDataset();
    assert.equal(dataset.forecast.status, 'ready', 'a new forecast rebuilds the open session');
    const parser = dataset.files.findIndex((file) => file.path === 'src/parser.ts');
    assert.deepEqual(dataset.forecast.riskyEdits.map((edit) => edit.file), [parser]);
    const written = JSON.parse(fs.readFileSync(path.join(staticRoot, 'agent-flow', 'agent-flow.json'), 'utf8'));
    assert.equal(written.forecast.storms, 1, 'the dataset file carries it too');

    service.openSource(source);
    assert.equal(forecast.runs, 1, 'a forecast that exists is not computed again');

    disposables.forEach((dispose) => dispose());
    assert.equal(forecast.listenerCount(), 0, 'unlinking stops listening to the forecast');
    assert.equal(service.rebuildNow().forecast, undefined, 'and the datasets have no forecast block after it');
    service.dispose();
    fs.rmSync(staticRoot, { recursive: true, force: true });
});

test('the adapter never retries a failed forecast nor forces one', () => {
    const failed = fakeForecastService('error');
    failed.entity.message = 'not a git repository';
    const source = agentFlowForecastSource(failed);
    source.ensure();
    assert.equal(failed.runs, 0, 'an error is not retried behind the person');
    assert.deepEqual(source.state(), { status: 'error', message: 'not a git repository', dataset: null });
    const busy = fakeForecastService('loading');
    agentFlowForecastSource(busy).ensure();
    assert.equal(busy.runs, 0, 'one already running is joined, not restarted');
});

test('linking is a no-op without either side', () => {
    const disposables = [];
    linkAgentFlowForecast({ service: null, reason: 'x' }, { service: fakeForecastService() }, disposables);
    linkAgentFlowForecast({ service: { setForecastSource() { throw new Error('called'); } }, reason: '' }, { service: null }, disposables);
    assert.deepEqual(disposables, []);
});
