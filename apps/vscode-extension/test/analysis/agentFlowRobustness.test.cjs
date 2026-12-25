'use strict';

/**
 * Agent Flow core with the sessions people really have (holiday audit of
 * December 2026, docs/audit/2026-12-holidays/agent-flow.md): projects over the
 * file budget, calls that never ran, long shell lines, interrupted turns.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));

const { buildAgentFlowDataset } = out('agentFlowBuilder.js');

const ROOT = '/work/demo';
const session = (extra = {}) => ({ id: 's', source: 'fixture', agent: 'Test', label: 'Test', startedAt: 0, updatedAt: 0, live: false, ...extra });
const metric = (file, loc = 10) => ({ path: file, loc, functions: 1, complexity: 1, language: 'TypeScript' });
const build = (events, base, layout) => buildAgentFlowDataset({ session: session(), root: ROOT, events, baseMetrics: base, layout });
const step = (id, at, kind, file, extra = {}) => ({ type: 'step', id: String(id), at, kind, status: 'done', locations: file ? [{ path: file }] : [], ...extra });

// ---- the city stays put ------------------------------------------------------

/** Path -> its index and place, for every file of the first dataset. */
function moved(before, after) {
    const place = (file) => [file.index, file.x, file.z, file.w, file.d].join(' ');
    const now = new Map(after.files.map((file) => [file.path, place(file)]));
    return before.files.filter((file) => now.get(file.path) !== place(file)).map((file) => file.path);
}

test('a project over the file budget keeps its city while the session goes on', () => {
    const base = Array.from({ length: 2000 }, (_, i) => metric(`src/d${i % 40}/f${i}.ts`, 2000 - i));
    const events = [step(1, 1, 'read', 'src/d0/f0.ts')];
    const first = build(events, base);
    // A small file the first city had no room for: it goes beside it.
    events.push(step(2, 2, 'write', 'src/d39/f1999.ts'));
    const second = build(events, base, first.layout);
    assert.deepEqual(moved(first.dataset, second.dataset), []);
    assert.ok(second.dataset.files.some((file) => file.path === 'src/d39/f1999.ts'), 'the touched file is drawn');
});

test('files that arrive beside the city do not move those already there', () => {
    const base = [metric('src/a.ts'), metric('src/b.ts')];
    const events = [];
    let previous = null;
    let layout;
    for (let i = 0; i < 24; i += 1) {
        // Each one is older than the last: a sub-agent's file read late.
        events.push(step(i, 100 - i, 'read', `notes/n${i}.md`));
        const result = build(events, base, layout);
        if (previous) { assert.deepEqual(moved(previous, result.dataset), [], `arrival ${i}`); }
        previous = result.dataset;
        layout = result.layout;
    }
});

// ---- shell lines as a shell reads them ----------------------------------------

const { classifyShellCommand, isTestCommand } = out('shellCommandClassifier.js');
/** What a line did to files, without the lists that are empty. */
const did = (line) => classifyShellCommand(line);
const RUN = { kind: 'execute', paths: [] };

test('text inside quotes, here-documents and substitutions is not a command', () => {
    assert.deepEqual(did('git commit -m "remove; rm src/a.ts"'), RUN);
    assert.deepEqual(did('git commit -m "a -> b.ts > c.ts"'), RUN);
    assert.deepEqual(did('echo "say \\"hi\\"; rm src/a.ts"'), RUN);
    assert.deepEqual(did(`git commit -m "$(cat <<'EOF'\nfix(x): don't lose it\n\nrm src/a.ts; mv a.ts b.ts > c.ts\nEOF\n)"`), RUN);
    assert.deepEqual(did(`python3 - <<'PY'\nimport os\nrm = "src/a.ts"\nos.remove(rm); print(1 > 2)\nPY`), RUN);
    assert.deepEqual(did(`cat > src/new.ts <<EOF\nrm src/a.ts\nEOF\nrm src/b.ts`), { kind: 'write', paths: ['src/new.ts', 'src/b.ts'], deleted: ['src/b.ts'] });
    assert.deepEqual(did('npm run build # rm src/a.ts'), RUN);
    assert.deepEqual(did('node -e "if (a > b.c) { x() }"'), RUN);
});

