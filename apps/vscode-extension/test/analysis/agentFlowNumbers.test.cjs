'use strict';

/**
 * The numbers Agent Flow counts and exports, with sessions as they really go
 * (holiday audit of December 2026, second round): permissions, tests whose
 * output is kept in a file, sessions opened after their edits, temporary
 * files, background sub-agents, rejected calls.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));

const { buildAgentFlowDataset } = out('agentFlowBuilder.js');
const { buildAgentFlowReport } = out('agentFlowReport.js');
const { agentFlowReportBaseName } = out('agentFlowReportArchive.js');
const { guestDataset } = out('agentFlowGuestView.js');
const { classifyShellCommand } = out('shellCommandClassifier.js');
const { AcpSessionEventMapper } = out('acpSessionEvents.js');
const { changedLineCounts } = out('stepLines.js');
const { AgentFlowService } = out('agentFlowService.js');
const { PushAgentTraceSource } = out('agentTraceSources.js');

const T0 = Date.parse('2026-12-20T10:00:00Z');
const ROOT = '/work/demo';
const metric = (file, loc = 10) => ({ path: file, loc, complexity: 1, language: 'TypeScript' });
const starts = (s) => ({ type: 'turn-start', at: T0 + s * 1000, prompt: 'Go' });
const ends = (s) => ({ type: 'turn-end', at: T0 + s * 1000, stopReason: 'end_turn' });
const step = (s, kind, files = [], extra = {}) => ({
    type: 'step', id: `s${s}`, at: T0 + s * 1000, kind, status: 'done', locations: files.map((file) => ({ path: file })), ...extra,
});
/** A shell step, read as the transcripts are. */
const shell = (s, command, extra = {}) => {
    const { kind, paths, created, deleted } = classifyShellCommand(command);
    return step(s, kind, paths, { created, deleted, command, ...extra });
};
const build = (events, base = [metric('src/a.ts')], extra = {}) => buildAgentFlowDataset({
    root: ROOT, session: { id: 'claude-code:x', source: 'claude-code', agent: 'Claude Code', label: 'x', startedAt: T0, updatedAt: T0, live: false },
    events, baseMetrics: base, revision: 1, now: T0, ...extra,
}).dataset;
const report = (...args) => buildAgentFlowReport(build(...args));

/** The trace of an IDE chat: [seconds, session event] pairs. */
function chat(entries) {
    const mapper = new AcpSessionEventMapper();
    return entries.flatMap(([s, event]) => mapper.map(event, T0 + s * 1000));
}

// ---- permissions ----------------------------------------------------------------

const asked = (command, outcome, after = []) => chat([
    [0, { type: 'user', text: 'Go' }],
    [1, { type: 'tool', id: 't1', title: command, toolKind: 'execute', status: 'pending', rawInput: JSON.stringify({ command }) }],
    [2, { type: 'permission', id: 'p1', toolCallId: 't1', title: command }],
    [4, { type: 'permission-resolved', id: 'p1', outcome }],
    ...after,
]);

test('a permission wait lasts until the person answers; the run after it is time of the tool', () => {
    const { turns, steps } = report(asked('npm test', 'allow_once', [[304, { type: 'tool', id: 't1', status: 'completed' }], [310, { type: 'turn-end' }]]));
    assert.equal(turns[0].permissionWaitMs, 2000);
    assert.deepEqual(steps.map((row) => [row.kind, row.durationMs]), [['execute', 307000], ['wait', 2000]]);
    assert.deepEqual([turns[0].idleMs, turns[0].idleGaps], [306000, 1], 'the five minutes of the run are a pause of the agent, not of the person');
});

test('a command the person rejected is no test run and checks no edit', () => {
    const events = asked('npm test', 'reject_once', [[4, { type: 'tool', id: 't1', status: 'failed' }], [6, { type: 'turn-end' }]]);
    events.splice(1, 0, step(0.5, 'write', ['src/a.ts']));
    const dataset = build(events);
    const { session } = buildAgentFlowReport(dataset);
    assert.deepEqual([session.testRuns, session.testsFailed, session.unverifiedEdits], [0, 0, 1]);
    assert.equal(dataset.turns[0].summary.testRuns, 0);
    assert.equal(dataset.turns[0].summary.testResult, 'none');
});

