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

/** Runs `body` with CODEXR_AGENT_DATA set to `value` (undefined: unset), and puts it back. */
async function withAgentData(value, body) {
    const previous = process.env.CODEXR_AGENT_DATA;
    if (value === undefined) { delete process.env.CODEXR_AGENT_DATA; } else { process.env.CODEXR_AGENT_DATA = value; }
    try {
        return await body();
    } finally {
        if (previous === undefined) { delete process.env.CODEXR_AGENT_DATA; } else { process.env.CODEXR_AGENT_DATA = previous; }
    }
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

test('the agents\' server is the launcher: answers with the scene and nothing about the code', () => withAgentData('none', async () => {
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
}));

test('a host\'s own launcher tool (the kit\'s clean_chats, #1139) is offered; any other handler is not', () => withAgentData('none', async () => {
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
}));

test('without actions (the VS Code server) and with no data allowed, the agents\' server offers nothing', () => withAgentData('none', async () => {
    const { createAgentMcpServer } = out('codexrMcpServer.js');
    const { request } = rpc(createAgentMcpServer({ root: '/work/shop', analysisDir: null, stateFile: null }));
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    assert.deepEqual((await request('tools/list', {})).result.tools, []);
}));

test('VS Code offers no Code-XR MCP server while the data tools are paused and every kind of data is off (#1215)', async () => {
    const context = fakeExtensionContext();
    const fake = createFakeVscode({ overrides: { workspace: { workspaceFolders: [{ index: 0, name: 'shop', uri: { fsPath: '/work/shop' } }], onDidChangeWorkspaceFolders: () => ({ dispose() {} }) } } });
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { registerCodexrMcpProvider } = requireOut('features/ai-agents/services/codexrMcpProvider.js');
            const registered = [];
            class McpStdioServerDefinition {
                constructor(label, command, args, env) { Object.assign(this, { label, command, args, env }); }
            }
            registerCodexrMcpProvider(context, { lm: { registerMcpServerDefinitionProvider: (id, provider) => { registered.push(provider); return { dispose() {} }; } }, McpStdioServerDefinition });
            const [provider] = registered;
            let changes = 0;
            provider.onDidChangeMcpServerDefinitions(() => { changes += 1; });
            assert.equal(provider.provideMcpServerDefinitions()[0].env.CODEXR_AGENT_DATA, 'sceneSelection,agentTurns,metrics', 'all three on by default');
            fake.setConfig('codeXR.agentData.metrics', false);
            fake.fireConfigChange('codeXR.agentData.metrics');
            assert.equal(changes, 1, 'a change offers the server again');
            assert.equal(provider.provideMcpServerDefinitions()[0].env.CODEXR_AGENT_DATA, 'sceneSelection,agentTurns');
            fake.setConfig('codeXR.agentData.sceneSelection', false);
            fake.setConfig('codeXR.agentData.agentTurns', false);
            assert.deepEqual(provider.provideMcpServerDefinitions(), [], 'nothing allowed: no server');
        });
    } finally {
        context.cleanup();
    }
});

test('#1215: the kinds of data, their tools and CODEXR_AGENT_DATA', () => {
    const tools = out('agentDataTools.js');
    assert.deepEqual([...tools.AGENT_DATA_KINDS], ['sceneSelection', 'agentTurns', 'metrics']);
    assert.deepEqual([...tools.agentDataKinds({})], ['sceneSelection', 'agentTurns', 'metrics'], 'all when nothing says');
    assert.deepEqual([...tools.agentDataKinds({ CODEXR_AGENT_DATA: 'none' })], []);
    assert.deepEqual([...tools.agentDataKinds({ CODEXR_AGENT_DATA: 'metrics, sceneSelection,bogus' })], ['sceneSelection', 'metrics']);
    assert.equal(tools.agentDataVariable(() => false), 'none');
    assert.equal(tools.agentDataVariable((kind) => kind !== 'agentTurns'), 'sceneSelection,metrics');
    assert.equal(tools.agentDataKindOf('get_hotspots'), 'metrics');
    assert.equal(tools.agentDataKindOf('get_file_risk'), undefined);
    assert.equal(tools.agentDataToolAllowed('get_file_risk', tools.AGENT_DATA_KINDS, {}), false, 'everything else stays paused');
    assert.equal(tools.agentDataToolAllowed('get_metrics', ['metrics'], {}), true);
    assert.equal(tools.agentDataToolAllowed('get_metrics', ['agentTurns'], {}), false);
    assert.equal(tools.agentDataToolAllowed('get_file_risk', [], { CODEXR_AGENT_DATA_TOOLS: '1' }), true, 'unpaused: every tool');
    assert.deepEqual([...tools.agentDataKindsOfPreferences({})], ['sceneSelection', 'agentTurns', 'metrics']);
    assert.deepEqual([...tools.agentDataKindsOfPreferences({ agentData: { sceneSelection: true, agentTurns: false, metrics: true } })], ['sceneSelection', 'metrics']);
});