test('a line break, `&` and a subshell separate commands', () => {
    assert.deepEqual(did('cd app\nrm src/a.ts'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('npm run dev & rm src/a.ts'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('(cd app && rm src/a.ts)'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('rm src/a.ts \\\n  src/b.ts'), { kind: 'write', paths: ['src/a.ts', 'src/b.ts'], deleted: ['src/a.ts', 'src/b.ts'] });
    assert.deepEqual(did('cat src/a.ts\nnpm test'), { kind: 'read', paths: ['src/a.ts'] });
});

test('redirections are not files the command works on', () => {
    assert.deepEqual(did('cat src/a.ts 2>/dev/null'), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did('cat src/a.ts 2> err.log'), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did('rm src/a.ts 2>/dev/null || true'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('grep -rn x src/ 2>&1 | head'), { kind: 'search', paths: ['src/'] });
    assert.deepEqual(did('npm test > out/test.log 2>&1'), { kind: 'write', paths: ['out/test.log'] });
    assert.deepEqual(did('npm test >out/test.log'), { kind: 'write', paths: ['out/test.log'] });
    assert.deepEqual(did('npm run build >nul 2>nul'), RUN);
});

test('wrappers and prefixes do not hide the command', () => {
    const removed = { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] };
    for (const line of [
        `bash -lc "rm src/a.ts"`, `bash -c 'cd x && rm src/a.ts'`, 'sudo -u me rm src/a.ts', 'FORCE=1 rm src/a.ts', 'env A=1 rm src/a.ts',
        'time rm src/a.ts', 'timeout 60 rm src/a.ts', 'for f in 1 2; do rm src/a.ts; done', 'if true; then rm src/a.ts; fi',
        'powershell -NoProfile -Command "Remove-Item src/a.ts"', 'git -c core.x=1 rm src/a.ts', 'git -C src rm a.ts',
    ]) { assert.deepEqual(did(line), removed, line); }
    assert.deepEqual(did('bash scripts/run.sh -c x'), RUN);
    assert.equal(isTestCommand('CI=1 bash -c "cd x && npx jest"'), true);
});

test('the script of a sed or an awk and the tests of a find are not files', () => {
    assert.deepEqual(did(`sed -n '/a.b/,/c.d/p' src/a.ts`), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did(`awk '/a.b/ {print}' src/a.ts`), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did(`sed -i '$d' src/a.ts src/b.ts`), { kind: 'write', paths: ['src/a.ts', 'src/b.ts'] });
    assert.deepEqual(did(`sed -i -e 's/a.b/c.d/' src/a.ts`), { kind: 'write', paths: ['src/a.ts'] });
    assert.deepEqual(did(`find src/core -not -path './node_modules/x.y' -name "a.ts"`), { kind: 'search', paths: ['src/core'] });
    assert.deepEqual(did('Set-Content src/a.ts -Value "b.c"'), { kind: 'write', paths: ['src/a.ts'] });
});

test('Windows paths keep their backslashes', () => {
    assert.deepEqual(did('del src\\a.ts'), { kind: 'write', paths: ['src\\a.ts'], deleted: ['src\\a.ts'] });
    assert.deepEqual(did('rm "C:\\work\\demo\\src\\a.ts"').deleted, ['C:\\work\\demo\\src\\a.ts']);
    assert.deepEqual(did('cat my\\ file.ts'), { kind: 'read', paths: ['my file.ts'] });
});

// ---- calls that failed without doing anything -----------------------------------

const { parseClaudeCodeTranscript } = out('claudeCodeTranscript.js');
const vm = require('node:vm');
const { readAssembledRuntime, installCommonRuntime } = require('../helpers/runtimeAssembly.cjs');

/** A Claude Code transcript from short entries, one second apart. */
function transcript(entries) {
    let at = Date.parse('2026-12-25T10:00:00Z');
    return entries.map((entry) => { at += 1000; return JSON.stringify({ timestamp: new Date(at).toISOString(), cwd: ROOT, sessionId: 's', ...entry }); }).join('\n');
}
const said = (content, extra = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
const called = (id, name, input, extra = {}) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }], ...extra } });
const answered = (id, content, isError = false, toolUseResult = undefined) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, toolUseResult });
const claude = (entries) => parseClaudeCodeTranscript(transcript(entries)).events;

/** The runtime's pure functions (no document, nothing boots). */
function runtime() {
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox);
    return sandbox.CodeXRAgentFlowRuntime.__testing;
}

const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).";
const byPath = (dataset, file) => dataset.files.find((candidate) => candidate.path === file);