test('a guest does not read a piece of a command as the file a permission is for', () => {
    const dataset = build(asked('cat clients/ana.perez@acme.com', 'allow_once', [[6, { type: 'turn-end' }]]));
    assert.ok(dataset.files.some((file) => file.path.includes('ana.perez')), 'the host does');
    assert.equal(JSON.stringify(guestDataset(dataset)).includes('ana.perez'), false);
});

// ---- tests ------------------------------------------------------------------------

test('a test run whose output goes to a file is a test run, not an edit', () => {
    for (const command of ['npm test > /tmp/out.log 2>&1', 'npm test 2>&1 | tee test.log', 'pytest -q > results.txt', 'cd app && npm test 2>&1 | tail -20 > last.txt']) {
        const { session, turns } = report([starts(0), shell(1, command, { status: 'failed', exitCode: 1 }), ends(3)]);
        assert.deepEqual([session.testRuns, session.testsFailed, session.writes, session.executes, turns[0].timeToFirstWriteMs], [1, command.includes('|') ? 0 : 1, 0, 1, null], command);
    }
    assert.deepEqual(classifyShellCommand('npm test 2>&1 | tee test.log'), { kind: 'execute', paths: ['test.log'] }, 'the log is still a file of the step');
});

test('only what is piped from a test run is its log: a command after it writes files of its own', () => {
    const edits = ['npm test && cat > src/a.ts <<EOF\nx\nEOF', 'npm test; grep -v foo src/b.ts > src/a.ts', 'npm test\ncat b.md > src/a.ts', 'npm test || echo x | tee src/a.ts'];
    for (const command of edits) { assert.deepEqual([classifyShellCommand(command).kind, classifyShellCommand(command).paths.includes('src/a.ts')], ['write', true], command); }
    for (const command of ['npm test 2>&1 |\n tee out.log | tail -5', 'npm test |& sed s/a/b/ > out.log', 'npm test | (node fmt.js > out.log)']) {
        assert.deepEqual(classifyShellCommand(command), { kind: 'execute', paths: ['out.log'] }, command);
    }
});

test('a test run counts also in a line that starts by reading', () => {
    const { session } = report([starts(0), shell(1, 'cat src/a.ts && npm test'), shell(2, 'grep -n x src/a.ts; npm test'), shell(3, 'grep "npm test" src/a.ts'), ends(5)]);
    assert.equal(session.testRuns, 2);
});

test('a line that edits and runs the tests is both', () => {
    const dataset = build([starts(0), shell(1, 'rm src/a.ts && npm test', { exitCode: 0 }), ends(3)]);
    const { session } = buildAgentFlowReport(dataset);
    assert.deepEqual([session.testRuns, session.testsPassed, session.writes, session.unverifiedEdits], [1, 1, 1, 0]);
    assert.equal(dataset.turns[0].summary.testRuns, 1);
    assert.deepEqual(classifyShellCommand('sed -i s/a/b/ src/a.ts && npm test > t.log'), { kind: 'write', paths: ['src/a.ts', 't.log'] });
    assert.deepEqual(classifyShellCommand('echo x > notes.md && npm test'), { kind: 'write', paths: ['notes.md'] });
});

// ---- lines --------------------------------------------------------------------------

test('a patch over several files counts once in the session', () => {
    const dataset = build([starts(0), step(1, 'write', ['a.md', 'b.md', 'c.md'], { added: 30, removed: 0 }), ends(3)]);
    assert.equal(dataset.metrics.delta.codeLines, 30);
    assert.equal(dataset.turns[0].delta.codeLines, 30);
    assert.equal(dataset.files.find((file) => file.path === 'a.md').delta, null, 'nobody knows which lines are of which file');
});

