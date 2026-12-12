// A scripted ACP coding agent for the `ide-agent-mcp` scenario (#824), saved
// in the IDE as a custom agent. It advertises `mcpCapabilities.http` when its
// second argument is "http", records the `mcpServers` of every session/new
// and session/load into the JSON-lines file named by its first argument, and
// answers each prompt with one line. No model, no account, no MCP server is
// started: the check is what the IDE handed over.
import fs from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream } from '@agentclientprotocol/sdk';

const [recordFile, mode] = process.argv.slice(2);
let client = null;
let sessions = 0;
const record = (method, params) => fs.appendFileSync(recordFile, `${JSON.stringify({ method, cwd: params.cwd, mcpServers: params.mcpServers })}\n`);

const app = agent({ name: 'acceptance-mcp-agent' })
    .onConnect((connection) => {
        client = connection.client;
    })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: mode === 'http' ? { mcpCapabilities: { http: true, sse: false } } : {}, authMethods: [] }))
    .onRequest(methods.agent.session.new, ({ params }) => {
        record('session/new', params);
        sessions += 1;
        return { sessionId: `mcp-${process.pid}-${sessions}` };
    })
    .onRequest(methods.agent.session.prompt, async ({ params }) => {
        await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Received the MCP servers.' } } });
        return { stopReason: 'end_turn' };
    });

const connection = app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
await connection.closed;
