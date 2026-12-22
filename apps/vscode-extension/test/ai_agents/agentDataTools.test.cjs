'use strict';

/**
 * #1120: while the agents' data tools are paused, hosts offer agents only the
 * launcher (analyze_project, open_scene), whose answers say where the scene
 * is and nothing about the code, and VS Code gets no Code-XR MCP server.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (name) => require(path.join(projectRoot, 'out', 'core', 'agent-context', name));

function rpc(server) {
    let id = 0;
    const request = (method, params) => {
        id += 1;
        return server.handle({ jsonrpc: '2.0', id, method, params });
    };
    return { request };
}

const scene = { url: 'http://127.0.0.1:3000', target: '/work/shop', analysisDir: '/x/a', depth: 'deep', files: 42, opened: true };
const fakeActions = (log) => ({
    analyze: async (request) => { log.push(['analyze', request]); return scene; },
    refresh: async () => scene,
    openScene: async () => scene,
    focusFile: async (file) => ({ url: scene.url, path: file, function: null, opened: false, viewers: 1 }),
});

test('the switch pauses the data tools, and the environment can turn them on for one process', () => {
    const { AGENT_DATA_TOOLS_PAUSED, agentDataToolsPaused, LAUNCH_ACTION_TOOLS } = out('agentDataTools.js');
    assert.equal(AGENT_DATA_TOOLS_PAUSED, true);
    assert.equal(agentDataToolsPaused({}), true);
    assert.equal(agentDataToolsPaused({ CODEXR_AGENT_DATA_TOOLS: '1' }), false);
    assert.deepEqual([...LAUNCH_ACTION_TOOLS], ['analyze_project', 'open_scene', 'focus_file', 'stop_scene', 'clean_chats', 'run_command', 'plugin_event', 'voice_listen', 'voice_reply', 'voice_leave']);
});

test('the agents\' server is the launcher: answers with the scene and nothing about the code', async () => {
    const { createAgentMcpServer } = out('codexrMcpServer.js');
    const log = [];
    const server = createAgentMcpServer({ root: '/work/shop', analysisDir: null, stateFile: null }, undefined, { actions: fakeActions(log) });
    const { request } = rpc(server);
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    assert.match(init.result.instructions, /^Code-XR launcher/);
    const tools = (await request('tools/list', {})).result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(tools, ['analyze_project', 'focus_file', 'open_scene', 'stop_scene']);
    const answer = (await request('tools/call', { name: 'analyze_project', arguments: {} })).result;
    assert.equal(answer.content[0].text, 'Analysed: /work/shop\nScene: http://127.0.0.1:3000 (opened in the browser)');
    assert.deepEqual(answer.structuredContent, { url: scene.url, target: scene.target, opened: true });
    assert.deepEqual(log[0][1], { path: null, depth: 'deep', setupPython: false, open: true });
    // #1141: pointing sends a file to the scene; its answer carries nothing about the code.
    const point = (await request('tools/call', { name: 'focus_file', arguments: { path: 'a.ts' } })).result;
    assert.equal(point.content[0].text, 'Pointing at a.ts in the scene.');
    assert.deepEqual(Object.keys(point.structuredContent).sort(), ['function', 'opened', 'path', 'url', 'viewers']);
    const risk = await request('tools/call', { name: 'get_file_risk', arguments: { path: 'a.ts' } });
    assert.ok(risk.error || risk.result.isError, 'no data tool is offered');
});

test('a host\'s own launcher tool (the kit\'s clean_chats, #1139) is offered; any other handler is not', async () => {
    const { createAgentMcpServer } = out('codexrMcpServer.js');
    const handler = (name) => ({ tool: { name, description: name, inputSchema: { type: 'object', properties: {} } }, call: async () => ({ content: [{ type: 'text', text: name }] }) });
    const server = createAgentMcpServer({ root: '/work/shop', analysisDir: null, stateFile: null }, undefined, {
        actions: fakeActions([]), handlers: [handler('clean_chats'), handler('show_city')],
    });
    const { request } = rpc(server);
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    assert.match(init.result.instructions, /clean_chats deletes the Claude Code chats of this project only after the person confirms/);
    const tools = (await request('tools/list', {})).result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(tools, ['analyze_project', 'clean_chats', 'focus_file', 'open_scene', 'stop_scene']);
});

test('without actions (the VS Code server) the agents\' server offers nothing', async () => {
    const { createAgentMcpServer } = out('codexrMcpServer.js');
    const { request } = rpc(createAgentMcpServer({ root: '/work/shop', analysisDir: null, stateFile: null }));
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    assert.deepEqual((await request('tools/list', {})).result.tools, []);
});

test('VS Code registers no Code-XR MCP server while the data tools are paused', async () => {
    const context = fakeExtensionContext();
    const fake = createFakeVscode({ overrides: { workspace: { workspaceFolders: [{ index: 0, name: 'shop', uri: { fsPath: '/work/shop' } }], onDidChangeWorkspaceFolders: () => ({ dispose() {} }) } } });
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { registerCodexrMcpProvider } = requireOut('features/ai-agents/services/codexrMcpProvider.js');
            const registered = [];
            class McpStdioServerDefinition {}
            registerCodexrMcpProvider(context, { lm: { registerMcpServerDefinitionProvider: (id) => { registered.push(id); return { dispose() {} }; } }, McpStdioServerDefinition });
            assert.deepEqual(registered, []);
        });
    } finally {
        context.cleanup();
    }
});
