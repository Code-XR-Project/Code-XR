// A scripted ACP coding agent for the `ide-morning-scene-notes` scenario (#591).
// Raw newline-delimited JSON-RPC over stdio. No model, no account: it writes
// every `session/prompt` it receives (the content blocks, as JSON) to the log
// file given as its first argument, and answers with a one-line message, so
// the scenario reads exactly what the IDE sent the agent.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const log = process.argv[2] || path.join(process.cwd(), 'scene-notes-agent.log');
let sessions = 0;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method, params } = message;
    if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { embeddedContext: true } }, authMethods: [] } });
    } else if (method === 'session/new') {
        sessions += 1;
        send({ id, result: { sessionId: `scene-notes-${process.pid}-${sessions}` } });
    } else if (method === 'session/prompt') {
        fs.appendFileSync(log, `${JSON.stringify(params.prompt)}\n`);
        const notes = (params.prompt || []).filter((block) => block.type === 'text' && /pinned on the Code-XR scene/.test(block.text || '')).length;
        send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: notes ? 'Got the scene notes; I will look at those nodes.' : 'No scene notes in this message.' } } } });
        setTimeout(() => send({ id, result: { stopReason: 'end_turn' } }), 150);
    } else if (method === 'session/cancel') {
        // nothing running
    } else if (id !== undefined && method) {
        send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
});