function analysisFolder() {
    const fs = require('node:fs');
    const os = require('node:os');
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-1215-'));
    fs.mkdirSync(path.join(project, 'src'));
    fs.writeFileSync(path.join(project, 'src', 'cart.ts'), 'export const x = 1;\n');
    const dir = path.join(project, '.out');
    fs.mkdirSync(path.join(dir, 'agent-flow'), { recursive: true });
    const record = (relativePath, maxComplexity) => ({ filePath: path.join(project, relativePath), relativePath, fileName: path.basename(relativePath), language: 'TypeScript', totalLines: 10, codeLines: 8, functionCount: 1, maxComplexity, meanComplexity: maxComplexity });
    fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify([record('src/cart.ts', 9), record('src/util.ts', 2)]));
    return { project, dir, fs };
}

const DATASET = {
    files: [{ index: 0, path: 'src/cart.ts' }, { index: 1, path: 'src/old.ts' }, { index: 2, path: 'test/cart.test.ts' }],
    turns: [
        { index: 0, prompt: 'Add a discount', startedAt: 1, endedAt: 2, delta: { codeLines: 12, complexity: 3 }, summary: { closed: true, files: [{ file: 0, change: 'edited', added: 14, removed: 2, floors: { added: ['applyDiscount'], removed: [], changed: ['total'], counts: { added: 1, removed: 0, changed: 1 } } }, { file: 2, change: 'created', added: 30, removed: 0 }], testRuns: 1, testResult: 'pass', failures: 0 } },
        { index: 1, prompt: 'Remove   the old helper', startedAt: 3, endedAt: null, delta: null, summary: { closed: false, files: [{ file: 1, change: 'deleted' }], testRuns: 0, testResult: 'none', failures: 1 } },
    ],
};

