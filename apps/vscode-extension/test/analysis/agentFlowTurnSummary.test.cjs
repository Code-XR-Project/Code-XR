'use strict';

/**
 * Agent Flow turn summary (#1127, docs/agent-flow/turn-summary.md): the core
 * summary of what each turn left behind, the test-command classifier it
 * relies on, and the runtime's card model, trigger rule and panel block.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));
const { isTestCommand } = out('testCommands.js');
const { summarizeTurn, attachTurnSummaries } = out('agentFlowTurnSummary.js');
const { testResultOf } = out('testOutput.js');
const { buildAgentFlowDataset } = out('agentFlowBuilder.js');
const { sampleEvents, sampleBaseMetrics, EXT_ROOT, T0 } = require('../manual/agent-flow/sampleSession.cjs');
const sample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'sample-dataset.json'));
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const clone = (value) => JSON.parse(JSON.stringify(value));
const ROOT = '/work/demo';
const session = { id: 's', source: 'fixture', agent: 'Test', label: 'Test', startedAt: 0, updatedAt: 0, live: false };
const pathOf = (dataset, index) => dataset.files[index].path;

function loadRuntimeApi() {
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
    return sandbox.CodeXRAgentFlowRuntime.__testing;
}

// ---- test commands ----------------------------------------------------------

test('isTestCommand: the common test runners, not builds, lints or reads', () => {
    for (const command of [
        'npm test', 'npm run test:unit -- dependencyGraphTooltip', 'npm run test', 'pnpm test', 'yarn test:e2e', 'bun test',
        'npx jest src/a.test.ts', 'npx vitest run', 'jest', 'pytest -k parser', 'python -m pytest tests', 'python3 -m unittest discover',
        'go test ./...', 'cargo test --lib', 'dotnet test', 'mvn test', './gradlew test', 'node --test test/a.test.cjs',
        'cd apps/x && npm test', 'CI=1 npm test', 'bash -lc "npm run test:unit"', 'npm run lint && npm test', 'make test', 'rspec spec/a_spec.rb',
        'npm --workspace=code-xr run test:unit', 'npm test --workspace=code-xr-ide',
    ]) {
        assert.equal(isTestCommand(command), true, command);
    }
    for (const command of ['npm run lint', 'npm run build', 'npm run typecheck', 'cat test/a.test.js', 'git status', 'go build ./...', 'cargo build', 'ls test', '', null, undefined]) {
        assert.equal(isTestCommand(command), false, String(command));
    }
});

test('testResultOf: failed or non-zero exit fails, done or exit 0 passes, running is none', () => {
    assert.equal(testResultOf({ kind: 'execute', command: 'npm test', status: 'failed' }), 'fail');
    assert.equal(testResultOf({ kind: 'execute', command: 'npm test', status: 'done', exitCode: 2 }), 'fail');
    assert.equal(testResultOf({ kind: 'execute', command: 'npm test', status: 'done', exitCode: 0 }), 'pass');
    assert.equal(testResultOf({ kind: 'execute', command: 'npm test', status: 'done' }), 'pass');
    assert.equal(testResultOf({ kind: 'execute', command: 'npm test', status: 'running' }), 'none');
});

// ---- the summary on the sample session ---------------------------------------

test('the builder attaches a summary to every turn of the sample session', () => {
    const { dataset } = buildAgentFlowDataset({
        root: EXT_ROOT, session: { ...session, startedAt: T0 }, events: sampleEvents(EXT_ROOT),
        baseMetrics: sampleBaseMetrics(EXT_ROOT), revision: 1, now: T0 + 600000,
    });
    assert.equal(dataset.turns.length, 4);
    assert.ok(dataset.turns.every((turn) => turn.summary && turn.summary.closed));
    const [explore, implement, panel, tidy] = dataset.turns.map((turn) => turn.summary);
    assert.deepEqual([explore.files.length, explore.testResult, explore.linesAdded], [0, 'none', null], 'an exploring turn changes nothing');
    assert.equal(explore.durationMs, 42000);

    assert.deepEqual(implement.created.map((i) => pathOf(dataset, i)), ['test/analysis/dependencyGraphTooltip.test.cjs']);
    assert.deepEqual(implement.edited.map((i) => pathOf(dataset, i)).sort(), [
        'templates/components/codexr/dependency-graph/dependencyGraphRuntime/datasetProjection.js',
        'templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js',
    ]);
    assert.deepEqual([implement.linesAdded, implement.linesRemoved], [80, 6]);
    assert.deepEqual(implement.tests.map((run) => run.result), ['fail', 'pass'], 'the failing run, then the fix');
    assert.equal(implement.testResult, 'pass', 'the verdict is the last run');
    assert.equal(implement.failures, 1);
    assert.equal(implement.floors, null, 'no functions given: no floors');

    assert.equal(panel.testResult, 'none', '`npm run lint` is not a test');
    assert.deepEqual(panel.edited.map((i) => pathOf(dataset, i)), ['templates/components/livepanel/dependencySummaryPanel.js', 'CHANGELOG.md']);

    assert.deepEqual(tidy.moved.map(([from, to]) => [pathOf(dataset, from), pathOf(dataset, to)]), [[
        'test/analysis/dependencyGraphTooltip.test.cjs', 'test/analysis/dependencyGraphFanTooltip.test.cjs',
    ]]);
    assert.deepEqual(tidy.deleted.map((i) => pathOf(dataset, i)), ['templates/components/livepanel/charts.js']);
    assert.deepEqual(tidy.created, [], 'a move is not a create');
    assert.deepEqual(tidy.files.map((row) => row.change), ['moved', 'edited', 'deleted']);
});

test('floors per file: built, taken down and rewritten functions (the committed sample has floors)', () => {
    const dataset = clone(sample);
    dataset.turns.forEach((turn) => { delete turn.summary; });
    const implement = summarizeTurn(dataset, 1);
    const byPath = (summary, suffix) => summary.files.find((row) => pathOf(dataset, row.file).endsWith(suffix));
    assert.deepEqual(byPath(implement, 'tooltipsAndSelection.js').floors.added, ['fanInOutRows']);
    assert.deepEqual(byPath(implement, 'tooltipsAndSelection.js').floors.changed, [], 'its fix rewrote the new function: still "added"');
    assert.deepEqual(byPath(implement, 'datasetProjection.js').floors.changed, ['buildExternalSummaryDataset']);
    const tidy = summarizeTurn(dataset, 3);
    assert.deepEqual(byPath(tidy, 'datasetProjection.js').floors.removed, ['renderBudgetNotice']);
    assert.deepEqual(byPath(tidy, 'dependencyGraphFanTooltip.test.cjs').floors.counts, { added: 0, removed: 0, changed: 0 }, 'a move brings its functions, it adds none');
    assert.equal(byPath(tidy, 'charts.js').floors, undefined, 'a deleted file lists no floors');
    assert.deepEqual(tidy.floors, { added: 0, removed: 1, changed: 1 });
    // The committed sample carries the same summaries the builder makes.
    assert.deepEqual(attachTurnSummaries(clone(dataset)).turns.map((turn) => turn.summary), sample.turns.map((turn) => turn.summary));
    assert.equal(summarizeTurn(dataset, 99), null);
});

test('net change: a file created and removed in the turn is not listed; deleted then recreated is an edit; an open turn', () => {
    const at = (n) => 1000 + n * 1000;
    const step = (n, extra) => ({ type: 'step', at: at(n), id: `t${n}`, status: 'done', ...extra });
    const events = [
        { type: 'turn-start', at: at(0), prompt: 'go' },
        step(1, { kind: 'write', tool: 'Write', locations: [{ path: `${ROOT}/tmp.js` }], created: [`${ROOT}/tmp.js`], added: 3 }),
        step(2, { kind: 'write', tool: 'Bash', command: 'rm tmp.js', locations: [{ path: `${ROOT}/tmp.js` }], deleted: [`${ROOT}/tmp.js`] }),
        step(3, { kind: 'write', tool: 'Bash', command: 'rm a.js', locations: [{ path: `${ROOT}/a.js` }], deleted: [`${ROOT}/a.js`] }),
        step(4, { kind: 'write', tool: 'Write', locations: [{ path: `${ROOT}/a.js` }], created: [`${ROOT}/a.js`], added: 5 }),
        { type: 'step', at: at(5), id: 't5', kind: 'execute', tool: 'Bash', command: 'pytest', status: 'running' },
    ];
    const { dataset } = buildAgentFlowDataset({
        root: ROOT, session, events, baseMetrics: [{ path: 'a.js', loc: 10 }], revision: 1, now: at(9),
    });
    const summary = dataset.turns[0].summary;
    assert.equal(summary.closed, false, 'no turn-end yet, no later turn');
    assert.deepEqual(summary.created, []);
    assert.deepEqual(summary.deleted, []);
    assert.deepEqual(summary.edited.map((i) => pathOf(dataset, i)), ['a.js']);
    assert.deepEqual(summary.tests.map((run) => run.result), ['none'], 'a test still running');
    assert.equal(summary.testResult, 'none');
    assert.equal(summary.durationMs, at(5) - at(0), 'an open turn lasts until its last step');
    assert.deepEqual([summary.linesAdded, summary.linesRemoved], [8, 0]);
});

// ---- runtime: card model, trigger, panel block --------------------------------

test('runtime card model: header, counts, file rows with their colours, tests verdict', () => {
    const api = loadRuntimeApi();
    const dataset = api.normalizeDataset(clone(sample));
    const timeline = api.buildTimeline(dataset);
    const card = api.turnSummaryModel(dataset, timeline, 1);
    assert.equal(card.title, 'Turn 2 summary');
    assert.match(card.subtitle, /^Go ahead and implement it/);
    assert.equal(card.lines.find((line) => line.key === 'files').text, '3 files: 1 created, 2 edited');
    assert.equal(card.lines.find((line) => line.key === 'lines').text, '+80 / -6 lines');
    assert.equal(card.lines.find((line) => line.key === 'floors').text, 'Functions: 5 added, 1 changed');
    const tests = card.lines.find((line) => line.key === 'tests');
    assert.equal(tests.text, 'Tests: passed (2 runs)');
    assert.match(card.lines.find((line) => line.key === 'lastTest').text, /^Last run: npm run test:unit -- dependencyGraph/, 'capped to one card line');
    assert.equal(tests.color, api.COLORS.executeOk);
    assert.equal(card.lines.find((line) => line.key === 'meta').text, '1 failed step  -  1m 07s');
    assert.deepEqual(card.rows.map((row) => [row.badge, row.file >= 0]), [['new', true], ['edit', true], ['edit', true]]);
    assert.equal(card.rows[0].color, api.COLORS.created);
    assert.equal(card.rows[1].color, api.COLORS.write);
    const tidy = api.turnSummaryModel(dataset, timeline, 3);
    assert.deepEqual(tidy.rows.map((row) => row.badge), ['move', 'edit', 'del']);
    assert.equal(tidy.rows[2].color, api.COLORS.deltaUp, 'deleted: the demolition red');
    assert.match(tidy.rows[1].detail, /-1 fn/);
    const quiet = api.turnSummaryModel(dataset, timeline, 0);
    assert.equal(quiet.lines.find((line) => line.key === 'files').text, 'No files changed');
    assert.equal(quiet.lines.find((line) => line.key === 'tests').text, 'Tests: none run');
    assert.equal(api.turnSummaryModel(dataset, timeline, 9), null);
    const old = clone(sample);
    old.turns.forEach((turn) => { delete turn.summary; });
    const oldData = api.normalizeDataset(old);
    assert.equal(api.turnSummaryModel(oldData, api.buildTimeline(oldData), 1), null, 'a dataset from before #1127 shows no card');
});

test('runtime trigger: a forward step onto the last step of a closed turn opens its card, a seek does not', () => {
    const api = loadRuntimeApi();
    const dataset = api.normalizeDataset(clone(sample));
    const timeline = api.buildTimeline(dataset);
    const ends = clone(timeline.turns.map((turn) => turn.end));
    assert.deepEqual(ends, [13, 23, 28, 32]);
    assert.equal(api.turnSummaryTrigger(timeline, 12, 13, 'step'), 0);
    assert.equal(api.turnSummaryTrigger(timeline, 22, 23, 'play'), 1);
    assert.equal(api.turnSummaryTrigger(timeline, 5, 23, 'seek'), -1, 'a seek lands, it does not pass');
    assert.equal(api.turnSummaryTrigger(timeline, 23, 22, 'step'), -1, 'stepping back');
    assert.equal(api.turnSummaryTrigger(timeline, 14, 15, 'play'), -1, 'mid-turn');
    // Live: the last turn has no end yet, then turn-end arrives while the playhead waits on its last step.
    const live = clone(sample);
    live.turns[3].endedAt = null;
    live.turns.forEach((turn) => { delete turn.summary; });
    const liveData = api.normalizeDataset(live);
    const liveTimeline = api.buildTimeline(liveData);
    assert.equal(api.turnSummaryTrigger(liveTimeline, 31, 32, 'play'), -1, 'an open turn shows nothing yet');
    assert.equal(api.turnSummaryTrigger(timeline, 32, 32, 'closed', liveTimeline), 3, 'the turn closed under the playhead');
    assert.equal(api.turnSummaryTrigger(timeline, 32, 32, 'closed', timeline), -1, 'already closed before the refresh');
});

test('runtime panel block: two compact lines for the latest turn finished at the playhead', () => {
    const api = loadRuntimeApi();
    const dataset = api.normalizeDataset(clone(sample));
    const timeline = api.buildTimeline(dataset);
    assert.equal(api.turnSummaryPanelLines(dataset, timeline, 20).head, 'T1: no files changed', 'mid-turn: the turn before, never one still ahead');
    const block = api.turnSummaryPanelLines(dataset, timeline, 23);
    assert.equal(block.head, 'T2: 3 files (1 new, 2 edited), +80 / -6, fn: 5 added, 1 changed');
    assert.equal(block.tests, 'Tests: passed (2 runs)  -  1 failed step  -  1m 07s');
    assert.equal(block.turn, 1);
    assert.equal(api.turnSummaryPanelLines(dataset, timeline, 5), null, 'before the first turn ends');
    assert.equal(api.turnSummaryPanelLines(dataset, timeline, -1), null);
});
