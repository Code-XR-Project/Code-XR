'use strict';

/**
 * Agent Flow: the exported numbers of a session whose tests ran through a
 * pipe, or that was closed in the middle of a turn (#1438, #1439).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const out = (name) => require(path.join(__dirname, '..', '..', 'out', 'core', 'agent-flow', name));
const { parseClaudeCodeTranscript } = out('claudeCodeTranscript.js');
const { parseCodexRollout } = out('codexRollout.js');
const { AcpSessionEventMapper } = out('acpSessionEvents.js');
const { buildAgentFlowDataset } = out('agentFlowBuilder.js');
const { buildAgentFlowReport } = out('agentFlowReport.js');
const { exitCodeSaysTests, isTestCommand } = out('testCommands.js');

const T0 = Date.parse('2026-12-24T10:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const lines = (entries) => entries.map((entry) => JSON.stringify(entry)).join('\n');
const build = (events, { live = false, base = ['a.ts'], ...more } = {}) => buildAgentFlowDataset({
    root: '/w', session: { id: 'x', source: 'claude-code', agent: 'A', label: 'l', startedAt: T0, updatedAt: T0, live },
    events, baseMetrics: base.map((file) => ({ path: file, loc: 10 })), revision: 1, ...more,
}).dataset;
const user = (s, content, more = {}) => ({ type: 'user', timestamp: at(s), cwd: '/w', message: { role: 'user', content }, ...more });
const agent = (s, content, stop = null) => ({ type: 'assistant', timestamp: at(s), cwd: '/w', message: { id: `m${s}`, role: 'assistant', content, stop_reason: stop } });
const bash = (id, command) => [{ type: 'tool_use', id, name: 'Bash', input: { command } }];
const answer = (s, id, text, failed = false) => user(s, [{ type: 'tool_result', tool_use_id: id, content: text, is_error: failed }], { toolUseResult: failed ? `Error: ${text}` : { stdout: text, stderr: '', interrupted: false } });
const claude = (command, text, failed) => parseClaudeCodeTranscript(lines([user(0, 'go'), agent(2, bash('t1', command)), answer(9, 't1', text, failed), agent(10, [{ type: 'text', text: 'ok' }], 'end_turn')])).events;
const resultOf = (...run) => { const dataset = build(claude(...run)); return [buildAgentFlowReport(dataset).steps[0].testResult, dataset.turns[0].summary.testResult]; };

test('tests run through a pipe have the result they printed, or none that is known', () => {
    assert.deepEqual(resultOf('npm test 2>&1 | tail -5', 'ℹ pass 40\nℹ fail 2\n'), ['fail', 'fail']);
    assert.deepEqual(resultOf('npm test 2>&1 | tail -5', '\u001b[34mℹ pass 40\u001b[39m\n\u001b[34mℹ fail 0\u001b[39m\n'), ['pass', 'pass']);
    assert.deepEqual(resultOf('npm test | tail -1', 'duration 12'), ['unknown', 'unknown']);
    assert.deepEqual(resultOf('npm test; echo done', 'done'), ['unknown', 'unknown']);
    // The code is that of grep, which found nothing.
    assert.deepEqual(resultOf('npm test | grep "not ok"', 'Exit code 1', true), ['unknown', 'unknown']);
    // Here the code is that of the tests, whatever they print of others.
    assert.deepEqual(resultOf('npm test', 'ℹ fail 3'), ['pass', 'pass']);
    assert.deepEqual(resultOf('npm test', 'Exit code 1\nx', true), ['fail', 'fail']);
});

test('a line that fails does not say that its tests did', () => {
    assert.deepEqual(resultOf('npm test && npm run lint', 'Exit code 1\nℹ pass 1\nℹ fail 0\n2 problems', true), ['pass', 'pass']);
    assert.deepEqual(resultOf('npm run build && npm test', 'Exit code 2\nerror TS2322', true), ['unknown', 'unknown']);
    assert.deepEqual(resultOf('npm run build && npm test', 'Exit code 1\nℹ fail 2', true), ['fail', 'fail']);
    for (const command of ['cd a && npm test', 'npm test && echo ok', 'npm test && npm run test:e2e', 'source .venv/bin/activate && pytest', 'mkdir -p out && npm test', 'npm run build; npm test']) {
        assert.equal(exitCodeSaysTests(command, 1), true, command);
    }
});

test('the summary of each runner is read', () => {
    const says = (text) => resultOf('npm test | tail -20', text)[0];
    const failed = ['# pass 3\n# fail 1', 'ℹ pass 1\nℹ fail 0\nℹ cancelled 1', 'ok  \tx/b\t0.1s\nok  \tx/c\t0.1s\nFAIL', 'test result: ok. 3 passed;\nerror: 1 target failed:', '      Tests  4 passed (4)\n     Errors  1 error', 'Tests:       1 failed, 3 passed, 4 total', 'Test Suites: 1 failed, 2 total\nTests:       3 passed, 3 total', ' Test Files  1 failed (1)\n      Tests  1 failed | 3 passed (4)',
        '  3 passing (12ms)\n  1 failing', '=== 1 failed, 3 passed in 0.12s ===', '3 passed, 1 error in 0.12s', 'test result: FAILED. 3 passed; 1 failed;', 'ok  \tx/a\t0.1s\nFAIL\tx/b\t0.2s', 'FAILED (failures=1)', 'Failed!  - Failed: 1, Passed: 3'];
    const passed = ['# pass 3\n# fail 0', 'Tests:       4 passed, 4 total', '      Tests  4 passed (4)', '  3 passing (12ms)', '===== 3 passed, 1 skipped in 0.12s =====', 'test result: ok. 3 passed; 0 failed;', 'ok  \tx/a\t(cached)', 'Ran 3 tests in 0.1s\n\nOK', 'Passed!  - Failed: 0, Passed: 3'];
    for (const text of failed) { assert.equal(says(text), 'fail', text); }
    for (const text of passed) { assert.equal(says(text), 'pass', text); }
    for (const text of ['the test that failed in 3 files', '0 failed attempts', 'ok', 'says 2 errors in 1.5s']) { assert.equal(says(text), 'unknown', text); }
});

test('a failed compilation does not fail the tests, and a long output is read at once', () => {
    assert.equal(resultOf('npm run compile-tests | tail; npm test | tail', 'npm error Lifecycle script `compile-tests` failed with error:\nℹ fail 0')[0], 'pass');
    const started = Date.now();
    resultOf('npm test | cat', '\n'.repeat(200_000));
    assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
});

test('when the exit code of a line is that of its tests', () => {
    for (const command of ['npm test', 'cd a && npm test', 'cd a; npm test', 'npm test && echo ok', 'set -o pipefail; npm test | tail', 'set -euo pipefail && npm test | tail', 'bash -lc "npm test" > a.log', 'cat a | npm test']) {
        assert.equal(exitCodeSaysTests(command, 0), true, command);
    }
    for (const command of ['npm test | tail', 'npm test | tee a.log', 'npm test; echo $?', 'npm test || true', 'npm test | tail && echo ok', 'npm test > a.log; grep "not ok" a.log']) { assert.equal(exitCodeSaysTests(command, 0), false, command); }
    assert.equal(exitCodeSaysTests('npm test || exit 1', 1), true);
    assert.equal(exitCodeSaysTests('npm test > a.log 2>&1; grep "not ok" a.log', 1), false, 'the code is that of grep');
});

test('compiling or checking the tests is not running them', () => {
    for (const command of ['npm run compile-tests', 'npm run lint:tests', 'npm run build:e2e']) { assert.equal(isTestCommand(command), false, command); }
    for (const command of ['npm run test:unit', 'npm run unit-test', 'npm run check:tests', 'npm run compile-tests && npm test']) { assert.equal(isTestCommand(command), true, command); }
});

test('Codex and an IDE chat say the same of a piped test', () => {
    const item = (s, payload) => ({ timestamp: at(s), type: 'response_item', payload });
    const call = (s, name, id, args) => item(s, { type: 'function_call', name, call_id: id, arguments: JSON.stringify(args) });
    const output = (s, id, head, text) => item(s, { type: 'function_call_output', call_id: id, output: `Wall time: 9 seconds\n${head}\nOutput:\n${text}\n` });
    const start = [{ timestamp: at(0), type: 'session_meta', payload: { id: 'c', cwd: '/w' } }, item(1, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'go' }] }), call(2, 'exec_command', 'c1', { cmd: 'npm test | tail' })];
    const results = (more) => buildAgentFlowReport(build(parseCodexRollout(lines([...start, ...more])).events)).steps.map((step) => step.testResult);
    assert.deepEqual(results([output(5, 'c1', 'Process exited with code 0', '# fail 2')]), ['fail']);
    assert.deepEqual(results([output(5, 'c1', 'Process running with session ID 47', ''), call(6, 'write_stdin', 'c2', { session_id: 47, chars: '' }), output(9, 'c2', 'Process exited with code 0', '# fail 2')]), ['fail', null]);

    const chat = (...events) => { const mapper = new AcpSessionEventMapper(); return buildAgentFlowReport(build(events.flatMap((event, i) => mapper.map(event, T0 + i * 1000)))).steps[0].testResult; };
    const tool = (status, content) => ({ type: 'tool', id: 't', toolKind: 'execute', status, rawInput: JSON.stringify({ command: 'npm test | tail' }), content });
    assert.equal(chat({ type: 'user', text: 'go' }, tool('in_progress', []), tool('completed', [{ type: 'text', text: '```console\n# fail 2\n```' }])), 'fail');
    assert.equal(chat({ type: 'user', text: 'go' }, tool('in_progress', [{ type: 'terminal', terminalId: 'x' }]), { type: 'terminal-output', terminalId: 'x', output: '# fail 2', exitCode: 0 }, tool('completed', [])), 'fail');
});

test('a session closed in the middle of a turn worked until the last thing the agent did', () => {
    const cut = lines([user(0, 'go'), agent(10, bash('t1', 'ls')), answer(3600, 't1', 'a.ts')]);
    const { events } = parseClaudeCodeTranscript(cut);
    const over = buildAgentFlowReport(build(events));
    assert.deepEqual([over.turns[0].durationMs, over.session.activeMs, over.session.durationMs, over.steps[0].durationMs], [3_600_000, 3_600_000, 3_600_000, 3_590_000]);
    assert.equal(build(events).turns[0].summary.durationMs, 3_600_000);
    const live = buildAgentFlowReport(build(events, { live: true }));
    assert.deepEqual([live.turns[0].durationMs, live.session.activeMs], [null, 0], 'still open');
});

test('a line that is no message does not move the steps after it', () => {
    const { events } = parseClaudeCodeTranscript(lines([user(0, 'go'), { type: 'queue-operation', operation: 'enqueue', timestamp: at(60), content: 'x' }, agent(10, bash('t1', 'ls'))]));
    assert.equal(events.find((event) => event.type === 'step').at, T0 + 10_000);
});

test('a failed command of Claude Code has the exit code its text says', () => {
    const { steps } = buildAgentFlowReport(build(claude('npm run build', 'Exit code 2\nboom', true)));
    assert.deepEqual([steps[0].status, steps[0].exitCode], ['failed', 2]);
});

test('a server the agent stops did not fail', () => {
    const ends = (command, code) => {
        const notice = `<task-notification>\n<tool-use-id>t1</tool-use-id>\n<status>failed</status>\n<summary>Background command failed with exit code ${code}</summary>\n</task-notification>`;
        const left = user(3, [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: b1' }], { toolUseResult: { stdout: '', stderr: '', backgroundTaskId: 'b1' } });
        return build(parseClaudeCodeTranscript(lines([user(0, 'go'), agent(2, bash('t1', command)), left, user(60, notice)])).events).metrics.failures;
    };
    assert.deepEqual([ends('npm run dev', 143), ends('npm run dev', 1), ends('npm test', 143)], [0, 1, 1]);
});

test('a folder renamed before the analysis is one folder, not one inside the other', () => {
    const edit = [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: '/w/lib/x.ts', old_string: 'a', new_string: 'b' } }];
    const { events } = parseClaudeCodeTranscript(lines([user(0, 'go'), agent(1, edit), answer(2, 'e', 'ok'), agent(3, bash('t1', 'git mv lib core')), answer(4, 't1', '')]));
    const names = (base) => build(events, { base, baseMeasuredAt: T0 + 60_000 }).files.map((file) => file.path).sort();
    assert.deepEqual(names(['core/x.ts']), ['core/x.ts', 'lib/x.ts']);
    assert.deepEqual(names(['core/y.ts', 'core/lib/x.ts']), ['core/lib/x.ts', 'core/y.ts', 'lib/x.ts'], 'there was a core: it went into it');
});

test('a folder moved into another one and out again is where it was', () => {
    const shell = (s, id, command) => ({ type: 'step', at: T0 + s * 1000, id, kind: 'write', status: 'done', command });
    const dataset = build([{ type: 'turn-start', at: T0, prompt: 'x' }, shell(1, 'i', 'git mv src lib'), shell(2, 'o', 'git mv lib/src src')], { base: ['src/x.ts', 'lib/x.ts'], baseMeasuredAt: T0 + 60_000 });
    const moves = dataset.steps.map((step) => step.moves.map((pair) => pair.map((index) => dataset.files[index].path)));
    assert.deepEqual(moves, [[['src/x.ts', 'lib/src/x.ts']], [['lib/src/x.ts', 'src/x.ts']]]);
});

test('a file taken away by its name is gone, also when the analysis still has it', () => {
    const patch = { type: 'step', at: T0 + 2000, id: 'p', kind: 'write', tool: 'apply_patch', status: 'done', locations: [{ path: 'b.ts' }], deleted: ['b.ts'] };
    const shell = (s, id, command, more) => ({ type: 'step', at: T0 + s * 1000, id, kind: 'write', status: 'done', command, ...more });
    const dataset = build([{ type: 'turn-start', at: T0, prompt: 'x' }, shell(1, 'r', 'git rm a.ts', { deleted: ['a.ts'] }), patch, shell(3, 'm', 'git mv c.ts d.ts', { deleted: ['c.ts'], created: ['d.ts'] }), shell(4, 'g', 'rm -rf gen && npm run gen')], {
        base: ['a.ts', 'b.ts', 'c.ts', 'gen/e.ts'], baseMeasuredAt: T0 + 60_000,
    });
    const names = (list) => (list ?? []).map((index) => dataset.files[index].path);
    assert.deepEqual(dataset.steps.map((step) => names(step.deleted)), [['a.ts'], ['b.ts'], ['c.ts'], []]);
    assert.deepEqual(dataset.steps[2].moves.map(names), [['c.ts', 'd.ts']]);
});