test('#1215: with the default kinds the launcher also serves the three kinds of data, and nothing else', () => withAgentData(undefined, async () => {
    const { project, dir, fs } = analysisFolder();
    try {
        fs.writeFileSync(path.join(dir, 'agent-flow', 'agent-flow.json'), JSON.stringify(DATASET));
        fs.writeFileSync(path.join(dir, 'scene-selection.json'), JSON.stringify({ path: 'src/cart.ts', line: 3, function: 'total', view: 'city', at: Date.now() - 5000 }));
        const { createAgentMcpServer } = out('codexrMcpServer.js');
        const { request } = rpc(createAgentMcpServer({ root: project, analysisDir: dir, stateFile: null }, undefined, { actions: fakeActions([]) }));
        const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        assert.match(init.result.instructions, /get_scene_selection/);
        assert.match(init.result.instructions, /get_agent_turns/);
        assert.match(init.result.instructions, /get_hotspots/);
        const tools = (await request('tools/list', {})).result.tools.map((tool) => tool.name).sort();
        assert.deepEqual(tools, ['analyze_project', 'focus_file', 'get_agent_turns', 'get_hotspots', 'get_metrics', 'get_scene_selection', 'open_scene', 'stop_scene'], 'get_functions only where the host measures functions');
        assert.match(init.result.instructions, /^Code-XR launcher/);

        const selected = (await request('tools/call', { name: 'get_scene_selection', arguments: {} })).result.content[0].text;
        assert.equal(selected, 'Selected in the scene (city, 5s ago): src/cart.ts, function total at line 3.');

        const turns = (await request('tools/call', { name: 'get_agent_turns', arguments: {} })).result.content[0].text.split('\n');
        assert.match(turns[0], /^Starting point, not a review/);
        assert.match(turns[0], /Files not listed were not changed by you/);
        assert.deepEqual(turns.slice(1), [
            'This chat has 2 turns; these are the last:',
            'Turn 1: "Add a discount"',
            '  edited src/cart.ts +14 -2; functions added applyDiscount; changed total',
            '  created test/cart.test.ts +30 -0',
            '  complexity +3, code lines +12',
            '  tests: pass (1 runs)',
            'Turn 2 (still running): "Remove the old helper"',
            '  deleted src/old.ts',
            '  failed steps: 1',
        ]);
        const one = (await request('tools/call', { name: 'get_agent_turns', arguments: { turn: 2 } })).result.content[0].text;
        assert.match(one, /this is one:\nTurn 2 /);
        assert.doesNotMatch(one, /Turn 1/);

        const hot = (await request('tools/call', { name: 'get_hotspots', arguments: { limit: 1 } })).result.content[0].text;
        assert.match(hot, /src\/cart\.ts/);
        const risk = await request('tools/call', { name: 'get_file_risk', arguments: { path: 'src/cart.ts' } });
        assert.ok(risk.error || risk.result.isError, 'what #1215 did not lift stays paused');
    } finally {
        fs.rmSync(project, { recursive: true, force: true });
    }
}));

test('#1215: the same answers as JSON, the form measured against the text', () => {
    const { agentTurnsReport, sceneSelectionReport, AGENT_DATA_FORMAT } = out('agentDataReports.js');
    assert.equal(AGENT_DATA_FORMAT, 'text');
    assert.deepEqual(JSON.parse(sceneSelectionReport({ path: 'src', kind: 'folder', view: 'dependency-graph', at: 1000 }, 61_000, 'json')), { selected: { path: 'src', kind: 'folder', view: 'dependency-graph' }, ago: '60s' });
    assert.equal(sceneSelectionReport({ path: 'src', kind: 'folder', view: 'dependency-graph', at: 1000 }, 61_000), 'Selected in the scene (dependency-graph, 60s ago): folder src.');
    const json = JSON.parse(agentTurnsReport(DATASET, 5, undefined, 'json').split('\n')[1]);
    assert.deepEqual(json, {
        totalTurns: 2,
        turns: [
            { turn: 1, prompt: 'Add a discount', ended: true, files: [{ path: 'src/cart.ts', change: 'edited', added: 14, removed: 2, functions: { added: ['applyDiscount'], changed: ['total'] } }, { path: 'test/cart.test.ts', change: 'created', added: 30, removed: 0 }], complexityDelta: 3, codeLinesDelta: 12, tests: 'pass', testRuns: 1 },
            { turn: 2, prompt: 'Remove the old helper', ended: false, files: [{ path: 'src/old.ts', change: 'deleted' }], failedSteps: 1 },
        ],
    });
    // #1281: Agent Flow follows one chat; the others of the project ask too.
    const followed = { ...DATASET, session: { id: 'claude-code:a', agent: 'Claude Code', label: 'Fix the cart' } };
    assert.match(agentTurnsReport(followed, 5, undefined, 'text', 'claude-code:b'), /^These are NOT your turns: .*"Fix the cart" \(Claude Code\)[^]*\nThat chat has 2 turns/);
    for (const chat of ['claude-code:a', null]) {
        assert.equal(agentTurnsReport(followed, 5, undefined, 'text', chat), agentTurnsReport(DATASET, 5));
    }
    assert.match(agentTurnsReport(DATASET, 5, 7), /has 2 turns in Code-XR; there is no turn 7/);
});

