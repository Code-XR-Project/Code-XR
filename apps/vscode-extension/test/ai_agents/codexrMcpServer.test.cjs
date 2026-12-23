'use strict';

/**
 * The Code-XR MCP server (#632, docs/agents/code-xr-mcp.md): the protocol
 * over linked in-memory transports (initialize, tools/list, tools/call,
 * errors), the live state file and path mapping, the stdio entry as a real
 * child process, and the VS Code provider's feature detection.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (name) => require(path.join(projectRoot, 'out', 'core', 'agent-context', name));
const { createCodexrMcpServer, parseArgs, toAnalysisPath, CODEXR_MCP_NAME } = out('codexrMcpServer.js');
const { createLinkedTransports, validateArguments, LATEST_PROTOCOL_VERSION } = out('mcpProtocol.js');
const { writeLiveState } = out('analysisState.js');
// #1119: the briefing, file risk and file story tools are paused (not offered by default);
// the protocol tests below serve the full list so that code stays tested.
const { ALL_ANALYSIS_QUERIES, ANALYSIS_QUERIES } = out('analysisQueries.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'agent-context');

/** A minimal MCP client over the other end of a linked pair. */
function connectClient(options, queries = ALL_ANALYSIS_QUERIES) {
    const [clientSide, serverSide] = createLinkedTransports();
    const server = createCodexrMcpServer(options, queries);
    const pending = new Map();
    let nextId = 1;
    clientSide.onMessage((message) => {
        const waiter = pending.get(message.id);
        if (waiter) {
            pending.delete(message.id);
            waiter(message);
        }
    });
    const request = (method, params) => new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        void clientSide.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    });
    return server.connect(serverSide).then(() => ({ server, request, notify: (method) => clientSide.send({ jsonrpc: '2.0', method }) }));
}

async function initialized(options, queries) {
    const client = await connectClient(options, queries);
    const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    await client.notify('notifications/initialized');
    return { client, init };
}

const textOf = (response) => response.result.content.map((part) => part.text).join('\n');

test('initialize negotiates the version and announces tools only, with instructions', async () => {
    const { init } = await initialized({ root: '/work/shop', analysisDir: FIXTURE });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.equal(init.result.serverInfo.name, CODEXR_MCP_NAME);
    assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
    assert.match(init.result.instructions, /Before editing a file, call get_file_risk/);

    const client = await connectClient({ root: '/work/shop', analysisDir: FIXTURE });
    const unknownVersion = await client.request('initialize', { protocolVersion: '1999-01-01' });
    assert.equal(unknownVersion.result.protocolVersion, LATEST_PROTOCOL_VERSION);
});

test('tools/list offers every query as a read-only tool with its JSON Schema', async () => {
    const { client } = await initialized({ root: '/work/shop', analysisDir: FIXTURE }, ANALYSIS_QUERIES);
    const offered = (await client.request('tools/list')).result.tools.map((tool) => tool.name);
    // #1113/#1119: paused features' tools are not offered by default.
    for (const name of ['get_forecast', 'get_knowledge', 'get_city_climate', 'get_health_timeline', 'get_project_briefing', 'get_file_risk', 'get_file_story']) {
        assert.equal(offered.includes(name), false, name);
    }
    const { result } = await (await initialized({ root: '/work/shop', analysisDir: FIXTURE })).client.request('tools/list');
    const names = result.tools.map((tool) => tool.name);
    for (const name of ['get_project_briefing', 'get_file_risk', 'get_architecture_smells', 'get_evolution_anomalies', 'get_metrics', 'get_hotspots', 'get_dependencies', 'get_evolution', 'get_functions', 'get_analysis_status']) {
        assert.ok(names.includes(name), name);
    }
    assert.ok(offered.every((name) => names.includes(name)));
    const risk = result.tools.find((tool) => tool.name === 'get_file_risk');
    assert.match(risk.description, /^\[Code-XR\] /);
    assert.deepEqual(risk.inputSchema.required, ['path']);
    assert.equal(risk.inputSchema.properties.path.type, 'string');
    for (const tool of result.tools) {
        assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    }
});

