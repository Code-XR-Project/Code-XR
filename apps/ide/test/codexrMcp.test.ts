import { agentDataToolAllowed } from '@codexr/core/agent-context/agentDataTools';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ANALYSIS_QUERIES, NO_ANALYSIS, NO_FUNCTION_METRICS, functionMetricOf, functionsReport, readEvolution, readMetrics } from '../src/main/agents/tools/analysisQueries.ts';
import { analysisPreamble, formatAnalysisTime, functionsFileOf, parseFunctionsSnapshot, parseLiveState, readLiveState, staleFileWarning, type FunctionsSnapshot } from '../src/main/agents/tools/analysisState.ts';
import { McpStateFiles } from '../src/main/agentSessions/mcpStateFiles.ts';
import { ANALYSIS_TOOLS } from '../src/main/agents/tools/analysisTools.ts';
import { createCodexrMcpServer, parseArgs, type CodexrMcpOptions } from '../src/codexrMcp/server.ts';
import { codexrMcpServerSpec } from '../src/main/agentSessions/codexrMcpSpec.ts';

/** AF10: Code-XR's analysis queries as an MCP server for external agents. */

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-mcp-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const records = [
    { relativePath: 'src/a.ts', language: 'TypeScript', codeLines: 100, maxComplexity: 12, functionCount: 5, cyclomaticComplexityNumber: 3 },
    { relativePath: 'src\\b.ts', language: 'TypeScript', codeLines: 40, maxComplexity: 3, functionCount: 2, cyclomaticComplexityNumber: 1 },
];
const graph = {
    nodes: [
        { id: 'n1', relativePath: 'src/a.ts', metrics: { fanIn: 0, fanOut: 1, degree: 1, cycleSize: 0 } },
        { id: 'n2', relativePath: 'src/b.ts', metrics: { fanIn: 1, fanOut: 0, degree: 1, cycleSize: 0 } },
    ],
    edges: [{ source: 'n1', target: 'n2', kind: 'import' }],
};

/** A fixture analysis folder, as an XR analysis leaves it. */
function analysisFolder(withGraph: boolean): string {
    const dir = fs.mkdtempSync(path.join(base, 'analysis-'));
    fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(records));
    if (withGraph) {
        fs.writeFileSync(path.join(dir, 'dependency-graph.json'), JSON.stringify(graph));
    }
    const revision = path.join(dir, 'evolution', 'revision-3');
    fs.mkdirSync(revision, { recursive: true });
    fs.writeFileSync(path.join(revision, 'manifest.json'), JSON.stringify({ frames: [
        { date: '2026-01-01', url: '/evolution/revision-3/data1.json' },
        { date: '2026-02-01', url: '/evolution/revision-3/data2.json' },
        { date: '2026-03-01', url: '../../../outside.json' },
    ] }));
    fs.writeFileSync(path.join(revision, 'data1.json'), JSON.stringify(records.slice(0, 1)));
    fs.writeFileSync(path.join(revision, 'data2.json'), JSON.stringify(records));
    return dir;
}

async function connect(options: CodexrMcpOptions): Promise<Client> {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    // #641: the shared core server, driven by the official SDK client (the interoperability the IDE's agents rely on).
    await createCodexrMcpServer(options).connect({
        send: (message) => serverSide.send(message as Parameters<typeof serverSide.send>[0]),
        onMessage: (handler) => { serverSide.onmessage = (message) => handler(message); void serverSide.start(); },
        close: () => serverSide.close(),
    });
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(clientSide);
    return client;
}

function text(result: Awaited<ReturnType<Client['callTool']>>): string {
    const content = result.content as { type: string; text?: string }[];
    return content.map((item) => item.text ?? '').join('');
}