test('a temporary file leaves no lines behind, in its turn or in a later one', () => {
    const wrote = step(1, 'write', ['tmp.py'], { created: ['tmp.py'], added: 100, removed: 0 });
    const same = build([starts(0), wrote, shell(2, 'rm tmp.py'), ends(3)]);
    assert.deepEqual([same.turns[0].delta.codeLines, same.metrics.delta.codeLines], [0, 0]);
    const later = build([starts(0), wrote, ends(2), starts(3), shell(4, 'mv tmp.py old.py'), shell(5, 'rm old.py'), ends(6)]);
    assert.deepEqual(later.turns.map((turn) => turn.delta.codeLines), [100, -100]);
    assert.equal(later.metrics.delta.codeLines, 0);
});

test('a temporary file written whole twice takes only its last lines with it', () => {
    const write = (s, added) => step(s, 'write', ['tmp.py'], { created: ['tmp.py'], added });
    const { metrics } = build([starts(0), write(1, 100), write(2, 120), shell(3, 'rm tmp.py'), ends(4)]);
    assert.equal(metrics.delta?.codeLines ?? 0, 0);
});

test('a session opened after its edits still says what they changed', (t) => {
    const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-flow-'));
    t.after(() => fs.rmSync(staticRoot, { recursive: true, force: true }));
    const dataFile = path.join(staticRoot, 'data.json');
    const write = (loc, at) => {
        fs.writeFileSync(dataFile, JSON.stringify([{ relativePath: 'src/a.ts', codeLines: loc }]));
        fs.utimesSync(dataFile, at / 1000, at / 1000);
    };
    // The analysis ran after the first edit (+45) and again after the second one (+5).
    write(145, T0 + 60_000);
    const source = new PushAgentTraceSource('ide-chat:1', 'ide-acp', 'Claude Code', 'x');
    source.push([starts(0), step(1, 'write', ['src/a.ts'], { added: 50, removed: 5 }), ends(3)]);
    const service = new AgentFlowService({ root: ROOT, staticRoot });
    t.after(() => service.dispose());
    service.openSource(source);
    assert.equal(service.rebuildNow().metrics.delta.codeLines, 45);
    source.push([starts(100), step(101, 'write', ['src/a.ts'], { added: 5, removed: 0 }), ends(103)]);
    write(150, T0 + 110_000);
    assert.equal(service.rebuildNow().metrics.delta.codeLines, 50, 'the measured part and the part from before');
});

test('an IDE edit counts the lines that changed, not the text its diff carries', () => {
    const before = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    const events = chat([[0, { type: 'user', text: 'Go' }], [1, {
        type: 'tool', id: 'e', toolKind: 'edit', status: 'completed',
        content: [{ type: 'diff', path: `${ROOT}/src/a.ts`, oldText: before, newText: before.replace('line 20\n', 'changed\n').replace('line 400\n', '') }],
    }]]);
    assert.deepEqual([events[1].added, events[1].removed], [1, 2]);
});

test('the lines of a diff are counted as a diff tool counts them, in a file of any size', () => {
    let seed = 7;
    const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    /** By the longest common subsequence: slow and sure. */
    const sure = (a, b) => {
        const row = new Array(b.length + 1).fill(0);
        for (const line of a) { let corner = 0; b.forEach((other, j) => { const up = row[j + 1]; row[j + 1] = line === other ? corner + 1 : Math.max(up, row[j]); corner = up; }); }
        return { added: b.length - row[b.length], removed: a.length - row[b.length] };
    };
    for (let i = 0; i < 400; i += 1) {
        const [a, b] = [0, 0].map(() => Array.from({ length: 1 + random(14) }, () => `l${random(5)}`));
        assert.deepEqual(changedLineCounts(a.join('\n'), b.join('\n')), sure(a, b), `${a} / ${b}`);
    }
    const long = Array.from({ length: 10000 }, (_, i) => `line ${i}`);
    assert.deepEqual(changedLineCounts(long.join('\n'), long.map((line, i) => (i === 5 || i === 9990 ? 'new' : line)).join('\n')), { added: 2, removed: 2 });
    assert.deepEqual(changedLineCounts('', 'a\nb\n'), { added: 2, removed: 0 });
    const other = long.map((line) => `other ${line}`);
    assert.deepEqual(changedLineCounts(long.join('\n'), other.join('\n')), { added: 10000, removed: 10000 }, 'rewritten whole');
});

