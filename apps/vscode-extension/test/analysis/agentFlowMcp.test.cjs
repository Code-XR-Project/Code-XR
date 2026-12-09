'use strict';

/**
 * Agent Flow MCP planets (#601, docs/agent-flow/mcp-planets.md): which MCP
 * servers an agent had loaded and which of their tools each step called, from
 * every source (Claude Code transcripts, Codex rollouts, ACP chats), folded
 * into the dataset's `mcpServers` and `mcp` steps.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));

const { parseMcpToolName, parseCodexMcpToolName, mcpServersOfToolNames, mcpServerLabel, mcpServerKey } = out('mcpServers.js');
const { parseClaudeCodeTranscript, claudeToolKind } = out('claudeCodeTranscript.js');
const { parseCodexRollout } = out('codexRollout.js');
const { AcpSessionEventMapper } = out('acpSessionEvents.js');
const { buildAgentFlowDataset } = out('agentFlowBuilder.js');

const ROOT = '/work/demo';
const session = { id: 's', source: 'fixture', agent: 'Test', label: 'Test', startedAt: 0, updatedAt: 0, live: false };
const lines = (...entries) => entries.map((entry) => JSON.stringify(entry)).join('\n');
const ts = (s) => new Date(Date.UTC(2026, 11, 9, 10, 0, s)).toISOString();

test('MCP tool names split into server and tool', () => {
    assert.deepEqual(parseMcpToolName('mcp__github__create_issue'), { server: 'github', tool: 'create_issue' });
    assert.deepEqual(parseMcpToolName('mcp__plugin_pdf-viewer_pdf__display_pdf'), { server: 'plugin_pdf-viewer_pdf', tool: 'display_pdf' });
    assert.deepEqual(parseMcpToolName('mcp__claude-in-chrome__tabs__list'), { server: 'claude-in-chrome', tool: 'tabs__list' }, 'the first __ ends the server');
    assert.equal(parseMcpToolName('Read'), null);
    assert.equal(parseMcpToolName('mcp__github'), null);
    assert.equal(parseMcpToolName('mcp____x'), null);
    assert.deepEqual(parseCodexMcpToolName('figma__get_file'), { server: 'figma', tool: 'get_file' });
    assert.equal(parseCodexMcpToolName('shell'), null);
    assert.deepEqual(mcpServersOfToolNames(['Read', 'mcp__a__x', 'mcp__b__y', 'mcp__a__z', 7]), ['a', 'b']);
    assert.equal(mcpServerLabel('plugin_pdf-viewer_pdf'), 'pdf (pdf-viewer)');
    assert.equal(mcpServerLabel('plugin:slack:slack'), 'slack');
    assert.equal(mcpServerLabel('claude_ai_Google_Drive'), 'Google Drive');
    assert.equal(mcpServerKey('plugin:pdf-viewer:pdf'), mcpServerKey('plugin_pdf-viewer_pdf'));
    assert.equal(claudeToolKind('mcp__memory__memory_read'), 'mcp');
    assert.equal(claudeToolKind('WebFetch'), 'fetch');
});

test('a Claude Code transcript lists its loaded servers and MCP calls, main agent and sub-agent', () => {
    const text = lines(
        { type: 'attachment', timestamp: ts(0), attachment: { type: 'mcp_instructions_delta', addedNames: ['memory', 'Gmail'] } },
        { type: 'attachment', timestamp: ts(0), attachment: { type: 'deferred_tools_delta', addedNames: ['WebSearch', 'mcp__Gmail__send', 'mcp__github__get_issue'] } },
        { type: 'user', timestamp: ts(1), message: { role: 'user', content: 'triage the issues' } },
        { type: 'assistant', timestamp: ts(2), message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'mcp__github__get_issue', input: { number: 3 } }] } },
        { type: 'user', timestamp: ts(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }, toolUseResult: {} },
        { type: 'assistant', timestamp: ts(4), isSidechain: true, agentId: 'x1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'mcp__memory__memory_read', input: {} }] } },
        { type: 'attachment', timestamp: ts(5), attachment: { type: 'deferred_tools_delta', addedNames: ['mcp__github__list_prs', 'mcp__slack__post'] } },
    );
    const { events } = parseClaudeCodeTranscript(text);
    const lists = events.filter((event) => event.type === 'mcp-servers').map((event) => event.servers);
    assert.deepEqual(lists, [['memory', 'Gmail'], ['github'], ['slack']], 'each server announced once, in first-seen order');
    const call = events.find((event) => event.type === 'step' && event.id === 't1');
    assert.equal(call.kind, 'mcp');
    assert.deepEqual(call.mcp, { server: 'github', tool: 'get_issue' });
    assert.equal(call.title, 'github: get_issue');
    const sub = events.find((event) => event.type === 'step' && event.id === 't2');
    assert.equal(sub.kind, 'mcp');
    assert.equal(sub.subagent, true);

    const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'a.ts', loc: 10 }], revision: 1, now: 0 });
    assert.deepEqual(dataset.mcpServers.map((server) => [server.name, server.since, server.calls, server.tools]), [
        ['memory', 0, 1, ['memory_read']],
        ['Gmail', 0, 0, []],
        ['github', 0, 1, ['get_issue']],
        ['slack', 2, 0, []],
    ], 'servers listed before any step are loaded from the start; a later one from the next step');
    const steps = dataset.steps.filter((step) => step.kind === 'mcp');
    assert.deepEqual(steps.map((step) => [step.mcp, step.mcpTool, step.actor > 0]), [[2, 'get_issue', false], [0, 'memory_read', true]]);
    assert.equal(dataset.files[0].touches.reads, 0, 'an MCP call touches no building');
});

test('an MCP call to a server nobody listed loads it at that step', () => {
    const events = [
        { type: 'turn-start', at: 0, prompt: 'x' },
        { type: 'step', at: 1, id: 'a', kind: 'read', locations: [{ path: `${ROOT}/a.ts` }] },
        { type: 'step', at: 2, id: 'b', kind: 'mcp', mcp: { server: 'jira', tool: 'search' } },
        { type: 'step', at: 3, id: 'c', kind: 'mcp', mcp: { server: 'jira', tool: 'search' } },
        { type: 'mcp-servers', at: 4, servers: ['plugin:pdf-viewer:pdf'] },
        { type: 'step', at: 5, id: 'd', kind: 'mcp', mcp: { server: 'plugin_pdf-viewer_pdf', tool: 'list_pdfs' } },
    ];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'a.ts', loc: 10 }], revision: 1, now: 0 });
    assert.deepEqual(dataset.mcpServers.map((server) => [server.name, server.label, server.since, server.calls]), [
        ['jira', 'jira', 1, 2],
        ['plugin:pdf-viewer:pdf', 'pdf (pdf-viewer)', 3, 1],
    ], 'two spellings of one plugin server are one planet');
});

test('Codex rollouts: MCP function calls and mcp_tool_call_begin events', () => {
    const text = lines(
        { timestamp: ts(0), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'go' }] } },
        { timestamp: ts(1), type: 'response_item', payload: { type: 'function_call', name: 'figma__get_file', arguments: '{}', call_id: 'c1' } },
        { timestamp: ts(1), type: 'event_msg', payload: { type: 'mcp_tool_call_begin', call_id: 'c1', invocation: { server: 'figma', tool: 'get_file' } } },
        { timestamp: ts(2), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'done' } },
    );
    const { events } = parseCodexRollout(text);
    assert.deepEqual(events.filter((event) => event.type === 'mcp-servers').map((event) => event.servers), [['figma']]);
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'a.ts', loc: 10 }], revision: 1, now: 0 });
    assert.equal(dataset.steps.length, 1, 'the begin event updates the call, it adds no step');
    assert.equal(dataset.steps[0].kind, 'mcp');
    assert.equal(dataset.steps[0].status, 'done');
    assert.deepEqual(dataset.mcpServers.map((server) => [server.name, server.calls]), [['figma', 1]]);
});

test('ACP chats: Claude Code tool names and the host server list', () => {
    const mapper = new AcpSessionEventMapper();
    const events = [
        ...mapper.map({ type: 'mcp-servers', servers: ['github', ''] }, 0),
        ...mapper.map({ type: 'user', text: 'hi' }, 1),
        ...mapper.map({ type: 'tool', id: 'u1', toolKind: 'other', status: 'in_progress', toolName: 'mcp__github__get_issue', parentToolUseId: 'agent-1' }, 2),
        ...mapper.map({ type: 'tool', id: 'u1', status: 'completed' }, 3),
    ];
    assert.deepEqual(events[0], { type: 'mcp-servers', at: 0, servers: ['github'] });
    const steps = events.filter((event) => event.type === 'step');
    assert.equal(steps[0].kind, 'mcp');
    assert.deepEqual(steps[0].mcp, { server: 'github', tool: 'get_issue' });
    assert.equal(steps[0].actor, 'agent-1');
    assert.equal(steps[1].kind, 'mcp', 'an update without the name keeps the verb');
});