describe('analysis queries (shared by the agent and the MCP server)', () => {
    it('reads the metrics and the evolution frames of an analysis folder', async () => {
        const dir = analysisFolder(false);
        assert.deepEqual((await readMetrics(dir)).map((record) => record.relativePath), ['src/a.ts', 'src/b.ts']);
        const frames = await readEvolution(dir);
        // The third frame points outside the revision folder: it is skipped, never read.
        assert.deepEqual(frames?.map(({ frame }) => frame.date), ['2026-01-01', '2026-02-01']);
        await assert.rejects(readMetrics(path.join(base, 'missing')), { message: NO_ANALYSIS });
    });
    it('answers every query from the folder, and explains what is missing', async () => {
        const dir = analysisFolder(false);
        const query = (name: string) => ANALYSIS_QUERIES.find((candidate) => candidate.name === name)!;
        assert.match(await query('get_metrics').run({ path: 'src' }, dir), /src: 2 analysed files[\s\S]*total codeLines: 140/);
        assert.match(await query('get_hotspots').run({ limit: '1' }, dir), /Top 1 files by maxComplexity:\n1\. src\/a\.ts/);
        await assert.rejects(query('get_dependencies').run({}, dir), /not ready yet[\s\S]*Dependency graph mode/);
        // #606: one call says which of the others can answer.
        const status = await query('get_analysis_status').run({}, dir);
        assert.match(status, /Metrics \(get_metrics, get_hotspots\): \d+ files/); // #1119: briefing and file risk paused
        assert.match(status, /Dependency graph and architecture smells: The dependency graph is not ready yet/);
        assert.match(status, /Project evolution \(get_evolution\): 3 snapshots; anomalies \(get_evolution_anomalies\): 0/);
        assert.match(status, /Per-function metrics \(get_functions\): not measured by this host/);
        assert.match(status, /Code Forecast: paused for now/); // #1113
        assert.match(await query('get_evolution').run({ path: 'src/a.ts' }, dir), /2026-01-01: codeLines=100\n- 2026-02-01: codeLines=100/);
    });
    it('are exactly the built-in agent\'s analysis tools', () => {
        assert.deepEqual(ANALYSIS_TOOLS.map((tool) => [tool.name, tool.title, tool.description, tool.parameters, tool.risk]),
            ANALYSIS_QUERIES.map((query) => [query.name, query.title, query.description, query.parameters, 'read']));
        assert.equal(ANALYSIS_TOOLS.find((tool) => tool.name === 'get_hotspots')!.preview({ metric: 'codeLines' }).summary, 'top files by codeLines');
    });
});

