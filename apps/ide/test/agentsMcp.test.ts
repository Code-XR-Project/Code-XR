import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { KeyVault, type SecretCipher } from '../src/main/agents/keyVault.ts';
import { contentText, McpClient } from '../src/main/agents/mcp/mcpClient.ts';
import { processInvocation, quoteForCmd } from '@codexr/core/agent-cli/windowsCommand';
import { httpTransport, readEvents, stdioTransport } from '../src/main/agents/mcp/mcpTransports.ts';
import { agentToolName, commandLine, isAllowedEnvName, McpRegistry } from '../src/main/agents/mcp/mcpRegistry.ts';
import { McpLog } from '../src/main/agents/mcp/mcpLog.ts';
import { ToolCatalog } from '../src/main/agents/tools/toolCatalog.ts';
import type { ToolContext } from '../src/main/agents/tools/toolTypes.ts';
import { joinArgs, splitArgs } from '../src/shared/argLine.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-mcp-'));
// Windows keeps a temp dir busy for a moment after a spawned server exits: retry instead of failing the file.
after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const cipher: SecretCipher = {
    isAvailable: () => true,
    backend: () => 'gnome_libsecret',
    encrypt: (plain) => Buffer.from(Buffer.from(plain, 'utf8').map((byte) => byte ^ 0x55)),
    decrypt: (data) => Buffer.from(data.map((byte) => byte ^ 0x55)).toString('utf8'),
};

/** A stdio MCP server in a dozen lines: two pages of tools, an echo, a failure and a tool that never answers. */
const SERVER = `
const readline = require('node:readline');
process.stdout.write('a log line that is not JSON\\n');
process.stderr.write('fake server started\\n');
if (process.env.FAKE_SECRET) process.stderr.write('secret length ' + process.env.FAKE_SECRET.length + '\\n');
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0' } } });
    else if (message.method === 'tools/list' && !message.params.cursor) send({ id: message.id, result: { tools: [{ name: 'echo', description: 'Echoes text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }], nextCursor: 'p2' } });
    else if (message.method === 'tools/list') send({ id: message.id, result: { tools: [{ name: 'fail', description: 'Always fails', inputSchema: { type: 'object' } }, { name: 'hang', description: 'Never answers' }, { name: 'ask', description: 'Asks the client to sample' }] } });
    else if (message.method === 'tools/call' && message.params.name === 'echo') send({ id: message.id, result: { content: [{ type: 'text', text: 'echo: ' + message.params.arguments.text }, { type: 'image', data: '', mimeType: 'image/png' }] } });
    else if (message.method === 'tools/call' && message.params.name === 'fail') send({ id: message.id, result: { isError: true, content: [{ type: 'text', text: 'it broke' }] } });
    else if (message.method === 'tools/call' && message.params.name === 'ask') { send({ id: 'srv-1', method: 'sampling/createMessage', params: {} }); globalThis.pendingAsk = message.id; }
    else if (message.id === 'srv-1') send({ id: globalThis.pendingAsk, result: { content: [{ type: 'text', text: 'client said: ' + (message.error ? message.error.message : 'ok') }] } });
    else if (message.method === 'notifications/cancelled') process.stderr.write('cancelled ' + message.params.requestId + '\\n');
});
`;
const serverFile = path.join(base, 'fake-mcp-server.cjs');
fs.writeFileSync(serverFile, SERVER);

const context = (signal = new AbortController().signal): ToolContext => ({
    workspace: null,
    signal,
    reviewEdit: () => Promise.reject(new Error('no reviews here')),
});