test('#646 tools/call get_project_briefing answers with the preamble and the ranked list', async () => {
    const { client } = await initialized({ root: '/work/shop/src', analysisDir: FIXTURE });
    const response = await client.request('tools/call', { name: 'get_project_briefing', arguments: { limit: 4 } });
    assert.equal(response.result.isError, undefined);
    const text = textOf(response);
    assert.match(text, /^\[Code-XR analysis from [\d:\- ]+\]\nProject briefing of shop at abc1234: /);
    assert.match(text, /1\. \[HIGH, score [\d.]+\] core\/cart\.ts \(file; /);
    assert.match(text, /Ranked items \(4 of /);
});

test('tools/call get_file_risk answers with the preamble and the briefing', async () => {
    const { client } = await initialized({ root: '/work/shop/src', analysisDir: FIXTURE });
    const response = await client.request('tools/call', { name: 'get_file_risk', arguments: { path: 'core/cart.ts' } });
    assert.equal(response.result.isError, undefined);
    const text = textOf(response);
    assert.match(text, /^\[Code-XR analysis from [\d:\- ]+\]\nRisk briefing for core\/cart\.ts: HIGH/);
    assert.match(text, /Code Forecast storm/);
});

test('tool errors come back as isError results, protocol errors as JSON-RPC errors', async () => {
    const { client } = await initialized({ root: '/work/shop', analysisDir: FIXTURE });
    const { server } = client;
    const missing = await client.request('tools/call', { name: 'get_file_risk', arguments: {} });
    assert.equal(missing.result.isError, true);
    assert.equal(textOf(missing), 'Missing argument "path".');
    const badType = await client.request('tools/call', { name: 'get_hotspots', arguments: { limit: 'many' } });
    assert.match(textOf(badType), /"limit" must be an integer/);
    const badEnum = await client.request('tools/call', { name: 'get_project_briefing', arguments: { locale: 'fr' } });
    assert.match(textOf(badEnum), /"locale" must be one of en, es/);
    // #1113: a paused tool is unknown, like any other name the server does not offer.
    const { client: offeredOnly } = await initialized({ root: '/work/shop', analysisDir: FIXTURE }, ANALYSIS_QUERIES);
    assert.equal((await offeredOnly.request('tools/call', { name: 'get_forecast', arguments: {} })).error.code, -32602);

    assert.equal((await client.request('tools/call', { name: 'rm_rf' })).error.code, -32602);
    assert.equal((await client.request('resources/list')).error.code, -32601);
    assert.deepEqual((await client.request('ping')).result, {});
    assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled' }), null, 'notifications get no reply');
    assert.equal((await server.handle({ id: 1 })).error.code, -32600);
    assert.equal(validateArguments({ type: 'object', properties: {} }, { extra: 1 }), null, 'unknown arguments are ignored');
});

test('no analysis yet: every tool explains it; the state file switches the analysis on without a restart', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-mcp-state-'));
    try {
        const stateFile = path.join(dir, 'state.json');
        const { client } = await initialized({ root: '/work/shop', analysisDir: null, stateFile });
        const before = await client.request('tools/call', { name: 'get_analysis_status', arguments: {} });
        assert.equal(before.result.isError, true);
        assert.match(textOf(before), /No Code-XR analysis is open/);

        await writeLiveState(stateFile, { analysisDir: FIXTURE, targetRoot: '/work/shop/src', refreshState: 'pending', revision: 1, following: true });
        const after = await client.request('tools/call', { name: 'get_file_risk', arguments: { path: 'src/core/cart.ts' } });
        assert.equal(after.result.isError, undefined);
        assert.match(textOf(after), /^\[Code-XR analysis from [^\]]+; refresh pending\]\nRisk briefing for core\/cart\.ts/);

        await writeLiveState(stateFile, { analysisDir: null, refreshState: 'settled', revision: 2, following: true });
        assert.equal((await client.request('tools/call', { name: 'get_metrics', arguments: {} })).result.isError, true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a call about a file edited after the analysis carries a staleness warning', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-mcp-stale-'));
    try {
        const analysis = path.join(dir, 'analysis');
        fs.cpSync(FIXTURE, analysis, { recursive: true });
        const old = new Date(Date.now() - 3600_000);
        fs.utimesSync(path.join(analysis, 'data.json'), old, old);
        const project = path.join(dir, 'shop');
        fs.mkdirSync(path.join(project, 'core'), { recursive: true });
        fs.writeFileSync(path.join(project, 'core', 'cart.ts'), 'export {};\n');
        const stateFile = path.join(dir, 'state.json');
        await writeLiveState(stateFile, { analysisDir: analysis, targetRoot: project, refreshState: 'settled', revision: 1, following: true });
        const { client } = await initialized({ root: project, analysisDir: null, stateFile });
        const response = await client.request('tools/call', { name: 'get_file_risk', arguments: { path: path.join(project, 'core', 'cart.ts') } });
        assert.match(textOf(response), /\nWarning: core\/cart\.ts changed at .*, after this analysis/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('paths: project-relative, analysed-folder-relative and absolute all reach the same file', () => {
    assert.equal(toAnalysisPath('apps/ext/src/core/a.ts', '/repo', '/repo/apps/ext/src'), 'core/a.ts');
    assert.equal(toAnalysisPath('core/a.ts', '/repo', '/repo/apps/ext/src'), 'core/a.ts');
    assert.equal(toAnalysisPath('/repo/apps/ext/src/core/a.ts', '/repo', '/repo/apps/ext/src'), 'core/a.ts');
    assert.equal(toAnalysisPath('./core/a.ts', '/repo', null), 'core/a.ts');
    assert.equal(toAnalysisPath('apps/ext/src', '/repo', '/repo/apps/ext/src'), '');
});

test('parseArgs takes --root, --analysis and --state, all absolute', () => {
    assert.deepEqual(parseArgs(['--root', '/p', '--state', '/s/state.json']), { root: path.resolve('/p'), analysisDir: null, stateFile: path.resolve('/s/state.json') });
    assert.deepEqual(parseArgs(['--root', '/p', '--analysis', '/a']), { root: path.resolve('/p'), analysisDir: path.resolve('/a') });
    assert.throws(() => parseArgs(['--root', 'rel']), /--root must be an absolute path/);
    assert.throws(() => parseArgs(['--root', '/p', '--analysis', 'rel']), /--analysis/);
    assert.throws(() => parseArgs(['--root', '/p', '--state', 'rel']), /--state/);
});

test('the stdio entry speaks newline-delimited JSON-RPC as a real child process', async () => {
    const entry = path.join(projectRoot, 'out', 'app', 'mcp', 'codexrMcpMain.js');
    // #1120: the data tools are paused; this pins the paused server itself.
    const child = spawn(process.execPath, [entry, '--root', '/work/shop/src', '--analysis', FIXTURE], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CODEXR_AGENT_DATA_TOOLS: '1' } });
    const replies = [];
    let buffer = '';
    const waiters = [];
    child.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
            replies.push(JSON.parse(buffer.slice(0, newline)));
            buffer = buffer.slice(newline + 1);
            waiters.splice(0).forEach((wake) => wake());
        }
    });
    const nextReply = async (count) => {
        while (replies.length < count) {
            await new Promise((resolve) => waiters.push(resolve));
        }
        return replies[count - 1];
    };
    try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } })}\n`);
        assert.equal((await nextReply(1)).result.serverInfo.name, 'code-xr');
        child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\r\nnot json\n');
        assert.equal((await nextReply(2)).error.code, -32700);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_metrics', arguments: { path: 'core/model.ts' } } })}\n`);
        const metrics = await nextReply(3);
        assert.equal(metrics.id, 2);
        assert.match(metrics.result.content[0].text, /^\[Code-XR analysis from [^\]]+\]\n.*core\/model\.ts/);
    } finally {
        child.stdin.end();
        await new Promise((resolve) => child.once('exit', resolve));
    }
    assert.equal(child.exitCode, 0, 'closing stdin ends the server');
});

