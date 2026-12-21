// A scripted ACP coding agent for the `ide-morning-automations` scenario (#950).
// Raw newline-delimited JSON-RPC over stdio. Each prompt is appended to the log
// file (argv[2]) and answered with a short review that quotes the prompt's first
// line, so the scenario can check what the automation sent. No model, no account.
import fs from 'node:fs';
import readline from 'node:readline';

const log = process.argv[2];
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const notify = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });
const text = (value) => ({ type: 'text', text: value });
let sessions = 0;

function promptText(params) {
    return (params.prompt ?? []).map((block) => (block.type === 'text' ? block.text : '')).join('');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method, params } = message;
    if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    } else if (method === 'session/new') {
        sessions += 1;
        send({ id, result: { sessionId: `automation-agent-${process.pid}-${sessions}` } });
    } else if (method === 'session/prompt') {
        const body = promptText(params);
        if (log) { fs.appendFileSync(log, `${JSON.stringify({ sessionId: params.sessionId, prompt: body })}\n`); }
        const first = body.split('\n')[0];
        notify(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(`Reviewed. ${first}\n\nThe new function has many branches on one value: a lookup table would bring its complexity down to 1. I have not edited any file.`) });
        setTimeout(() => send({ id, result: { stopReason: 'end_turn' } }), 300);
    } else if (method === 'session/cancel') {
        // Nothing runs long enough to cancel.
    } else if (id !== undefined && method) {
        send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
});
