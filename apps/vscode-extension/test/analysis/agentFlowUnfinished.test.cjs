'use strict';

/**
 * Agent Flow: commands that go on after their call was answered, and turns
 * nobody closed (#1434). The shapes of Claude Code are those of real
 * transcripts; those of Codex, of its source.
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

const T0 = Date.parse('2026-12-24T10:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const lines = (entries) => entries.map((entry) => JSON.stringify(entry)).join('\n');
const report = (events) => buildAgentFlowReport(buildAgentFlowDataset({
    root: '/w', session: { id: 'x', source: 'claude-code', agent: 'A', label: 'l', startedAt: T0, updatedAt: T0, live: false },
    events, baseMetrics: [{ path: 'a.ts', loc: 10 }], revision: 1,
}).dataset);
const tests = (events) => report(events).steps.filter((step) => step.isTest).map(({ status, testResult, exitCode }) => [status, testResult, exitCode]);

const user = (s, content, more = {}) => ({ type: 'user', timestamp: at(s), cwd: '/w', message: { role: 'user', content }, ...more });
const agent = (s, content, stop = null, more = {}) => ({ type: 'assistant', timestamp: at(s), cwd: '/w', message: { id: `m${s}`, role: 'assistant', content, stop_reason: stop }, ...more });
const runs = (id, command) => [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }];
const left = (s, id) => user(s, [{ type: 'tool_result', tool_use_id: id, content: 'Command running in background with ID: b1' }], { toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' } });
const notice = (id, status, how) => `<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n<summary>Background command "echo exit code 7" ${how}</summary>\n</task-notification>`;

test('a test left in the background has the result it ends with, and none before (#1434)', () => {
    const before = [user(0, 'run tests'), agent(2, runs('t1', 'npm test')), left(3, 't1'), agent(4, [{ type: 'text', text: 'waiting' }], 'end_turn')];
    const of = (...more) => tests(parseClaudeCodeTranscript(lines([...before, ...more])).events);
    const failed = notice('t1', 'failed', 'failed with exit code 1');
    assert.deepEqual(of(), [['running', null, null]]);
    assert.deepEqual(of({ type: 'queue-operation', operation: 'enqueue', timestamp: at(60), content: failed }), [['failed', 'fail', 1]]);
    assert.deepEqual(of({ type: 'attachment', timestamp: at(60), attachment: { type: 'queued_command', prompt: failed } }), [['failed', 'fail', 1]]);
    assert.deepEqual(of(user(60, failed)), [['failed', 'fail', 1]]);
    assert.deepEqual(of(user(60, notice('t1', 'completed', 'completed (exit code 0)'))), [['done', 'pass', 0]]);
    assert.deepEqual(of(user(60, notice('t1', 'killed', 'was stopped'))), [['done', 'unknown', null]], 'stopped: no result');
});

test('a server started in the background is done when it starts (#1434)', () => {
    const { events } = parseClaudeCodeTranscript(lines([user(0, 'go'), agent(2, runs('t1', 'npm run dev')), left(3, 't1')]));
    assert.equal(report(events).steps[0].status, 'done');
});

test('Codex: how a command left in a terminal ended belongs to the call that ran it (#1434)', () => {
    const item = (s, payload) => ({ timestamp: at(s), type: 'response_item', payload });
    const answer = (s, id, text) => item(s, { type: 'function_call_output', call_id: id, output: `Chunk ID: a1\nWall time: 9 seconds\n${text}\nOutput:\nx\n` });
    const asks = (s, id) => item(s, { type: 'function_call', name: 'write_stdin', call_id: id, arguments: JSON.stringify({ session_id: 47, chars: '' }) });
    const start = [
        { timestamp: at(0), type: 'session_meta', payload: { id: 'c', cwd: '/w' } }, item(1, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'run tests' }] }),
        item(2, { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: JSON.stringify({ cmd: 'npm test' }) }), answer(12, 'c1', 'Process running with session ID 47'),
        asks(13, 'c2'), answer(20, 'c2', 'Process running with session ID 47'),
    ];
    assert.deepEqual(tests(parseCodexRollout(lines(start)).events), [['running', null, null]]);
    const { steps, session } = report(parseCodexRollout(lines([...start, asks(21, 'c3'), answer(40, 'c3', 'Process exited with code 1')])).events);
    assert.deepEqual(steps.map((step) => step.status), ['failed', 'done', 'done']);
    assert.deepEqual([steps[0].testResult, session.failures], ['fail', 1]);
    const typed = parseCodexRollout(lines([item(1, { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<user_shell_command>\n<command>\nls\n</command>' }] })]));
    assert.deepEqual(typed.events, [], 'a command of the person is no turn');
});

test('ACP: a test left in the background has no result (#1434)', () => {
    const mapper = new AcpSessionEventMapper();
    const events = [
        { type: 'user', text: 'run tests' },
        { type: 'tool', id: 'b', toolKind: 'execute', title: '`npm test`', status: 'pending', rawInput: JSON.stringify({ command: 'npm test' }) },
        { type: 'tool', id: 'b', status: 'completed', content: [{ type: 'text', text: 'Command running in background with ID: b1.' }] },
    ].flatMap((event, i) => mapper.map(event, T0 + i));
    assert.deepEqual(tests(events), [['running', null, null]]);
});

test('a turn nobody closed ends at the last thing the agent did (#1434)', () => {
    const limit = agent(4, [{ type: 'text', text: "You've hit your limit" }], 'stop_sequence', { isApiErrorMessage: true });
    const read = [user(0, 'do it'), agent(2, [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: '/w/a.ts' } }]), user(3, [{ type: 'tool_result', tool_use_id: 'r', content: 'x' }])];
    const turns = (entries) => report(parseClaudeCodeTranscript(lines(entries)).events).turns.map((turn) => [turn.durationMs, turn.stopReason]);
    assert.deepEqual(turns([...read, limit]), [[4000, 'error']], 'closed at once, with no other prompt');
    assert.deepEqual(turns([...read, user(18000, 'continue')])[0], [3000, null]);
    const item = (s, payload) => ({ timestamp: at(s), type: 'response_item', payload });
    const typed = (s, text) => item(s, { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
    const rollout = [typed(1, 'hi'), item(2, { type: 'function_call', name: 'shell', call_id: '1', arguments: '{"command":["ls"]}' }), item(3, { type: 'function_call_output', call_id: '1', output: '{"output":"x","metadata":{"exit_code":0}}' }), typed(86400, 'go on')];
    assert.equal(report(parseCodexRollout(lines(rollout)).events).turns[0].durationMs, 2000);
});