test('VS Code: without the MCP API nothing is registered; with it, one stdio definition per folder and a live state file', async () => {
    // #1120: the data tools are paused; this pins the paused provider itself.
    const previous = process.env.CODEXR_AGENT_DATA_TOOLS;
    process.env.CODEXR_AGENT_DATA_TOOLS = '1';
    const context = fakeExtensionContext();
    const folder = { index: 0, name: 'shop', uri: { fsPath: '/work/shop' } };
    const fake = createFakeVscode({ overrides: { workspace: { workspaceFolders: [folder], onDidChangeWorkspaceFolders: () => ({ dispose() {} }) } } });
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { registerCodexrMcpProvider, mcpApiOf, CODEXR_MCP_PROVIDER_ID } = requireOut('features/ai-agents/services/codexrMcpProvider.js');
            assert.equal(mcpApiOf({ lm: {} }), null);
            assert.equal(mcpApiOf(undefined), null);
            const before = context.subscriptions.length;
            registerCodexrMcpProvider(context, { lm: {} });
            assert.equal(context.subscriptions.length, before, 'an older VS Code gets nothing');

            const registered = [];
            class McpStdioServerDefinition {
                constructor(label, command, args, env, version) {
                    Object.assign(this, { label, command, args, env, version });
                }
            }
            const api = { lm: { registerMcpServerDefinitionProvider: (id, provider) => { registered.push({ id, provider }); return { dispose() {} }; } }, McpStdioServerDefinition };
            registerCodexrMcpProvider(context, api);
            assert.equal(registered.length, 1);
            assert.equal(registered[0].id, CODEXR_MCP_PROVIDER_ID);
            const [definition] = registered[0].provider.provideMcpServerDefinitions();
            assert.equal(definition.label, 'Code-XR');
            assert.equal(definition.command, process.execPath);
            assert.deepEqual(definition.env, { ELECTRON_RUN_AS_NODE: '1', CODEXR_AGENT_DATA: 'sceneSelection,agentTurns,metrics' });
            assert.equal(definition.args[0], path.join(context.extensionPath, 'dist', 'codexr-mcp.js'));
            assert.deepEqual(definition.args.slice(1, 4), ['--root', '/work/shop', '--state']);
            const stateFile = definition.args[4];
            for (let attempt = 0; attempt < 50 && !fs.existsSync(stateFile); attempt += 1) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            assert.equal(state.analysisDir, null, 'no analysis is open yet');
        });
    } finally {
        context.cleanup();
        if (previous === undefined) {
            delete process.env.CODEXR_AGENT_DATA_TOOLS;
        } else {
            process.env.CODEXR_AGENT_DATA_TOOLS = previous;
        }
    }
});

test('package.json declares the provider the extension registers', () => {
    const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    assert.deepEqual(packageJson.contributes.mcpServerDefinitionProviders, [{ id: 'codeXR.mcpServers', label: 'Code-XR' }]);
    const webpack = fs.readFileSync(path.join(projectRoot, 'webpack.config.js'), 'utf8').replace(/\r\n/g, '\n');
    assert.match(webpack, /'codexr-mcp': '\.\/src\/app\/mcp\/codexrMcpMain\.ts'/);
});