describe('Code-XR MCP server (AF10)', () => {
    it('lists the shared read-only tools with the agent\'s names and argument schemas (#641: forecast, smells, anomalies, file risk)', async () => {
        const client = await connect({ root: base, analysisDir: analysisFolder(true) });
        assert.equal(client.getServerVersion()?.name, 'code-xr');
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((tool) => tool.name), ANALYSIS_QUERIES.map((query) => query.name));
        for (const name of ['get_architecture_smells', 'get_evolution_anomalies']) {
            assert.ok(tools.some((tool) => tool.name === name), name);
        }
        // #1113/#1119: paused features' tools are not offered.
        for (const name of ['get_forecast', 'get_project_briefing', 'get_file_risk', 'get_file_story']) {
            assert.equal(tools.some((tool) => tool.name === name), false, name);
        }
        for (const tool of tools) {
            const query = ANALYSIS_QUERIES.find((candidate) => candidate.name === tool.name)!;
            assert.equal(tool.description, `[Code-XR] ${query.description}`);
            assert.equal(tool.annotations?.readOnlyHint, true);
            assert.equal(tool.annotations?.openWorldHint, false);
            assert.deepEqual(tool.inputSchema.required ?? [], query.parameters.required ?? []);
            for (const [key, property] of Object.entries(query.parameters.properties)) {
                assert.equal((tool.inputSchema.properties?.[key] as { type?: string }).type, property.type, `${tool.name}.${key}`);
                assert.equal((tool.inputSchema.properties?.[key] as { description?: string }).description, property.description);
            }
            assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}).sort(), Object.keys(query.parameters.properties).sort());
        }
        await client.close();
    });
    it('answers tool calls from the analysis folder and reports failures as tool errors', async () => {
        const client = await connect({ root: base, analysisDir: analysisFolder(true) });
        const hot = await client.callTool({ name: 'get_hotspots', arguments: { limit: 1 } });
        assert.equal(hot.isError, undefined);
        assert.match(text(hot), /1\. src\/a\.ts: maxComplexity=12/);
        assert.match(text(await client.callTool({ name: 'get_dependencies', arguments: { path: 'src/b.ts' } })), /Used by \(1\):\n- src\/a\.ts \(import\)/);
        const missing = await client.callTool({ name: 'get_metrics', arguments: { path: 'nope' } });
        assert.equal(missing.isError, true);
        assert.match(text(missing), /no file at or under "nope"/);
        const invalid = await client.callTool({ name: 'get_hotspots', arguments: { limit: 'many' } });
        assert.equal(invalid.isError, true);
        await client.close();
    });
    it('answers with the built-in agent\'s "no analysis" message when none has run', async () => {
        for (const analysisDir of [null, path.join(base, 'not-yet')]) {
            const client = await connect({ root: base, analysisDir });
            const result = await client.callTool({ name: 'get_metrics', arguments: {} });
            assert.equal(result.isError, true);
            assert.equal(text(result), NO_ANALYSIS);
            await client.close();
        }
    });
    it('parses its command line', () => {
        const root = path.resolve(base, 'project');
        assert.deepEqual(parseArgs(['--root', root, '--analysis', '']), { root, analysisDir: null });
        assert.deepEqual(parseArgs(['--root', root, '--analysis', '', '--state', path.join(root, 's.json')]), { root, analysisDir: null, stateFile: path.join(root, 's.json') });
        assert.throws(() => parseArgs(['--root', root, '--state', 'relative.json']), /--state/);
        assert.deepEqual(parseArgs(['--root', root, '--analysis', path.join(root, 'out')]), { root, analysisDir: path.join(root, 'out') });
        assert.throws(() => parseArgs(['--analysis', root]), /--root/);
        assert.throws(() => parseArgs(['--root', 'relative']), /--root/);
        assert.throws(() => parseArgs(['--root', root, '--analysis', 'relative']), /--analysis/);
    });
    it('serves MCP over stdio from its entry point', async () => {
        const entry = fileURLToPath(new URL('../src/codexrMcp/index.ts', import.meta.url));
        const transport = new StdioClientTransport({
            command: process.execPath,
            // `--import` takes a specifier, not a path: on Windows `C:\...` would read as a URL with the scheme `c:`.
            args: ['--import', new URL('../scripts/testCoreAlias.mjs', import.meta.url).href, '--experimental-strip-types', '--no-warnings', entry, '--root', base, '--analysis', analysisFolder(false)],
            stderr: 'pipe',
        });
        const client = new Client({ name: 'test', version: '0' });
        await client.connect(transport);
        try {
            // #1215: the entry is the agents' server: while the rest is paused, the data tools of the kinds allowed (all by default).
            const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
            assert.deepEqual(tools, ANALYSIS_QUERIES.map((query) => query.name).filter((name) => agentDataToolAllowed(name)).sort());
            assert.deepEqual(tools, ['get_agent_turns', 'get_functions', 'get_hotspots', 'get_metrics', 'get_scene_selection']);
            assert.match(text(await client.callTool({ name: 'get_metrics', arguments: { path: 'src/b.ts' } })), /^\[Code-XR analysis from [^\]]+\]\nsrc\/b\.ts \(TypeScript\): codeLines=40/);
        } finally {
            await client.close();
        }
    });
});

describe('codexrMcpServerSpec', () => {
    it('runs the bundled server on the IDE\'s own Node', () => {
        const spec = codexrMcpServerSpec({ execPath: '/usr/lib/Code-XR IDE/node/node', appPath: '/usr/lib/Code-XR IDE/app', root: '/home/me/project', analysisDir: '/home/me/.codexr/out', isPackaged: true });
        assert.deepEqual(spec, {
            name: 'code-xr',
            command: '/usr/lib/Code-XR IDE/node/node',
            args: [path.join('/usr/lib/Code-XR IDE/app', 'out', 'codexrMcp', 'index.cjs'), '--root', '/home/me/project', '--analysis', '/home/me/.codexr/out'],
            env: [],
        });
        const dev = codexrMcpServerSpec({ execPath: '/usr/bin/node', appPath: '/repo/apps/ide', root: '/p', analysisDir: null, isPackaged: false });
        assert.deepEqual(dev.args, [path.join('/repo/apps/ide', 'out', 'codexrMcp', 'index.cjs'), '--root', '/p', '--analysis', '']);
        // O22 (#524): the live state file comes after, so an older server still finds --analysis.
        const live = codexrMcpServerSpec({ execPath: '/usr/bin/node', appPath: '/a', root: '/p', analysisDir: null, stateFile: '/data/mcp-state/1.json', isPackaged: false });
        assert.deepEqual(live.args.slice(-2), ['--state', '/data/mcp-state/1.json']);
    });
});

