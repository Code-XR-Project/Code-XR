// A scripted ACP coding agent for the `ide-overnight-metric-delta` scenario
// (#513), saved in the IDE as a custom agent (Agents > Add agent: a command
// and its arguments). Over stdio it answers initialize, session/new and
// session/prompt like any ACP agent; each prompt edits one file of the
// session's folder (adds a function with branches to backend/__init__.py,
// so the file's metrics change), reports the edit as a tool call and ends
// the turn. No model, no account: the IDE's side of the turn is all real.
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream } from '@agentclientprotocol/sdk';

const folders = new Map();
let client = null;
let turn = 0;

const app = agent({ name: 'acceptance-scripted-agent' })
    .onConnect((connection) => {
        client = connection.client;
    })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }))
    .onRequest(methods.agent.session.new, ({ params }) => {
        const sessionId = `scripted-${process.pid}-${folders.size + 1}`;
        folders.set(sessionId, params.cwd);
        return { sessionId };
    })
    .onRequest(methods.agent.session.prompt, async ({ params }) => {
        turn += 1;
        const cwd = folders.get(params.sessionId) ?? process.cwd();
        const file = path.join(cwd, 'backend', '__init__.py');
        const update = (body) => client.notify(methods.client.session.update, { sessionId: params.sessionId, update: body });
        const toolCallId = `edit-${turn}`;
        await update({ sessionUpdate: 'tool_call', toolCallId, title: 'Edit backend/__init__.py', kind: 'edit', status: 'in_progress', locations: [{ path: file }] });
        const branches = Array.from({ length: turn + 2 }, (_, i) => `    if value == ${i}:\n        return ${i}\n`).join('');
        fs.appendFileSync(file, `\n\ndef scripted_turn_${turn}(value):\n${branches}    return -1\n`);
        await update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
        await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Added scripted_turn_${turn} to backend/__init__.py.` } });
        return { stopReason: 'end_turn' };
    });

const connection = app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
await connection.closed;