test('an edit the person rejected counts nothing, also when the tool never says that it failed', () => {
    const { metrics, turns, files } = build(chat([
        [0, { type: 'user', text: 'Go' }],
        [1, { type: 'tool', id: 'e', title: 'Edit', toolKind: 'edit', status: 'pending', locations: [{ path: `${ROOT}/src/a.ts` }], content: [{ type: 'diff', path: `${ROOT}/src/a.ts`, oldText: 'a', newText: 'a\nb\nc' }] }],
        [2, { type: 'permission', id: 'p', toolCallId: 'e', title: 'Edit' }],
        [3, { type: 'permission-resolved', id: 'p', outcome: 'reject_once' }],
        [4, { type: 'turn-end' }],
    ]));
    assert.equal(files[0].touches.writes, 0);
    assert.deepEqual(turns[0].summary.files, []);
    assert.ok(!metrics.delta?.codeLines);
});

test('a measure that arrives once the next turn is open belongs to the turn that ended', () => {
    const measured = { type: 'metric-delta', turnId: 'end1', delta: { files: [{ path: `${ROOT}/src/a.ts`, changes: [{ metric: 'codeLines', before: 10, after: 40 }] }] } };
    const { turns } = report(chat([
        [0, { type: 'user', text: '1' }], [2, { type: 'turn-end', id: 'end1' }],
        [3, { type: 'user', text: '2' }], [4, measured], [5, { type: 'turn-end', id: 'end2' }],
    ]));
    assert.deepEqual(turns.map((turn) => turn.deltaCodeLines), [30, null]);
});

// ---- times and shares ------------------------------------------------------------------

test('what a background sub-agent does after the turn is no pause of the turn', () => {
    const { turns } = report([
        starts(0), step(1, 'delegate', [], { spawns: { id: 'D', label: 'x' } }), ends(5),
        step(100, 'read', ['src/a.ts'], { actor: 'D' }), step(300, 'read', ['src/a.ts'], { actor: 'D' }),
    ]);
    assert.deepEqual([turns[0].durationMs, turns[0].idleMs, turns[0].idleGaps], [5000, 0, 0]);
});

test('the revisit rate is a share of the reads, also when one read names several files', () => {
    const all = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    assert.equal(report([starts(0), step(1, 'read', all), step(2, 'read', all), ends(3)]).session.revisitRate, 0.5);
});

test('a session lasts from its first prompt, and its export names the day where the person is', () => {
    const { session } = report([starts(0), step(60, 'read', ['src/a.ts']), ends(100)]);
    assert.deepEqual([session.durationMs, session.activeMs], [100000, 100000]);
    const night = new Date(2026, 11, 20, 0, 30);
    const evening = new Date(2026, 11, 20, 23, 30);
    for (const date of [night, evening]) {
        assert.match(agentFlowReportBaseName({ session: { id: 'x' } }, date.getTime()), /^agent-flow-metrics-2026-12-20-/);
    }
});

// ---- files that come back, files moved twice ---------------------------------------------

test('a file removed and written again is there, in the city and in the turn\'s card', () => {
    const dataset = build([starts(0), shell(1, 'rm src/a.ts'), shell(2, 'cat > src/a.ts <<EOF\nx\nEOF'), ends(3)]);
    assert.equal(dataset.files.find((file) => file.path === 'src/a.ts').deleted, false);
    assert.deepEqual(dataset.turns[0].summary.files.map((row) => row.change), ['edited']);
    assert.equal(dataset.metrics.filesDeleted, 1, 'it was deleted once');
});