/** O22 (#524): a fixture of the IDE's per-function metrics. */
const functionsFixture: FunctionsSnapshot = {
    files: [
        { path: 'src/a.ts', functions: [
            { name: 'parse', lineStart: 30, lineEnd: 80, lineCount: 45, complexity: 14, parameters: 3 },
            { name: 'init', lineStart: 1, lineEnd: 10, lineCount: 8, complexity: 1, parameters: 0 },
        ] },
        { path: 'src\\lib\\b.ts', functions: [{ name: 'walk', lineStart: 5, lineEnd: 40, lineCount: 30, complexity: 9, parameters: 6 }] },
        { path: 'test/a.test.ts', functions: [{ name: 'it', lineStart: 1, lineEnd: 200, lineCount: 190, complexity: 2, parameters: 1 }] },
    ],
};

describe('get_functions (O22)', () => {
    it('lists one file\'s functions in source order, or the top functions under a folder', () => {
        assert.equal(functionsReport(functionsFixture, 'src/a.ts', 'complexity', 10), [
            'src/a.ts: 2 functions',
            '- init (lines 1-10): CCN=1, NLOC=8, params=0',
            '- parse (lines 30-80): CCN=14, NLOC=45, params=3',
        ].join('\n'));
        assert.match(functionsReport(functionsFixture, 'src', 'complexity', 2), /^Top 2 of 3 functions by CCN under src:\n1\. src\/a\.ts: parse [^\n]*\n2\. src\/lib\/b\.ts: walk/);
        assert.match(functionsReport(functionsFixture, '', 'lineCount', 1), /^Top 1 of 4 functions by NLOC:\n1\. test\/a\.test\.ts: it/);
        assert.match(functionsReport(functionsFixture, './src/lib/', 'parameters', 5), /1\. src\/lib\/b\.ts: walk \(lines 5-40\): CCN=9, NLOC=30, params=6$/);
        assert.throws(() => functionsReport(functionsFixture, 'docs', 'complexity', 5), /No measured function at or under "docs"/);
        assert.equal(functionMetricOf(undefined), 'complexity');
        assert.equal(functionMetricOf('NLOC'), 'lineCount');
        assert.equal(functionMetricOf('params'), 'parameters');
        assert.throws(() => functionMetricOf('size'), /Unknown function metric/);
    });
    it('runs from the sources it is given, and explains when the functions are not measured yet', async () => {
        const query = ANALYSIS_QUERIES.find((candidate) => candidate.name === 'get_functions')!;
        assert.match(await query.run({ path: 'src/a.ts' }, base, { functions: async () => functionsFixture }), /src\/a\.ts: 2 functions/);
        await assert.rejects(query.run({}, base, { functions: async () => null }), { message: NO_FUNCTION_METRICS });
        await assert.rejects(query.run({}, base), { message: NO_FUNCTION_METRICS });
    });
    it('keeps only well-formed entries of a functions file', () => {
        const parsed = parseFunctionsSnapshot({ files: [{ path: 'a\\b.ts', functions: [{ name: 'x', lineStart: 1, lineEnd: 2, lineCount: 2, complexity: 1, parameters: 0 }, { name: 'bad' }] }, { path: 3 }, null] });
        assert.deepEqual(parsed, { files: [{ path: 'a/b.ts', functions: [{ name: 'x', lineStart: 1, lineEnd: 2, lineCount: 2, complexity: 1, parameters: 0 }] }] });
        assert.equal(parseFunctionsSnapshot([]), null);
    });
});

