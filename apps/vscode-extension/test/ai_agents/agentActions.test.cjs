'use strict';

/**
 * The Code-XR MCP action tools (#1103, epic #1100) and the protocol additions
 * of the Agent Kit (#1106): tools that act on a host's AgentActions, results
 * with structuredContent, tool `_meta`, booleans in schemas, and read-only
 * resources (resources/list, resources/read).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (name) => require(path.join(projectRoot, 'out', 'core', 'agent-context', name));
const { createCodexrMcpServer } = out('codexrMcpServer.js');
const { createLinkedTransports, validateArguments } = out('mcpProtocol.js');
const { AGENT_ACTION_TOOLS, AgentActionError } = out('agentActions.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'agent-context');

function connect(extras) {
    const [clientSide, serverSide] = createLinkedTransports();
    const server = createCodexrMcpServer({ root: FIXTURE, analysisDir: null }, undefined, extras);
    const pending = new Map();
    let nextId = 1;
    clientSide.onMessage((message) => {
        const waiter = pending.get(message.id);
        if (waiter) {
            pending.delete(message.id);
            waiter(message);
        }
    });
    void server.connect(serverSide);
    const request = (method, params) => new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        void clientSide.send({ jsonrpc: '2.0', id, method, params });
    });
    return { server, request };
}

function fakeActions(log) {
    const scene = (overrides = {}) => ({ url: 'http://127.0.0.1:3000', target: '/project', analysisDir: '/store/a', depth: 'deep', files: 12, opened: true, ...overrides });
    return {
        analyze: async (request) => { log.push(['analyze', request]); return scene({ depth: request.depth, opened: request.open }); },
        refresh: async () => { log.push(['refresh']); return scene(); },
        openScene: async (options) => { log.push(['open', options]); return scene({ opened: options.open }); },
        focusFile: async (file, options) => { log.push(['focus', file, options]); return { url: 'http://127.0.0.1:3000', path: file, function: options.function, opened: options.open, viewers: 1 }; },
        stopScene: async () => { log.push(['stop']); return { stopped: true, url: 'http://127.0.0.1:3000', servedBy: 'this' }; },
    };
}

test('without actions the server is the read-only one: no action tool is listed', async () => {
    const { request } = connect();
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    assert.match(init.result.instructions, /^Read-only Code-XR context/);
    assert.equal(init.result.capabilities.resources, undefined);
    assert.equal((await request('resources/list')).error.code, -32601, 'no resources: the method does not exist');
    const list = await request('tools/list');
    const names = list.result.tools.map((tool) => tool.name);
    for (const tool of AGENT_ACTION_TOOLS) {
        assert.ok(!names.includes(tool.name), `${tool.name} must not be offered without actions`);
    }
    assert.ok(list.result.tools.every((tool) => tool.annotations.readOnlyHint === true));
});

test('with actions the four action tools are listed, marked as not read-only, and the instructions mention them', async () => {
    const { request } = connect({ actions: fakeActions([]) });
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    assert.match(init.result.instructions, /^Code-XR context/);
    assert.match(init.result.instructions, /analyze_project/);
    const tools = (await request('tools/list')).result.tools;
    for (const name of ['analyze_project', 'refresh_analysis', 'open_scene', 'focus_file']) {
        const tool = tools.find((candidate) => candidate.name === name);
        assert.ok(tool, `${name} listed`);
        assert.equal(tool.annotations.readOnlyHint, false);
        assert.equal(tool.annotations.destructiveHint, false);
    }
    assert.ok(tools.filter((tool) => !AGENT_ACTION_TOOLS.some((action) => action.name === tool.name)).every((tool) => tool.annotations.readOnlyHint));
});

test('analyze_project maps its arguments, defaults to a deep analysis opened in the browser, and returns the scene', async () => {
    const log = [];
    const { request } = connect({ actions: fakeActions(log) });
    const first = await request('tools/call', { name: 'analyze_project', arguments: {} });
    assert.deepEqual(log[0], ['analyze', { path: null, depth: 'deep', setupPython: false, open: true }]);
    assert.match(first.result.content[0].text, /Scene: http:\/\/127\.0\.0\.1:3000 \(opened in the browser\)/);
    assert.equal(first.result.structuredContent.url, 'http://127.0.0.1:3000');
    assert.equal(first.result.structuredContent.files, 12);
    await request('tools/call', { name: 'analyze_project', arguments: { path: ' src ', depth: 'quick', setup_python: true, open: false } });
    assert.deepEqual(log[1], ['analyze', { path: 'src', depth: 'quick', setupPython: true, open: false }]);
});

test('arguments are validated: booleans, enums and the required path of focus_file', async () => {
    const log = [];
    const { request } = connect({ actions: fakeActions(log) });
    const wrongBoolean = await request('tools/call', { name: 'open_scene', arguments: { open: 'yes' } });
    assert.equal(wrongBoolean.result.isError, true);
    assert.match(wrongBoolean.result.content[0].text, /"open" must be true or false/);
    const wrongDepth = await request('tools/call', { name: 'analyze_project', arguments: { depth: 'medium' } });
    assert.equal(wrongDepth.result.isError, true);
    const noPath = await request('tools/call', { name: 'focus_file', arguments: {} });
    assert.equal(noPath.result.isError, true);
    assert.equal(log.length, 0, 'nothing ran on invalid arguments');
    await request('tools/call', { name: 'focus_file', arguments: { path: 'src/a.ts', open: false } });
    assert.deepEqual(log[0], ['focus', 'src/a.ts', { open: false, function: null }]);
    assert.equal(validateArguments({ type: 'object', properties: { b: { type: 'boolean' } } }, { b: false }), null);
});

test('a missing Python environment asks the agent to get the person\'s consent first', async () => {
    const actions = {
        ...fakeActions([]),
        analyze: async () => { throw new AgentActionError('The Code-XR Python environment does not exist yet.', { needsPythonSetup: true }); },
        refresh: async () => { throw new Error('No analysis yet.'); },
    };
    const { request } = connect({ actions });
    const answer = await request('tools/call', { name: 'analyze_project', arguments: {} });
    assert.equal(answer.result.isError, undefined, 'a question for the person, not a failed step (#1110)');
    assert.match(answer.result.content[0].text, /does not exist yet\.\nAsk the person whether to create it/);
    const plain = await request('tools/call', { name: 'refresh_analysis', arguments: {} });
    assert.equal(plain.result.content[0].text, 'No analysis yet.');
    assert.equal(plain.result.isError, true);
});

test('resources: listed with their metadata, read by uri, unknown uris refused; the client capabilities are kept', async () => {
    const reads = [];
    const resource = {
        uri: 'ui://codexr/city',
        name: 'city',
        title: 'Code-XR city',
        mimeType: 'text/html;profile=mcp-app',
        _meta: { ui: { prefersBorder: true } },
        read: async () => { reads.push(1); return '<!doctype html><p>city</p>'; },
    };
    const extraTool = {
        tool: { name: 'show_city', description: 'x', inputSchema: { type: 'object', properties: {} }, _meta: { ui: { resourceUri: 'ui://codexr/city' } } },
        call: async () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: { files: [] } }),
    };
    const { server, request } = connect({ resources: [resource], handlers: [extraTool] });
    const capabilities = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
    const init = await request('initialize', { protocolVersion: '2025-11-25', capabilities });
    assert.deepEqual(init.result.capabilities.resources, { listChanged: false });
    assert.deepEqual(server.clientCapabilities(), capabilities);
    const list = await request('resources/list');
    assert.deepEqual(list.result.resources, [{ uri: 'ui://codexr/city', name: 'city', mimeType: 'text/html;profile=mcp-app', title: 'Code-XR city', _meta: { ui: { prefersBorder: true } } }]);
    const read = await request('resources/read', { uri: 'ui://codexr/city' });
    assert.equal(read.result.contents[0].text, '<!doctype html><p>city</p>');
    assert.equal(read.result.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.deepEqual(read.result.contents[0]._meta, { ui: { prefersBorder: true } });
    const unknown = await request('resources/read', { uri: 'ui://codexr/other' });
    assert.match(unknown.error.message, /Unknown resource/);
    assert.deepEqual((await request('resources/templates/list')).result, { resourceTemplates: [] });
    const tools = (await request('tools/list')).result.tools;
    assert.deepEqual(tools.find((tool) => tool.name === 'show_city')._meta, { ui: { resourceUri: 'ui://codexr/city' } });
    const call = await request('tools/call', { name: 'show_city', arguments: {} });
    assert.deepEqual(call.result.structuredContent, { files: [] });
    assert.equal(reads.length, 1);
});

test('view agent-flow and follow reach the host; the answer carries the Agent Flow line (#1124)', async () => {
    const log = [];
    const actions = fakeActions(log);
    const following = { sourceId: 'claude-code:abc', agent: 'Claude Code', label: 'Fix it', live: true, summary: 'Agent Flow: following the Claude Code session "Fix it" live.' };
    actions.analyze = async (request) => { log.push(['analyze', request]); return { url: 'http://127.0.0.1:3000', target: '/project', analysisDir: '/a', depth: 'deep', files: 3, opened: true, agentFlow: following }; };
    const { request } = connect({ actions });
    const analyzed = await request('tools/call', { name: 'analyze_project', arguments: { view: 'agent-flow', follow: ' abc ' } });
    assert.deepEqual(log[0], ['analyze', { path: null, depth: 'deep', setupPython: false, open: true, view: 'agent-flow', follow: 'abc' }]);
    assert.match(analyzed.result.content[0].text, /\nAgent Flow: following the Claude Code session "Fix it" live\./);
    assert.deepEqual(analyzed.result.structuredContent.agentFlow, following);
    await request('tools/call', { name: 'open_scene', arguments: { view: 'agent-flow' } });
    assert.deepEqual(log[1], ['open', { open: true, view: 'agent-flow', follow: null }]);
    const wrongView = await request('tools/call', { name: 'open_scene', arguments: { view: 'forecast' } });
    assert.equal(wrongView.result.isError, true, 'only agent-flow is a view');
    await request('tools/call', { name: 'open_scene', arguments: {} });
    assert.deepEqual(log[2], ['open', { open: true }], 'no view asked: the request is unchanged');
});

test('stop_scene stops the scene and says so; with none running it says that (#1126)', async () => {
    const log = [];
    const actions = fakeActions(log);
    const { request } = connect({ actions });
    const tools = (await request('tools/list')).result.tools;
    assert.equal(tools.find((tool) => tool.name === 'stop_scene').annotations.readOnlyHint, false);
    const stopped = await request('tools/call', { name: 'stop_scene', arguments: {} });
    assert.match(stopped.result.content[0].text, /^Stopped the Code-XR scene http:\/\/127\.0\.0\.1:3000: its local servers are closed\.$/);
    assert.equal(stopped.result.structuredContent.stopped, true);
    actions.stopScene = async () => ({ stopped: true, url: 'http://127.0.0.1:4000', servedBy: 4242 });
    assert.match((await request('tools/call', { name: 'stop_scene', arguments: {} })).result.content[0].text, /served by codexr process 4242/);
    actions.stopScene = async () => ({ stopped: false, url: null, servedBy: null });
    assert.equal((await request('tools/call', { name: 'stop_scene', arguments: {} })).result.content[0].text, 'No Code-XR scene was running for this project.');
});

test('the server remembers who the client said it is', async () => {
    const { server, request } = connect({ actions: fakeActions([]) });
    assert.equal(server.clientInfo(), null);
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.0' } });
    assert.deepEqual(server.clientInfo(), { name: 'claude-code', version: '2.1.0' });
});

test('#1141 focus_file points without opening the browser, and says when nobody sees the scene', async () => {
    const log = [];
    const { request } = connect({ actions: fakeActions(log) });
    const answer = await request('tools/call', { name: 'focus_file', arguments: { path: 'src/a.ts', function: ' parse ' } });
    assert.deepEqual(log[0], ['focus', 'src/a.ts', { open: false, function: 'parse' }]);
    assert.equal(answer.result.content[0].text, 'Pointing at parse in src/a.ts in the scene.');
    const { describePoint } = out('agentActions.js');
    const point = { url: 'http://127.0.0.1:3000', path: 'src/a.ts', function: null, opened: false, viewers: 0 };
    assert.match(describePoint(point), /no page shows it, so nobody saw src\/a\.ts marked\. The person can open http/);
    assert.equal(describePoint({ ...point, opened: true }), 'Pointing at src/a.ts in the scene.');
});