describe('MCP transports (A12)', () => {
    it('starts .exe and POSIX commands directly and .cmd scripts through cmd.exe, escaped', () => {
        assert.deepEqual(processInvocation('npx', ['-y', 'pkg'], 'linux'), { file: 'npx', args: ['-y', 'pkg'], verbatim: false });
        assert.deepEqual(processInvocation('C:\\node\\node.exe', ['a b'], 'win32'), { file: 'C:\\node\\node.exe', args: ['a b'], verbatim: false });
        const windows = processInvocation('npx', ['-y', '@scope/pkg', 'C:\\My Folder\\'], 'win32');
        assert.equal(windows.verbatim, true);
        assert.deepEqual(windows.args.slice(0, 3), ['/d', '/s', '/c']);
        assert.equal(windows.args[3], '"npx ^"-y^" ^"@scope/pkg^" ^"C:\\My^ Folder\\\\^""');
        assert.equal(quoteForCmd('a&b'), '^"a^&b^"');
        assert.equal(quoteForCmd('say "hi"'), '^"say^ \\^"hi\\^"^"');
    });

    it('speaks JSON-RPC to a real stdio server: handshake, paged tools/list, calls, errors, refused requests', async () => {
        const transport = stdioTransport(process.execPath, [serverFile], { cwd: base, env: { PATH: process.env['PATH'] ?? '' } });
        const client = new McpClient(transport);
        await client.connect();
        assert.equal(client.serverInfo, 'fake 1.0');
        const tools = await client.listTools();
        assert.deepEqual(tools.map((tool) => tool.name), ['echo', 'fail', 'hang', 'ask']);
        assert.deepEqual(tools[2]?.inputSchema, { type: 'object', properties: {} });
        assert.equal(await client.callTool('echo', { text: 'hi' }, new AbortController().signal), 'echo: hi\n[image content left out]');
        await assert.rejects(client.callTool('fail', {}, new AbortController().signal), /it broke/);
        // The server asks for sampling: refused, and the call still completes.
        assert.match(await client.callTool('ask', {}, new AbortController().signal), /client said: sampling\/createMessage is not supported/);
        const stop = new AbortController();
        const hanging = client.callTool('hang', {}, stop.signal);
        stop.abort();
        await assert.rejects(hanging, /Stopped/);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.match(transport.stderrTail(), /fake server started[\s\S]*cancelled \d+/);
        await client.close();
        assert.equal(client.closed, true);
        await assert.rejects(client.callTool('echo', { text: 'x' }, new AbortController().signal), /Closed/);
    });

    it('reports a process that exits before answering as one that could not start', async () => {
        const client = new McpClient(stdioTransport(process.execPath, ['-e', 'process.stderr.write("boom\\r\\n"); process.exit(3)'], { cwd: base, env: {} }));
        await assert.rejects(client.connect(), /^Error: Could not start .* \(exited with code 3\): boom$/);
    });

    it('reports a command that cannot start', async () => {
        const client = new McpClient(stdioTransport(path.join(base, 'no-such-server'), [], { cwd: base, env: {} }));
        await assert.rejects(client.connect(), /Could not start/);
    });

    it('speaks Streamable HTTP: JSON and SSE answers, the session id and the bearer token', async () => {
        const seen: { method: string; headers: Record<string, string>; body: string }[] = [];
        const fetch = async (_url: string, init: RequestInit): Promise<Response> => {
            const headers = init.headers as Record<string, string>;
            seen.push({ method: String(init.method), headers, body: String(init.body ?? '') });
            if (init.method === 'DELETE') {
                return new Response(null, { status: 204 });
            }
            const message = JSON.parse(String(init.body)) as { id?: number; method: string };
            if (message.method === 'initialize') {
                return Response.json({ jsonrpc: '2.0', id: message.id, result: { serverInfo: { name: 'remote' } } }, { headers: { 'Mcp-Session-Id': 'session-7' } });
            }
            if (message.id === undefined) {
                return new Response(null, { status: 202 });
            }
            const event = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'search', description: 'Searches' }] } })}\n\n`;
            return new Response(event, { headers: { 'Content-Type': 'text/event-stream' } });
        };
        const client = new McpClient(httpTransport('https://mcp.example/mcp', () => 'secret-token', fetch));
        await client.connect();
        assert.deepEqual((await client.listTools()).map((tool) => tool.name), ['search']);
        await client.close();
        assert.deepEqual(seen.map((request) => request.method), ['POST', 'POST', 'POST', 'DELETE']);
        assert.equal(seen[0]?.headers['Authorization'], 'Bearer secret-token');
        assert.equal(seen[0]?.headers['Accept'], 'application/json, text/event-stream');
        assert.equal(seen[0]?.headers['Mcp-Session-Id'], undefined);
        assert.equal(seen[1]?.headers['Mcp-Session-Id'], 'session-7');
        assert.equal(seen[3]?.headers['Mcp-Session-Id'], 'session-7');
    });

    it('turns HTTP failures into readable errors', async () => {
        const client = new McpClient(httpTransport('https://mcp.example/mcp', () => undefined, () => Promise.resolve(new Response('no', { status: 401 }))));
        await assert.rejects(client.connect(), /check its token/);
    });

    it('reads multi-line SSE events, CRLF included', async () => {
        const got: unknown[] = [];
        await readEvents(new Response(': comment\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":1,"result":{}}\r\n\r\ndata: {"jsonrpc":"2.0","id":2,"result":{}}'), (message) => got.push(message.id));
        assert.deepEqual(got, [1, 2]);
    });

    it('flattens tool results to text', () => {
        assert.equal(contentText({ content: [{ type: 'resource', resource: { uri: 'file:///a', text: 'A' } }, { type: 'resource_link', uri: 'file:///b' }] }), 'A\n[resource file:///b]');
        assert.equal(contentText({ content: [], structuredContent: { n: 1 } }), '{\n  "n": 1\n}');
    });
});

describe('MCP registry (A12)', () => {
    const make = (name: string, confirm: (line: string) => boolean) => {
        const asked: string[] = [];
        const registry = new McpRegistry({
            store: new JsonKeyValueStore(path.join(base, `${name}.json`)),
            vault: new KeyVault(path.join(base, `${name}-keys.json`), cipher),
            cwd: base,
            env: { PATH: process.env['PATH'] ?? '' },
            confirmCommands: (servers) => {
                asked.push(...servers.map((server) => server.commandLine));
                return Promise.resolve(servers.every((server) => confirm(server.commandLine)));
            },
        });
        return { registry, asked };
    };

    it('runs a local command only after the person confirmed that exact line', async () => {
        const { registry, asked } = make('refused', () => false);
        await assert.rejects(registry.save({ name: 'Fake', transport: 'stdio', command: process.execPath, args: [serverFile], enabled: true }), /not approved/);
        assert.equal(asked.length, 1);
        assert.equal(asked[0], commandLine({ command: process.execPath, args: [serverFile] }));
        assert.deepEqual(registry.list(), []);
    });

    it('lists a server\'s tools as agent tools that ask first, runs them, and keeps them across edits', async () => {
        const { registry, asked } = make('servers', () => true);
        const saved = await registry.save({ name: 'Fake Server', transport: 'stdio', command: process.execPath, args: [serverFile], enabled: true });
        assert.equal(saved.status, 'ready');
        assert.deepEqual(saved.tools.map((tool) => tool.name), ['mcp__fake-server__echo', 'mcp__fake-server__fail', 'mcp__fake-server__hang', 'mcp__fake-server__ask']);
        assert.ok(saved.tools.every((tool) => tool.risk === 'network'));

        const catalog = new ToolCatalog([]);
        catalog.addSource(() => registry.tools());
        const echo = catalog.get('mcp__fake-server__echo');
        assert.ok(echo);
        assert.match(echo.preview({ text: 'hi' }).detail ?? '', /MCP server "Fake Server"[\s\S]*tool: echo[\s\S]*"text": "hi"/);
        assert.equal(await echo.run({ text: 'hi' }, context()), 'echo: hi\n[image content left out]');
        assert.deepEqual(catalog.forAgent(['mcp__fake-server__fail', 'read_file']).map((tool) => tool.name), ['mcp__fake-server__fail']);

        // Renaming keeps the command, so no new question, and keeps the tool list.
        const renamed = await registry.save({ name: 'Fake Server', transport: 'stdio', command: process.execPath, args: [serverFile], enabled: false }, saved.id);
        assert.equal(asked.length, 1);
        assert.equal(renamed.tools.length, 4);
        assert.equal(renamed.status, 'stopped');
        assert.deepEqual(registry.tools(), [], 'a server that is off offers no tools');
        await assert.rejects(echo.run({ text: 'x' }, context()), /turned off/);

        // A changed command asks again.
        await registry.save({ name: 'Fake Server', transport: 'stdio', command: process.execPath, args: [serverFile, '--flag'], enabled: true }, saved.id);
        assert.equal(asked.length, 2);
        await registry.remove(saved.id);
        assert.deepEqual(registry.list(), []);
        await registry.closeAll();
    });

    it('keeps an HTTP token in the vault, never in the view, and checks the URL', async () => {
        const { registry, asked } = make('http', () => true);
        await assert.rejects(registry.save({ name: 'Remote', transport: 'http', url: 'http://example.com/mcp', enabled: false }), /must be https/);
        await assert.rejects(registry.save({ name: 'Remote', transport: 'http', url: 'https://user:pw@example.com/mcp', enabled: false }), /not in the URL/);
        const saved = await registry.save({ name: 'Remote', transport: 'http', url: 'https://example.com/mcp', token: 'tok-123456789', enabled: false });
        assert.equal(asked.length, 0, 'a URL needs no command confirmation');
        assert.equal(saved.hasToken, true);
        assert.ok(!JSON.stringify(saved).includes('tok-123456789'));
        assert.ok(!fs.readFileSync(path.join(base, 'http.json'), 'utf8').includes('tok-123456789'));
        const kept = await registry.save({ name: 'Remote', transport: 'http', url: 'http://localhost:3000/mcp', enabled: false }, saved.id);
        assert.equal(kept.hasToken, true, 'an absent token keeps the stored one');
        const cleared = await registry.save({ name: 'Remote', transport: 'http', url: 'http://127.0.0.1:3000/mcp', token: '', enabled: false }, saved.id);
        assert.equal(cleared.hasToken, false);
    });

    it('shows a server that fails to connect without throwing', async () => {
        const { registry } = make('broken', () => true);
        const saved = await registry.save({ name: 'Broken', transport: 'stdio', command: path.join(base, 'missing-binary'), args: [], enabled: true });
        assert.equal(saved.status, 'error');
        assert.match(saved.error ?? '', /Could not start/);
    });

    it('names tools within the providers\' rule', () => {
        assert.equal(agentToolName('github', 'create.issue'), 'mcp__github__create_issue');
        assert.equal(agentToolName('s', 'x'.repeat(100)).length, 64);
        assert.deepEqual(splitArgs('-y "@scope/pkg" \'/a b/c\' --x=""'), ['-y', '@scope/pkg', '/a b/c', '--x=']);
        const args = ['-y', 'a b', 'say "hi"', ''];
        assert.deepEqual(splitArgs(joinArgs(args)), args);
    });
});

describe('MCP registry: secrets, tool switches, test and log (#710)', () => {
    const make = (name: string, confirm: (line: string) => boolean = () => true) => {
        const asked: { commandLine: string; envNames: readonly string[] }[][] = [];
        let clock = 1000;
        const registry = new McpRegistry({
            store: new JsonKeyValueStore(path.join(base, `${name}.json`)),
            vault: new KeyVault(path.join(base, `${name}-keys.json`), cipher),
            cwd: base,
            env: { PATH: process.env['PATH'] ?? '' },
            confirmCommands: (servers) => {
                asked.push([...servers]);
                return Promise.resolve(servers.every((server) => confirm(server.commandLine)));
            },
            now: () => (clock += 25),
        });
        return { registry, asked };
    };
    const fake = { name: 'Fake', transport: 'stdio' as const, command: process.execPath, args: [serverFile], enabled: true };

    it('keeps env values in the vault, shows only names, passes them to the process, and confirms the names', async () => {
        const { registry, asked } = make('env');
        const saved = await registry.save({ ...fake, env: { FAKE_SECRET: 'sk-very-secret-1', EMPTY_ONE: '' } });
        assert.deepEqual(asked[0]?.[0]?.envNames, ['FAKE_SECRET', 'EMPTY_ONE']);
        assert.deepEqual(saved.env, [{ name: 'FAKE_SECRET', set: true }, { name: 'EMPTY_ONE', set: false }]);
        assert.ok(!JSON.stringify(saved).includes('sk-very-secret-1'));
        assert.ok(!JSON.stringify(registry.list()).includes('sk-very-secret-1'));
        assert.ok(!fs.readFileSync(path.join(base, 'env.json'), 'utf8').includes('sk-very-secret-1'), 'mcp.json holds names only');
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.match(registry.log(saved.id).text, /secret length 16/, 'the process got the value');
        assert.doesNotMatch(registry.log(saved.id).text, /sk-very-secret-1/, 'the log names the variables, never their values');
        assert.match(registry.log(saved.id).text, /\(env: FAKE_SECRET, EMPTY_ONE\)/);

        // null keeps the value; the same names ask nothing again.
        const kept = await registry.save({ ...fake, env: { FAKE_SECRET: null, EMPTY_ONE: null } }, saved.id);
        assert.equal(asked.length, 1);
        assert.deepEqual(kept.env.map((item) => item.set), [true, false]);
        // An absent env keeps everything too.
        await registry.save({ ...fake, name: 'Fake renamed' }, saved.id);
        assert.equal(asked.length, 1);
        // A new name is a different command environment: asked again; a dropped name loses its value.
        const changed = await registry.save({ ...fake, env: { FAKE_SECRET: null, OTHER: 'x' } }, saved.id);
        assert.equal(asked.length, 2);
        assert.deepEqual(changed.env, [{ name: 'FAKE_SECRET', set: true }, { name: 'OTHER', set: true }]);
        await registry.save({ ...fake, env: { EMPTY_ONE: null } }, saved.id);
        const back = await registry.save({ ...fake, env: { FAKE_SECRET: null } }, saved.id);
        assert.deepEqual(back.env, [{ name: 'FAKE_SECRET', set: false }], 'a removed variable lost its stored value');
        await registry.remove(saved.id);
        await registry.closeAll();
    });

    it('refuses variables that change what the confirmed command runs, and bad names', async () => {
        const { registry, asked } = make('unsafe-env');
        for (const name of ['LD_PRELOAD', 'NODE_OPTIONS', 'PATH', 'DYLD_INSERT_LIBRARIES', 'PYTHONSTARTUP']) {
            await assert.rejects(registry.save({ ...fake, env: { [name]: 'x' } }), /changes what the command runs/, name);
            assert.equal(isAllowedEnvName(name), false);
        }
        await assert.rejects(registry.save({ ...fake, env: { '1BAD': 'x' } }), /not a valid environment variable/);
        await assert.rejects(registry.save({ ...fake, env: { OK: 3 } }), /Invalid value/);
        assert.equal(asked.length, 0, 'refused before asking');
        assert.equal(isAllowedEnvName('GITHUB_TOKEN'), true);
    });

    it('turns tools off for agents, lists them as off, and keeps the switch across refreshes', async () => {
        const { registry } = make('switches');
        const saved = await registry.save(fake);
        const off = await registry.setToolEnabled(saved.id, 'fail', false);
        assert.deepEqual(off.tools.map((tool) => [tool.toolName, tool.enabled]), [['echo', true], ['fail', false], ['hang', true], ['ask', true]]);
        assert.deepEqual(registry.tools().map((tool) => tool.name), ['mcp__fake__echo', 'mcp__fake__hang', 'mcp__fake__ask']);
        const refreshed = await registry.refresh(saved.id);
        assert.equal(refreshed.tools.find((tool) => tool.toolName === 'fail')?.enabled, false, 'survives a refresh of the tool list');
        const catalog = new ToolCatalog([]);
        catalog.addSource(() => registry.tools());
        assert.equal(catalog.get('mcp__fake__fail'), undefined, 'not offered to agents');

        const allOff = await registry.setToolEnabled(saved.id, null, false);
        assert.ok(allOff.tools.every((tool) => !tool.enabled));
        assert.deepEqual(registry.tools(), []);
        const allOn = await registry.setToolEnabled(saved.id, null, true);
        assert.ok(allOn.tools.every((tool) => tool.enabled));
        await assert.rejects(registry.setToolEnabled(saved.id, 'echo', 'yes'), /Invalid tool switch/);
        await assert.rejects(registry.setToolEnabled('nope', 'echo', true), /Unknown MCP server/);
        await registry.closeAll();
    });

    it('goes on after a remote server restarts, and fails a call whose answer is cut', async () => {
        let session = 'one';
        const calls: string[] = [];
        const server = http.createServer((request, response) => {
            let body = '';
            request.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
            request.on('end', () => {
                const message = (body ? JSON.parse(body) : {}) as { id?: number; method?: string; params?: { name?: string } };
                if (message.method !== 'initialize' && request.headers['mcp-session-id'] !== session) {
                    response.writeHead(404).end();
                    return;
                }
                const answer = (result: unknown): void => { response.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': session }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result })); };
                if (message.method === 'initialize') {
                    answer({ serverInfo: { name: 'remote' } });
                } else if (message.method === 'tools/list') {
                    answer({ tools: [{ name: 'say' }, { name: 'cut' }] });
                } else if (message.params?.name === 'cut') {
                    response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(': nothing\n\n');
                } else if (message.method === 'tools/call') {
                    calls.push(session);
                    answer({ content: [{ type: 'text', text: `said in ${session}` }] });
                } else {
                    response.writeHead(202).end();
                }
            });
        });
        await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
        try {
            const { registry } = make('restarted');
            const saved = await registry.save({ name: 'Remote', transport: 'http', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, enabled: true });
            assert.equal(saved.status, 'ready');
            const [say, cut] = registry.tools();
            assert.equal(await say?.run({}, context()), 'said in one');
            session = 'two'; // the server restarted: it does not know the first session
            assert.equal(await say?.run({}, context()), 'said in two');
            assert.deepEqual(calls, ['one', 'two']);
            await assert.rejects(cut?.run({}, context(AbortSignal.timeout(3000))) ?? Promise.resolve(), /lost before it answered/);
            await registry.closeAll();
        } finally {
            server.closeAllConnections();
            server.close();
        }
    });

    it('keeps what another server saved while a command was waiting for approval', async () => {
        const waiting: { approve?: (yes: boolean) => void } = {};
        const registry = new McpRegistry({
            store: new JsonKeyValueStore(path.join(base, 'approval.json')),
            vault: new KeyVault(path.join(base, 'approval-keys.json'), cipher),
            cwd: base,
            env: { PATH: process.env['PATH'] ?? '' },
            confirmCommands: () => new Promise((resolve) => { waiting.approve = resolve; }),
        });
        const remote = { transport: 'http' as const, enabled: false };
        const first = await registry.save({ ...remote, name: 'First', url: 'https://one.example.invalid/mcp' });
        const adding = registry.save({ ...fake, enabled: false });
        await registry.save({ ...remote, name: 'Second', url: 'https://two.example.invalid/mcp' });
        await registry.remove(first.id);
        waiting.approve?.(true);
        await adding;
        assert.deepEqual(registry.list().map((server) => server.name), ['Second', 'Fake']);

        const importing = registry.importServers(JSON.stringify({ mcpServers: { imported: { command: 'fake-mcp-that-does-not-exist' } } }), ['imported']);
        await registry.save({ ...remote, name: 'Third', url: 'https://three.example.invalid/mcp' });
        waiting.approve?.(true);
        await importing;
        assert.deepEqual(registry.list().map((server) => server.name), ['Second', 'Fake', 'Third', 'imported']);
        await registry.closeAll();
    });

    it('tests a connection: tools found and time taken, or the error in plain words', async () => {
        const { registry } = make('test');
        const saved = await registry.save({ ...fake, enabled: false });
        const result = await registry.test(saved.id);
        assert.equal(result.ok, true);
        assert.equal(result.toolCount, 4);
        assert.equal(result.ms, 25);
        assert.equal(result.serverInfo, 'fake 1.0');
        assert.equal(result.server.status, 'stopped', 'a server that is off is closed again after its test');
        assert.equal(result.server.tools.length, 4);
        assert.equal(result.server.serverInfo, 'fake 1.0');

        const broken = await registry.save({ name: 'Broken', transport: 'stdio', command: process.execPath, args: ['-e', 'process.stderr.write("missing API key\\nsecond line\\n"); process.exit(2)'], enabled: true });
        const failed = await registry.test(broken.id);
        assert.equal(failed.ok, false);
        assert.match(failed.error ?? '', /exited with code 2.*missing API key/);
        assert.equal(failed.server.status, 'error');
        const log = registry.log(broken.id);
        assert.match(log.text, /missing API key\nsecond line/);
        assert.match(log.text, /\[\d\d:\d\d:\d\d\] Failed: /);
        await registry.closeAll();
    });

    it('bounds the log by lines and characters', () => {
        const log = new McpLog(5, 1000);
        log.write('one\ntwo\nthr');
        log.write('ee\r\nfour\n');
        assert.equal(log.text(), 'one\ntwo\nthree\nfour');
        assert.equal(log.truncated, false);
        log.write('5\n6\n7\n');
        assert.equal(log.text(), 'three\nfour\n5\n6\n7');
        assert.equal(log.truncated, true);
        assert.deepEqual(log.tail(2), ['6', '7']);
        const small = new McpLog(100, 50);
        small.write(`${'x'.repeat(30)}\n${'y'.repeat(30)}\n`);
        assert.equal(small.text(), 'y'.repeat(30));
        const long = new McpLog();
        long.write(`${'z'.repeat(5000)}\n`);
        assert.ok(long.text().length < 2100 && long.text().endsWith('[cut]'));
        long.note('Connected', new Date(2026, 11, 11, 9, 5, 7));
        assert.ok(long.text().endsWith('[09:05:07] Connected'));
    });

    it('previews a pasted configuration without its secrets, and imports the chosen servers after one confirmation', async () => {
        const { registry, asked } = make('import');
        const existing = await registry.save({ name: 'memory', transport: 'http', url: 'https://example.com/mcp', enabled: false });
        const json = JSON.stringify({
            mcpServers: {
                fake: { command: process.execPath, args: [serverFile], env: { FAKE_SECRET: 'pasted-secret-value' } },
                remote: { url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer pasted-token-123' }, disabled: true },
                memory: { url: 'https://example.com/mcp' },
                legacy: { type: 'sse', url: 'https://example.com/sse' },
                preload: { command: 'node', args: ['x.js'], env: { LD_PRELOAD: '/tmp/evil.so' } },
            },
        });
        const preview = registry.previewImport(json);
        assert.equal(preview.format, 'mcpServers');
        assert.ok(!JSON.stringify(preview).includes('pasted-secret-value'), 'no env value in the preview');
        assert.ok(!JSON.stringify(preview).includes('pasted-token-123'), 'no token in the preview');
        const byKey = Object.fromEntries(preview.entries.map((entry) => [entry.key, entry]));
        assert.deepEqual(byKey['fake']?.envNames, ['FAKE_SECRET']);
        assert.equal(byKey['remote']?.hasToken, true);
        assert.equal(byKey['memory']?.duplicateOf, 'memory');
        assert.equal(byKey['legacy']?.importable, false);
        // The preview refuses what the import refuses, and says why.
        assert.equal(byKey['preload']?.importable, false);
        assert.deepEqual(byKey['preload']?.problems[0], { code: 'env-unsafe', severity: 'error', message: 'LD_PRELOAD cannot be set: it changes what the command runs.', subject: 'LD_PRELOAD' });

        const first = await registry.importServers(json, ['fake']);
        assert.deepEqual(first.skipped, []);
        assert.equal(asked.length, 1, 'one dialog for the import');
        assert.equal(asked[0]?.length, 1);
        assert.deepEqual(asked[0]?.[0]?.envNames, ['FAKE_SECRET']);
        let listed = registry.list();
        const imported = listed.find((server) => server.name === 'fake');
        assert.ok(imported);
        assert.equal(imported.status, 'ready');
        assert.deepEqual(imported.env, [{ name: 'FAKE_SECRET', set: true }]);
        assert.ok(!fs.readFileSync(path.join(base, 'import.json'), 'utf8').includes('pasted-secret-value'));

        const outcome = await registry.importServers(json, ['remote', 'memory', 'legacy', 'preload', 'fake']);
        assert.deepEqual(outcome.imported.map((server) => [server.name, server.enabled, server.hasToken]), [['remote', false, true]]);
        assert.deepEqual(outcome.skipped.map((item) => item.key).sort(), ['fake', 'legacy', 'memory', 'preload']);
        assert.deepEqual(outcome.skipped.find((item) => item.key === 'preload'), { key: 'preload', code: 'env-unsafe', reason: 'LD_PRELOAD cannot be set: it changes what the command runs.', subject: 'LD_PRELOAD' });
        assert.equal(outcome.skipped.find((item) => item.key === 'legacy')?.code, 'unsupported-transport');
        assert.equal(asked.length, 1, 'nothing local left to confirm: no second dialog');
        listed = registry.list();
        assert.deepEqual(listed.map((server) => server.name), ['memory', 'fake', 'remote']);
        assert.ok(listed.some((server) => server.id === existing.id));
        await registry.closeAll();
    });

    it('imports nothing when the person cancels the dialog, and rejects bad input', async () => {
        const { registry } = make('import-cancel', () => false);
        const json = '{ "mcpServers": { "a": { "command": "npx", "args": ["-y", "pkg-a"] } } }';
        assert.deepEqual(await registry.importServers(json, ['a']), { imported: [], skipped: [], cancelled: true });
        assert.deepEqual(registry.list(), []);
        await assert.rejects(registry.importServers(json, 'a'), /Invalid selection/);
        await assert.rejects(registry.importServers(42, ['a']), /as text/);
        await assert.rejects(registry.importServers('{', ['a']), /Not valid JSON/);
        assert.equal(registry.previewImport('{"x": 1}').error?.startsWith('No MCP servers found'), true);
    });

    it('validates imported commands like a manual save, before the confirmation: what is confirmed is what is stored', async () => {
        const { registry, asked } = make('import-validate');
        const args = Array.from({ length: 70 }, (_, index) => `--a${index}`);
        const json = JSON.stringify({
            mcpServers: {
                long: { command: 'node', args },
                nul: { command: 'node', args: ['ok', 'bad\u0000arg'] },
                huge: { command: 'node', args: ['x'], env: { BIG: 'v'.repeat(9000) } },
                fine: { command: 'node', args: ['--read-only', '--allowed-dir', '/tmp/x'], disabled: true },
            },
        });
        const preview = registry.previewImport(json);
        const byKey = Object.fromEntries(preview.entries.map((entry) => [entry.key, entry]));
        assert.equal(byKey['long']?.importable, false);
        assert.equal(byKey['long']?.problems[0]?.code, 'args');
        assert.equal(byKey['nul']?.importable, false);
        assert.equal(byKey['huge']?.problems[0]?.code, 'env-value');
        assert.equal(byKey['fine']?.importable, true);

        const outcome = await registry.importServers(json, ['long', 'nul', 'huge', 'fine']);
        assert.deepEqual(outcome.skipped.map((item) => [item.key, item.code]), [['long', 'args'], ['nul', 'args'], ['huge', 'env-value']]);
        assert.equal(asked.length, 1);
        assert.deepEqual(asked[0]?.map((command) => command.commandLine), ['node --read-only --allowed-dir /tmp/x']);
        const stored = registry.list().find((server) => server.name === 'fine');
        assert.deepEqual(stored && [stored.command, ...stored.args].join(' '), asked[0]?.[0]?.commandLine, 'the stored line is the confirmed line');
        await registry.closeAll();
    });

    it('reads servers saved before #710 (no env names, no switches)', async () => {
        const file = path.join(base, 'legacy-store.json');
        fs.writeFileSync(file, JSON.stringify({ servers: [{ id: 'old', name: 'Old', slug: 'old', transport: 'stdio', command: 'npx', args: [], url: '', enabled: false, tools: [{ name: 't', description: 'd', inputSchema: {} }] }] }));
        const registry = new McpRegistry({
            store: new JsonKeyValueStore(file),
            vault: new KeyVault(path.join(base, 'legacy-keys.json'), cipher),
            cwd: base,
            env: {},
            confirmCommands: () => Promise.resolve(true),
        });
        const [view] = registry.list();
        assert.deepEqual(view?.env, []);
        assert.equal(view?.tools[0]?.enabled, true);
    });
});