describe('the live analysis state (O22)', () => {
    it('parses the state file defensively', () => {
        assert.deepEqual(parseLiveState(JSON.stringify({ analysisDir: path.resolve(base, 'out'), refreshState: 'pending', revision: 4, following: true, updatedAt: 'x' })),
            { analysisDir: path.resolve(base, 'out'), refreshState: 'pending', revision: 4, following: true, updatedAt: 'x' });
        assert.deepEqual(parseLiveState('{"analysisDir":null}'), { analysisDir: null, refreshState: 'settled', revision: 0, following: true, updatedAt: '' });
        assert.equal(parseLiveState('{"analysisDir":"relative"}'), null);
        assert.equal(parseLiveState('not json'), null);
        assert.equal(functionsFileOf(path.join(base, 'abc.json')), path.join(base, 'abc.functions.json'));
    });
    it('says how old the analysis is and whether a refresh is pending', () => {
        const now = new Date(2026, 11, 5, 15, 30);
        const at = new Date(2026, 11, 5, 14, 2);
        const state = { analysisDir: base, refreshState: 'pending' as const, revision: 2, following: true, updatedAt: '' };
        assert.equal(analysisPreamble(at, state, now), '[Code-XR analysis from 14:02; refresh pending]');
        assert.equal(analysisPreamble(at, { ...state, refreshState: 'settled' }, now), '[Code-XR analysis from 14:02; up to date]');
        assert.match(analysisPreamble(at, { ...state, following: false }, now), /not following changes on disk/);
        assert.match(analysisPreamble(at, { ...state, refreshState: 'paused' }, now), /refresh paused/);
        assert.equal(analysisPreamble(at, null, now), '[Code-XR analysis from 14:02]');
        assert.equal(formatAnalysisTime(new Date(2026, 11, 4, 9, 5), now), '2026-12-04 09:05');
        assert.equal(staleFileWarning('src/a.ts', new Date(at.getTime() + 500), at, now), null, 'within the timestamp slack');
        assert.match(staleFileWarning('src/a.ts', new Date(2026, 11, 5, 14, 9), at, now) ?? '', /^Warning: src\/a\.ts changed at 14:09, after this analysis/);
    });
    it('the MCP server follows the state file on every call', async () => {
        const project = fs.mkdtempSync(path.join(base, 'project-'));
        fs.mkdirSync(path.join(project, 'src'));
        fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export {};\n');
        const dir = analysisFolder(false);
        const files = new McpStateFiles({ dir: fs.mkdtempSync(path.join(base, 'state-')) });
        const stateFile = files.stateFile(project);
        // Started before the analysis finished: no folder on the command line, no state file yet.
        const client = await connect({ root: project, analysisDir: null, stateFile });
        assert.equal(text(await client.callTool({ name: 'get_metrics', arguments: {} })), NO_ANALYSIS);
        await files.update(project, { analysisDir: dir, refreshState: 'pending', revision: 1, following: true });
        // The analysis is older than the file the agent asks about.
        const old = new Date(Date.now() - 3_600_000);
        fs.utimesSync(path.join(dir, 'data.json'), old, old);
        const answer = text(await client.callTool({ name: 'get_metrics', arguments: { path: 'src/a.ts' } }));
        assert.match(answer, /^\[Code-XR analysis from [^\]]+; refresh pending\]\nWarning: src\/a\.ts changed at [^\n]+\nsrc\/a\.ts \(TypeScript\)/);
        // A folder is no file: no warning.
        assert.doesNotMatch(text(await client.callTool({ name: 'get_metrics', arguments: { path: 'src' } })), /Warning/);
        await files.update(project, { analysisDir: dir, refreshState: 'settled', revision: 2, following: true });
        assert.match(text(await client.callTool({ name: 'get_hotspots', arguments: { limit: 1 } })), /^\[Code-XR analysis from [^\]]+; up to date\]\nTop 1 files/);
        // get_functions reads the functions file beside the state file.
        assert.equal((await client.callTool({ name: 'get_functions', arguments: {} })).isError, true);
        await files.updateFunctions(project, { root: project, files: functionsFixture.files });
        assert.match(text(await client.callTool({ name: 'get_functions', arguments: { path: 'src', limit: 1 } })), /Top 1 of 3 functions by CCN under src:\n1\. src\/a\.ts: parse/);
        // The scene closed: the state wins over the command line.
        await files.update(project, null);
        assert.equal(text(await client.callTool({ name: 'get_metrics', arguments: {} })), NO_ANALYSIS);
        await client.close();
        // Never written (an older IDE build, or the first write still on its way): --analysis.
        const fallback = await connect({ root: project, analysisDir: dir, stateFile: path.join(base, 'never-written.json') });
        assert.match(text(await fallback.callTool({ name: 'get_metrics', arguments: {} })), /^\[Code-XR analysis from [^\];]+\]\nWhole project/);
        await fallback.close();
    });
});

