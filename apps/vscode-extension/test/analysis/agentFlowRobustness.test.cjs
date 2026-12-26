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

const { classifyShellCommand } = out('shellCommandClassifier.js');
const { isTestCommand } = out('testCommands.js');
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
    assert.deepEqual(did('cd app\nrm src/a.ts'), { kind: 'write', paths: ['app/src/a.ts'], deleted: ['app/src/a.ts'] });
    assert.deepEqual(did('npm run dev & rm src/a.ts'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('(cd app && rm src/a.ts)'), { kind: 'write', paths: ['app/src/a.ts'], deleted: ['app/src/a.ts'] });
    assert.deepEqual(did('rm src/a.ts \\\n  src/b.ts'), { kind: 'write', paths: ['src/a.ts', 'src/b.ts'], deleted: ['src/a.ts', 'src/b.ts'] });
    assert.deepEqual(did('cat src/a.ts\nnpm test'), { kind: 'read', paths: ['src/a.ts'] });
});

test('redirections are not files the command works on', () => {
    assert.deepEqual(did('cat src/a.ts 2>/dev/null'), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did('cat src/a.ts 2> err.log'), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did('rm src/a.ts 2>/dev/null || true'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('grep -rn x src/ 2>&1 | head'), { kind: 'search', paths: ['src/'] });
    assert.deepEqual(did('npm test > out/test.log 2>&1'), { kind: 'execute', paths: ['out/test.log'] });
    assert.deepEqual(did('npm run build >out/build.log'), { kind: 'write', paths: ['out/build.log'] });
    assert.deepEqual(did('npm run build >nul 2>nul'), RUN);
});

test('wrappers and prefixes do not hide the command', () => {
    const removed = { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] };
    for (const line of [
        `bash -lc "rm src/a.ts"`, `bash -c 'cd src && rm a.ts'`, 'sudo -u me rm src/a.ts', 'FORCE=1 rm src/a.ts', 'env A=1 rm src/a.ts',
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

test('a Windows folder that ends in a backslash, or whose name is in brackets, is one path', () => {
    assert.deepEqual(did('Get-Content app\\[id]\\page.tsx'), { kind: 'read', paths: ['app\\[id]\\page.tsx'] });
    assert.deepEqual(did('rm src\\(group)\\page.tsx').deleted, ['src\\(group)\\page.tsx']);
    assert.deepEqual(did('Remove-Item src\\old\\ -Recurse').deleted, ['src\\old\\']);
    assert.deepEqual(did('cd "C:\\w\\p\\"; Remove-Item src\\old\\x.ts').deleted, ['C:\\w\\p/src\\old\\x.ts']);
    // A shell's own escapes stay escapes.
    assert.deepEqual(did('cat app/\\[id\\]/page.tsx'), { kind: 'read', paths: ['app/[id]/page.tsx'] });
    assert.deepEqual(did('cat \\[id\\]/page.tsx'), { kind: 'read', paths: ['[id]/page.tsx'] });
    assert.deepEqual(did('rm src/My\\ Notes.md').deleted, ['src/My Notes.md']);
    assert.deepEqual(did('echo "say \\"hi\\""; rm src/a.ts').deleted, ['src/a.ts']);
});

test('sums, very deep nesting and the empty suffix of a macOS sed', () => {
    assert.deepEqual(did('echo $((1<<3)); rm src/a.ts').deleted, ['src/a.ts']);
    assert.deepEqual(did('echo $((2*(1<<3))); rm src/a.ts').deleted, ['src/a.ts']);
    for (const open of ['(', '"$(', '$(']) { assert.doesNotThrow(() => did(`echo $(${open.repeat(20000)}`)); }
    assert.deepEqual(did("sed -i '' 's/a/b/' src/a.ts"), { kind: 'write', paths: ['src/a.ts'] });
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
    assert.equal(byPath(dataset, 'out/test.log').touches.executes, 1);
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
    // One that only says so to the person changes nothing: no turn.
    assert.deepEqual(turnsOf([said('Go'), answer('Started', 'm1'), said('<task-notification>\n<task-id>x</task-id>'), answer('It ended', 'm2'), said('Next')]),
        [['Go', -1, 'end_turn'], ['Next', -1, null]]);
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

// ---- numbers and paths ------------------------------------------------------------

const { parseCodexRollout } = out('codexRollout.js');
const { AcpSessionEventMapper } = out('acpSessionEvents.js');
const { relativeToRoot } = out('agentFlowPaths.js');

test('an edit counts the lines that changed, not the lines of its text', () => {
    const patch = [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, lines: [' a', '-b', '+b2', '+b3', ' c'] }];
    const { dataset } = build(claude([
        said('Go'),
        called('t1', 'Write', { file_path: `${ROOT}/src/a.ts`, content: 'a\nb2\nb3\nc\n' }),
        answered('t1', 'ok', false, { type: 'update', filePath: `${ROOT}/src/a.ts`, structuredPatch: patch }),
        called('t2', 'Write', { file_path: `${ROOT}/src/new.ts`, content: 'a\nb\n' }),
        answered('t2', 'ok', false, { type: 'create', filePath: `${ROOT}/src/new.ts`, content: 'a\nb\n', structuredPatch: [] }),
    ]), [metric('src/a.ts', 3)]);
    assert.deepEqual(dataset.steps.map((s) => [s.added, s.removed ?? 0]), [[2, 1], [2, 0]]);
});

test('a file that a sub-agent writes from nothing counts as created', () => {
    // The transcript of a sub-agent has the text of the answer and no toolUseResult.
    const { dataset } = build(claude([
        said('Go'),
        called('t1', 'Write', { file_path: `${ROOT}/src/new.ts`, content: 'a\nb\n' }),
        answered('t1', `File created successfully at: ${ROOT}/src/new.ts (file state is current in your context)`, false),
        called('t2', 'Write', { file_path: `${ROOT}/src/a.ts`, content: 'a\n' }),
        answered('t2', `The file ${ROOT}/src/a.ts has been updated successfully.`, false),
    ]), [metric('src/a.ts', 3)]);
    assert.deepEqual([byPath(dataset, 'src/new.ts').created, byPath(dataset, 'src/a.ts').created, dataset.metrics.filesCreated], [true, false, 1]);
});

test('the edits of a sub-agent count the lines that changed, without a patch to read them from', () => {
    const file = `${ROOT}/src/a.ts`;
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    const text = (list) => `${list.join('\n')}\n`;
    const rewritten = ['// new', ...lines.slice(0, 39), 'last'];
    const updated = `The file ${file} has been updated successfully. (file state is current in your context)`;
    const { dataset } = build(claude([
        said('Go'),
        called('t1', 'Edit', { file_path: file, old_string: 'a\nb\nc\nd', new_string: 'a\nb\nB2\nc\nd' }),
        answered('t1', updated, false),
        called('t2', 'Read', { file_path: file }),
        answered('t2', text(lines).split('\n').map((line, i) => `${i + 1}\t${line}`).join('\n'), false),
        called('t3', 'Write', { file_path: file, content: text(rewritten) }),
        answered('t3', updated, false),
        called('t4', 'Edit', { file_path: file, old_string: 'line', new_string: 'row', replace_all: true }),
        answered('t4', updated, false),
    ]), [metric('src/a.ts', 40)]);
    assert.deepEqual(dataset.steps.filter((s) => s.kind === 'write').map((s) => [s.added, s.removed]), [[1, 0], [2, 1], [39, 39]]);
});

test('a sub-agent that deletes lines, or a file that it writes again, counts what git would', () => {
    const file = `${ROOT}/src/a.ts`;
    const updated = `The file ${file} has been updated successfully.`;
    const { dataset } = build(claude([
        said('Go'),
        called('t1', 'Read', { file_path: file }),
        answered('t1', '1\ta\n2\tb\n3\tc\n4\td\n5\t', false),
        called('t2', 'Edit', { file_path: file, old_string: 'b\nc', new_string: '' }),
        answered('t2', updated, false),
        called('t3', 'Bash', { command: `rm ${file}` }),
        answered('t3', '', false),
        called('t4', 'Write', { file_path: file, content: 'a\nd\ne\n' }),
        answered('t4', `File created successfully at: ${file}`, false),
    ]), [metric('src/a.ts', 3)]);
    assert.deepEqual(dataset.steps.filter((s) => s.tool === 'Edit' || s.tool === 'Write').map((s) => [s.added, s.removed ?? 0]), [[0, 2], [3, 0]]);
});

const rollout = (items) => parseCodexRollout(items.map(([type, payload], i) => JSON.stringify({ timestamp: new Date(1e12 + i * 1000).toISOString(), type, payload })).join('\n')).events;

test('Codex says the exit code in words, and runs commands in a folder of its own', () => {
    const { dataset } = build(rollout([
        ['session_meta', { id: 's', cwd: `${ROOT}/apps/x` }],
        ['response_item', { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: JSON.stringify({ cmd: 'cat src/a.ts' }) }],
        ['response_item', { type: 'function_call_output', call_id: 'c1', output: 'Chunk ID: 1\nProcess exited with code 0\nOutput:\nExit code: 3' }],
        ['response_item', { type: 'function_call', name: 'shell', call_id: 'c2', arguments: JSON.stringify({ command: ['bash', '-lc', 'cat b.ts'], workdir: `${ROOT}/lib` }) }],
        ['response_item', { type: 'function_call_output', call_id: 'c2', output: 'Process exited with code 0\nOutput:\n' }],
        ['response_item', { type: 'function_call', name: 'shell', call_id: 'c3', arguments: JSON.stringify({ command: ['git', 'commit', '-m', 'drop it; rm src/a.ts'] }) }],
        ['response_item', { type: 'function_call_output', call_id: 'c3', output: 'Exit code: 1\nWall time: 0.1 seconds\nOutput:\nnothing' }],
    ]), [metric('apps/x/src/a.ts'), metric('lib/b.ts'), metric('src/a.ts')]);
    assert.equal(byPath(dataset, 'apps/x/src/a.ts').touches.reads, 1);
    assert.equal(byPath(dataset, 'lib/b.ts').touches.reads, 1);
    assert.deepEqual(dataset.steps.map((s) => [s.status, s.exitCode]), [['done', 0], ['done', 0], ['failed', 1]]);
    assert.equal(dataset.files.length, 3);
});

test('a search of Codex that finds nothing did not fail', () => {
    const line = (payload, at) => JSON.stringify({ timestamp: new Date(1e12 + at).toISOString(), type: 'response_item', payload });
    const text = [
        line({ type: 'function_call', call_id: '1', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'rg foo src/a.ts'] }) }, 1),
        line({ type: 'function_call_output', call_id: '1', output: 'Exit code: 1\nWall time: 0 seconds\nOutput:\n' }, 2),
    ].join('\n');
    const { dataset } = build(parseCodexRollout(text).events, [metric('src/a.ts')]);
    assert.equal(dataset.steps[0].status, 'done');
    assert.equal(byPath(dataset, 'src/a.ts').touches.searches, 1);
});

test('relative paths start from the folder the agent was in', () => {
    const { dataset } = build(claude([
        { ...said('Go'), cwd: `${ROOT}/apps/x` },
        { ...called('t1', 'Bash', { command: 'cat src/a.ts' }), cwd: `${ROOT}/apps/x` }, answered('t1', 'x'),
        { ...called('t2', 'Bash', { command: 'grep -rn foo ../y' }), cwd: `${ROOT}/apps/x` },
        answered('t2', 'x', false, { stdout: '../y/b.ts:3:foo' }),
    ]), [metric('apps/x/src/a.ts'), metric('apps/y/b.ts')]);
    assert.deepEqual(dataset.files.map((file) => [file.path, file.touches.reads, file.touches.searches]), [['apps/x/src/a.ts', 1, 0], ['apps/y/b.ts', 0, 1]]);
});

test('the ways Windows writes one path are one building', () => {
    const root = 'C:\\Work\\Demo';
    for (const spelled of ['/c/Work/Demo/src/a.ts', '/mnt/c/work/demo/src/a.ts', '\\\\?\\C:\\Work\\Demo\\src\\a.ts', 'c:/work/demo/lib/../src/a.ts']) {
        assert.equal(relativeToRoot(root, spelled), 'src/a.ts', spelled);
    }
    assert.equal(relativeToRoot('\\\\Server\\Share\\Demo', '\\\\server\\share\\demo\\src\\a.ts'), 'src/a.ts');
    assert.equal(relativeToRoot('/work/demo', '/c/work/demo/a.ts'), null);
    const { dataset } = buildAgentFlowDataset({ session: session(), root, events: [step(1, 1, 'read', 'SRC\\A.ts'), step(2, 2, 'write', 'src/a.ts')], baseMetrics: [metric('src/a.ts')] });
    assert.deepEqual(dataset.files.map((file) => [file.path, file.touches.reads, file.touches.writes]), [['src/a.ts', 1, 1]]);
});

test('removing or moving a folder takes its files with it', () => {
    const base = [metric('src/old/a.ts'), metric('src/old/in/b.ts'), metric('src/keep.ts')];
    const removed = build([step(1, 1, 'write', 'src/old', { deleted: ['src/old'] })], base).dataset;
    assert.deepEqual(removed.files.map((file) => [file.path, file.deleted]), [['src/old/a.ts', true], ['src/old/in/b.ts', true], ['src/keep.ts', false]]);
    const events = claude([said('Go'), called('t1', 'Bash', { command: 'git mv src/old src/new' }), answered('t1', '')]);
    const moved = build(events, base).dataset;
    assert.deepEqual(moved.files.filter((file) => file.created).map((file) => file.path).sort(), ['src/new/a.ts', 'src/new/in/b.ts']);
    assert.equal(moved.steps[0].moves.length, 2);
    const into = build(events, [...base, metric('src/new/x.ts')]).dataset;
    assert.deepEqual(into.files.filter((file) => file.created).map((file) => file.path).sort(), ['src/new/old/a.ts', 'src/new/old/in/b.ts']);
});

test('a folder moved into a folder just made, with others, or to a name with a dot', () => {
    const base = [metric('src/old/x.ts'), metric('src/b/x.ts'), metric('src/v1.2/y.ts')];
    const made = (...commands) => build(claude([said('Go'), ...commands.flatMap((command, i) => [called(`t${i}`, 'Bash', { command }), answered(`t${i}`, '')])]), base)
        .dataset.files.filter((file) => file.created).map((file) => file.path).sort();
    assert.deepEqual(made('mkdir -p src/legacy && mv src/old src/legacy/'), ['src/legacy/old/x.ts']);
    assert.deepEqual(made('mkdir -p archive', 'mv src/old archive/'), ['archive/old/x.ts']);
    assert.deepEqual(made('mv src/old src/b lib'), ['lib/b/x.ts', 'lib/old/x.ts']);
    assert.deepEqual(made('git mv src/v1.2 src/v1.3'), ['src/v1.3/y.ts']);
    assert.deepEqual(made('mv src/old src/new'), ['src/new/x.ts']);
    // Removed, and something else made: nothing moved.
    assert.deepEqual(made('rm -rf src/old && touch src/a.ts'), ['src/a.ts']);
});

test('a clock set back does not reorder the session', () => {
    const line = (time, entry) => JSON.stringify({ timestamp: `2026-12-25T${time}Z`, ...entry });
    const text = [
        line('10:00:00', said('Go')), line('10:00:05', called('t1', 'Read', { file_path: 'a.ts' })),
        line('09:00:00', answered('t1', 'x')), line('09:00:05', called('t2', 'Edit', { file_path: 'a.ts', old_string: 'a', new_string: 'b' })),
    ].join('\n');
    const { dataset } = build(parseClaudeCodeTranscript(text).events, []);
    assert.deepEqual(dataset.steps.map((s) => [s.kind, s.turn]), [['read', 0], ['write', 0]]);
    assert.equal(dataset.turns.length, 1);
});

test('an ACP card that says what it does later becomes that step', () => {
    const mapper = new AcpSessionEventMapper();
    const events = [
        ...mapper.map({ type: 'user', text: 'Go' }, 1),
        ...mapper.map({ type: 'tool', id: 't', title: 'Tool', status: 'pending' }, 2),
        ...mapper.map({ type: 'tool', id: 't', toolKind: 'delete', status: 'completed', locations: [{ path: `${ROOT}/src/a.ts` }] }, 3),
    ];
    const { dataset } = build(events, [metric('src/a.ts')]);
    assert.equal(dataset.steps[0].kind, 'write');
    assert.equal(byPath(dataset, 'src/a.ts').deleted, true);
});

test('the report and the turn summary agree on what a test run is', () => {
    for (const line of ['uv run pytest -q', 'poetry run pytest', 'docker compose exec app npm test', 'yarn jest', 'pnpm exec vitest run', 'gradle :app:test',
        './gradlew clean check', 'mvn -q clean verify', 'make -j4 check', 'npx playwright test', 'cypress run', 'bundle exec rspec']) { assert.equal(isTestCommand(line), true, line); }
    for (const line of ['npx playwright install', 'docker run app', 'uv run main.py', 'make build', 'git commit -m "npm test"']) { assert.equal(isTestCommand(line), false, line); }
    assert.equal(out('agentFlowReport.js').isTestCommand, isTestCommand);
});

test('a runner behind another command is a test run', () => {
    for (const line of ['cross-env NODE_ENV=test jest', 'npx cross-env A=1 jest', 'npx c8 mocha', 'xvfb-run -a npm test', 'coverage run -m pytest', 'find . | xargs -n 1 jest', 'watch npm test']) {
        assert.equal(isTestCommand(line), true, line);
    }
    for (const line of ['cross-env NODE_ENV=production webpack', 'xargs rm', 'coverage report', 'watch']) { assert.equal(isTestCommand(line), false, line); }
});

test('a long minified line does not stop the analysis', () => {
    const { definedFunctionName } = out('lineTouches.js');
    const start = Date.now();
    definedFunctionName(`${'a b '.repeat(20000)}(`);
    assert.ok(Date.now() - start < 500);
});

// ---- the service -------------------------------------------------------------------

const fs = require('fs');
const os = require('os');
const { AgentFlowService } = out('agentFlowService.js');
const { guestDataset } = out('agentFlowGuestView.js');

/** A service over an empty analysis and a source the test drives. */
function served(t, options = {}) {
    const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-'));
    const service = new AgentFlowService({ root: ROOT, staticRoot, throttleMs: 5, ...options });
    t.after(() => { service.dispose(); fs.rmSync(staticRoot, { recursive: true, force: true }); });
    const source = {
        id: 'x', kind: 'fixture', agent: 'Test', live: true, push: null, reset: null,
        label: () => 'Test', updatedAt: () => 0, isLive() { return this.live; },
        follow(onEvents, onReset) { this.push = onEvents; this.reset = onReset; return () => {}; },
    };
    return { service, source };
}
async function until(check) {
    for (let i = 0; i < 200 && !check(); i += 1) { await new Promise((resolve) => setTimeout(resolve, 10)); }
    assert.ok(check());
}

test('the scene stops saying LIVE when the agent stops, though it writes nothing', async (t) => {
    const { service, source } = served(t, { liveCheckMs: 10 });
    service.openSource(source);
    source.push([step(1, 1, 'read', 'a.ts')]);
    await until(() => service.getEntity().status === 'ready' && service.getEntity().live);
    source.live = false;
    await until(() => !service.getEntity().live);
    assert.equal(service.getDataset().session.live, false);
});

test('a session of any length can be opened', (t) => {
    const { service, source } = served(t);
    service.openSource(source);
    source.push(Array.from({ length: 200000 }, (_, i) => ({ type: 'turn-end', at: i })));
    source.push([step(1, 1e6, 'read', 'a.ts')]);
    assert.equal(service.rebuildNow().steps.length, 1);
});

test('a transcript that starts again replaces what was read, and one that cannot be read says so', (t) => {
    const { service, source } = served(t);
    service.openSource(source);
    source.push([step(1, 1, 'read', 'a.ts'), step(2, 2, 'read', 'b.ts')]);
    source.reset();
    source.push([step(3, 3, 'read', 'c.ts')]);
    assert.deepEqual(service.rebuildNow().files.map((file) => file.path), ['c.ts']);
    source.follow = () => { throw new Error('gone'); };
    assert.equal(service.openSource(source).status, 'error');
});

test('the reason a session cannot be read stays, and the next one opens at once', async (t) => {
    const { service, source } = served(t, { throttleMs: 5000, functions: async () => [] });
    const { follow } = source;
    source.follow = () => { throw new Error('gone'); };
    service.openSource(source);
    await service.functionsSettled();
    service.rebuildNow();
    assert.equal(service.getEntity().status, 'error');
    // Its first events come while it is being opened: they do not make it wait.
    source.follow = function (onEvents) { onEvents([step(1, 1, 'read', 'a.ts')]); return follow.call(this, onEvents); };
    service.openSource(source);
    await until(() => service.getEntity().status === 'ready');
});

test('a guest does not read pieces of a command as file names', () => {
    const { dataset } = build([
        step(1, 1, 'write', 'secret/key.txt', { command: 'curl x > secret/key.txt' }), step(2, 2, 'read', 'notes/plan.md'), step(3, 3, 'read', 'src/a.ts', { command: 'cat src/a.ts' }),
    ], [metric('src/a.ts')]);
    const guest = guestDataset(dataset);
    assert.deepEqual(guest.files.map((file) => file.path), ['src/a.ts', 'file-1', 'notes/plan.md']);
    assert.ok(!JSON.stringify(guest).includes('secret'));
});