test('two moves in a row are one, and a move there and back is none', () => {
    const summary = (...commands) => {
        const dataset = build([starts(0), ...commands.map((command, i) => shell(i + 1, command)), ends(9)]);
        return dataset.turns[0].summary.files.map((row) => [row.change, dataset.files[row.file].path, row.from === undefined ? null : dataset.files[row.from].path]);
    };
    assert.deepEqual(summary('mv src/a.ts src/b.ts', 'mv src/b.ts src/c.ts'), [['moved', 'src/c.ts', 'src/a.ts']]);
    assert.deepEqual(summary('mv src/a.ts src/b.ts', 'mv src/b.ts src/a.ts'), []);
    assert.deepEqual(summary('mv src/a.ts src/b.ts', 'sed -i s/x/y/ src/b.ts', 'mv src/b.ts src/a.ts'), [['edited', 'src/a.ts', null]]);
});

// ---- shell tools of an ACP agent --------------------------------------------------

const ran = (rawInput, exitCode, after = []) => build(chat([
    [0, { type: 'user', text: 'Go' }],
    [1, { type: 'tool', id: 't', toolKind: 'execute', status: 'in_progress', rawInput: JSON.stringify(rawInput), content: [{ type: 'terminal', terminalId: 'term' }] }],
    [2, { type: 'terminal-output', terminalId: 'term', exitCode }],
    ...after,
]), [metric('src/a.ts'), metric('src/my file.ts')]);
const filesOf = (dataset) => dataset.steps[0].files.map((index) => dataset.files[index].path);

test('a command given as a list of words keeps its words', () => {
    assert.deepEqual(filesOf(ran({ command: ['cat', 'src/my file.ts'] }, 0)), ['src/my file.ts']);
    assert.deepEqual(filesOf(ran({ command: ['bash', '-lc', "cat 'src/my file.ts'"] }, 0)), ['src/my file.ts']);
});

test('the files of a command are found from the folder it runs in', () => {
    assert.deepEqual(filesOf(ran({ command: 'cat a.ts', cwd: `${ROOT}/src` }, 0)), ['src/a.ts']);
    assert.deepEqual(filesOf(ran({ command: ['cat', 'a.ts'], workdir: `${ROOT}/src` }, 0)), ['src/a.ts']);
});

test('a search that finds nothing did not fail, whatever its tool says afterwards', () => {
    const failedTool = [[3, { type: 'tool', id: 't', status: 'failed' }]];
    assert.equal(ran({ command: 'grep -rn foo src' }, 1).steps[0].status, 'done');
    assert.equal(ran({ command: 'grep -rn foo src' }, 1, failedTool).steps[0].status, 'done');
    assert.equal(ran({ command: 'grep -rn foo src' }, 2, failedTool).steps[0].status, 'failed');
    assert.equal(ran({ command: 'npm test' }, 1).steps[0].status, 'failed');
});

test('a search with no results is one too in a chat opened again, or when its terminal ends before its card says which it is', () => {
    const call = { type: 'tool', id: 't', toolKind: 'execute', rawInput: JSON.stringify({ command: 'grep -rn foo src' }) };
    const stored = [[1, { ...call, status: 'failed', content: [{ type: 'terminal', terminalId: 'term', exitCode: 1 }] }]];
    const early = [[1, { type: 'terminal-output', terminalId: 'term', exitCode: 1 }], [2, { ...call, status: 'failed', content: [{ type: 'terminal', terminalId: 'term' }] }]];
    for (const events of [stored, early]) {
        const [only] = build(chat([[0, { type: 'user', text: 'Go' }], ...events])).steps;
        assert.deepEqual([only.kind, only.status], ['search', 'done']);
    }
});

test('two files renamed in one command keep their lines', () => {
    const made = (s, file, added) => step(s, 'write', [file], { created: [file], added, removed: 0 });
    const lines = (...events) => build([starts(0), made(1, 'src/n.ts', 10), made(2, 'src/m.ts', 20), ...events, ends(9)]).turns[0].delta.codeLines;
    assert.equal(lines(), 30);
    assert.equal(lines(shell(3, 'mv src/n.ts src/x.ts && mv src/m.ts src/y.ts')), 30);
});