test('#1215: only the kinds allowed are offered, and one turned off while the server runs refuses', () => withAgentData('agentTurns,metrics', async () => {
    const { project, dir, fs } = analysisFolder();
    try {
        const { createAgentMcpServer, DATA_TURNED_OFF } = out('codexrMcpServer.js');
        let metricsOn = true;
        const { request } = rpc(createAgentMcpServer({ root: project, analysisDir: dir, stateFile: null }, undefined, { servesFunctions: true, dataAllowed: (kind) => kind !== 'metrics' || metricsOn }));
        const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        assert.match(init.result.instructions, /^Read-only Code-XR data/, 'no launcher (VS Code): its tools are not named');
        assert.doesNotMatch(init.result.instructions, /analyze_project|focus_file|open_scene/);
        const tools = (await request('tools/list', {})).result.tools.map((tool) => tool.name).sort();
        assert.deepEqual(tools, ['get_agent_turns', 'get_functions', 'get_hotspots', 'get_metrics']);
        const none = (await request('tools/call', { name: 'get_agent_turns', arguments: {} })).result.content[0].text;
        assert.match(none, /no Agent Flow record of this chat yet/);
        assert.match(none, /Open Project in Agent Flow/);
        fs.writeFileSync(path.join(dir, 'data.json'), '[]');
        const empty = (await request('tools/call', { name: 'get_hotspots', arguments: {} })).result;
        assert.match(empty.content[0].text, /no file metrics: it was opened to watch an agent/);
        metricsOn = false;
        const refused = (await request('tools/call', { name: 'get_metrics', arguments: {} })).result;
        assert.equal(refused.isError, true);
        assert.equal(refused.content[0].text, DATA_TURNED_OFF);
    } finally {
        fs.rmSync(project, { recursive: true, force: true });
    }
}));

test('#1215: the scene\'s selection is kept only from this computer, inside the project, and not while it is off', async () => {
    const { project, dir, fs } = analysisFolder();
    const { handleSceneSelectionMessage, selectionToKeep, sceneSelectionAllowed } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'sceneSelection.js'));
    const { setScenePreferences } = require(path.join(projectRoot, 'out', 'core', 'charts', 'scenePreferences.js'));
    const file = path.join(dir, 'scene-selection.json');
    try {
        assert.equal(selectionToKeep(project, { path: '../etc/passwd' }, 1), null, 'outside the project');
        assert.equal(selectionToKeep(project, { path: 'src/missing.ts' }, 1), null, 'no such file');
        assert.deepEqual(selectionToKeep(project, { path: 'src', view: 'dependency-graph' }, 1), { path: 'src', kind: 'folder', view: 'dependency-graph', at: 1 });
        assert.deepEqual(selectionToKeep(project, { path: path.join(project, 'src', 'cart.ts'), line: 4, function: ' total ', view: 'bogus' }, 7), { path: 'src/cart.ts', view: 'city', at: 7, line: 4, function: 'total' });

        await handleSceneSelectionMessage({ local: false }, { path: 'src/cart.ts' }, project, dir);
        assert.equal(fs.existsSync(file), false, 'a guest\'s click is not kept');
        await handleSceneSelectionMessage({ local: true }, { path: 'src/cart.ts', view: 'agent-flow' }, project, dir, 42);
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { path: 'src/cart.ts', view: 'agent-flow', at: 42 });

        for (let round = 0; round < 40; round += 1) {
            await Promise.all([
                handleSceneSelectionMessage({ local: true }, { path: 'src/cart.ts', function: 'total'.repeat(9), line: 4 }, project, dir, round),
                handleSceneSelectionMessage({ local: true }, { path: 'src' }, project, dir, round),
            ]);
            assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { path: 'src', kind: 'folder', view: 'city', at: round }, 'two clicks at once: the last one, whole');
        }

        setScenePreferences({ agentData: { sceneSelection: false, agentTurns: true, metrics: true } });
        assert.equal(sceneSelectionAllowed(), false);
        await handleSceneSelectionMessage({ local: true }, { path: 'src/cart.ts' }, project, dir);
        assert.equal(fs.existsSync(file), false, 'turned off: the last selection is removed and none is kept');
    } finally {
        setScenePreferences({});
        fs.rmSync(project, { recursive: true, force: true });
    }
});