describe('McpStateFiles (O22)', () => {
    it('writes a project\'s state only when it changed, and resets an earlier run', async () => {
        const dir = path.join(base, `writer-${Date.now()}`);
        const writes: string[] = [];
        const files = new McpStateFiles({ dir, now: () => new Date('2026-12-05T14:02:00Z'), write: async (file, data) => {
            writes.push(path.basename(file));
            fs.writeFileSync(file, data);
        } });
        const root = path.resolve(base, 'p');
        await files.ensure(root, null);
        await files.update(root, { analysisDir: path.resolve(base, 'out'), refreshState: 'settled', revision: 1, following: true });
        await files.update(root, { analysisDir: path.resolve(base, 'out'), refreshState: 'settled', revision: 1, following: true });
        await files.ensure(root, null);
        assert.equal(writes.length, 2);
        assert.deepEqual(await readLiveState(files.stateFile(root)), { analysisDir: path.resolve(base, 'out'), refreshState: 'settled', revision: 1, following: true, updatedAt: '2026-12-05T14:02:00.000Z' });
        assert.notEqual(files.stateFile(root), files.stateFile(path.resolve(base, 'q')));
        files.reset();
        assert.equal(fs.existsSync(dir), false);
        await files.ensure(root, null);
        assert.equal((await readLiveState(files.stateFile(root)))?.analysisDir, null);
    });
    it('keeps only the newest of the writes that wait', async () => {
        const dir = path.join(base, `latest-${Date.now()}`);
        const written: string[] = [];
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let started: () => void = () => undefined;
        const firstWrite = new Promise<void>((resolve) => {
            started = resolve;
        });
        const files = new McpStateFiles({ dir, write: async (_file, data) => {
            started();
            await gate;
            written.push(String((JSON.parse(data) as { revision: number }).revision));
        } });
        const root = path.resolve(base, 'p');
        for (let revision = 1; revision <= 4; revision++) {
            void files.update(root, { analysisDir: null, refreshState: 'pending', revision, following: true });
            // Let the first write start (and wait at the gate) before the next ones queue.
            await firstWrite;
        }
        release();
        await files.flush();
        assert.deepEqual(written, ['1', '4']);
    });
    it('writes the functions with paths relative to the project', async () => {
        const dir = path.join(base, `functions-${Date.now()}`);
        const files = new McpStateFiles({ dir });
        const root = path.resolve(base, 'p');
        const fn = { name: 'f', lineStart: 1, lineEnd: 3, lineCount: 3, complexity: 2, parameters: 1 };
        await files.updateFunctions(root, { root: path.join(root, 'pkg'), files: [{ path: 'src/a.ts', functions: [fn] }, { path: '../../elsewhere.ts', functions: [fn] }] });
        const snapshot = JSON.parse(fs.readFileSync(functionsFileOf(files.stateFile(root)), 'utf8')) as FunctionsSnapshot;
        assert.deepEqual(snapshot.files, [{ path: 'pkg/src/a.ts', functions: [fn] }]);
        await files.updateFunctions(root, null);
        assert.deepEqual((JSON.parse(fs.readFileSync(functionsFileOf(files.stateFile(root)), 'utf8')) as FunctionsSnapshot).files, []);
    });
});