test('a rejected or impossible call leaves the city as it was', () => {
    const { dataset } = build(claude([
        said('Clean up'),
        called('t1', 'Edit', { file_path: `${ROOT}/src/a.ts`, old_string: 'x', new_string: 'y\nz' }), answered('t1', REJECTED, true),
        called('t2', 'Bash', { command: 'cd src && rm b.ts && rm src/b.ts' }), answered('t2', REJECTED, true),
        called('t3', 'Read', { file_path: `${ROOT}/src/typo.ts` }), answered('t3', '<tool_use_error>File does not exist.</tool_use_error>', true),
        called('t4', 'Bash', { command: 'rm src/gone.ts' }), answered('t4', "Exit code 1\nrm: cannot remove 'src/gone.ts'", true),
    ]), [metric('src/a.ts', 30), metric('src/b.ts', 20)]);
    assert.deepEqual(dataset.files.map((file) => file.path).sort(), ['src/a.ts', 'src/b.ts'], 'no building for a file that never was');
    assert.deepEqual(byPath(dataset, 'src/a.ts').touches, { reads: 0, writes: 0, searches: 0, executes: 0 });
    assert.equal(byPath(dataset, 'src/a.ts').delta, null);
    assert.equal(byPath(dataset, 'src/b.ts').deleted, false);
    assert.equal(dataset.metrics.failures, 4);
    assert.equal(dataset.metrics.blindWrites, 0);
    assert.equal(dataset.metrics.unverifiedEdits, 0);
    assert.deepEqual(dataset.turns[0].summary.edited, []);
    assert.deepEqual(dataset.turns[0].summary.deleted, []);

    const { stateAt } = runtime();
    const end = stateAt(JSON.parse(JSON.stringify(dataset)), dataset.steps.length - 1);
    const a = end.files[byPath(dataset, 'src/a.ts').index];
    assert.equal(a.loc, 30, 'the scene says the same: its lines did not change');
    assert.equal(a.touches.writes, 0);
    assert.equal(a.blind, false);
    assert.equal(end.files[byPath(dataset, 'src/b.ts').index].deleted, false);
    assert.equal(end.counts.failures, 4);
});

test('a shell line that failed after doing part of its work keeps it', () => {
    const { dataset } = build(claude([
        said('Go'),
        called('t1', 'Bash', { command: 'rm src/a.ts && npm test' }), answered('t1', 'Exit code 1\n1 failing', true),
        called('t2', 'Bash', { command: 'npm test > out/test.log' }), answered('t2', 'Exit code 1', true),
    ]), [metric('src/a.ts')]);
    assert.equal(byPath(dataset, 'src/a.ts').deleted, true);
    assert.equal(byPath(dataset, 'out/test.log').touches.writes, 1);
});

// ---- turns ---------------------------------------------------------------------

const turnsOf = (entries) => build(claude(entries), []).dataset.turns.map((turn) => [turn.prompt, turn.stepStart, turn.stopReason ?? null]);
const answer = (text, id) => ({ type: 'assistant', message: { role: 'assistant', id, stop_reason: 'end_turn', content: [{ type: 'text', text }] } });

test('an answer written in several lines closes its turn once', () => {
    assert.deepEqual(turnsOf([said('Hello'), answer('Thinking', 'm1'), answer('Hi', 'm1')]), [['Hello', -1, 'end_turn']]);
});

test('what Claude Code writes as the person is not a prompt', () => {
    assert.deepEqual(turnsOf([
        said('Fix it'), called('t1', 'Read', { file_path: 'a.ts' }), answered('t1', 'x'),
        said('This session is being continued from a previous conversation...', { isCompactSummary: true }),
        called('t2', 'Read', { file_path: 'a.ts' }), answered('t2', 'x'), answer('Done', 'm1'),
        said('<bash-input>ls</bash-input>'), said('<bash-stdout>a.ts</bash-stdout>'),
    ]), [['Fix it', 0, 'end_turn']]);
    // A background task that ends wakes the agent: a turn nobody typed.
    assert.deepEqual(turnsOf([said('Go'), answer('Started', 'm1'), said('<task-notification>\n<task-id>x</task-id>'), called('t1', 'Read', { file_path: 'a.ts' })]),
        [['Go', -1, 'end_turn'], ['', 0, null]]);
});

test('Escape ends the turn', () => {
    assert.deepEqual(turnsOf([said('Go'), called('t1', 'Bash', { command: 'npm test' }), said([{ type: 'text', text: '[Request interrupted by user for tool use]' }])]),
        [['Go', 0, 'cancelled']]);
});

test('a sub-agent that goes on after the turn ended opens no turn', () => {
    const events = [
        { type: 'turn-start', at: 1, prompt: 'Go' }, step('d', 2, 'delegate', null, { spawns: { id: 'd', label: 'Explore' } }), { type: 'turn-end', at: 3 },
        step('s1', 4, 'read', 'a.ts', { actor: 'd' }), step('s2', 5, 'read', 'b.ts', { actor: 'd' }),
        { type: 'turn-start', at: 6, prompt: 'Next' }, step('m', 7, 'read', 'a.ts'),
    ];
    assert.deepEqual(build(events, []).dataset.turns.map((turn) => [turn.prompt, turn.stepStart, turn.stepEnd]), [['Go', 0, 2], ['Next', 3, 3]]);
});
