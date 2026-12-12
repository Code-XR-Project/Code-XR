// A scripted ACP coding agent for the `ide-morning-local-preview` scenario (#949).
// Raw newline-delimited JSON-RPC over stdio. No model, no account: it accepts
// images, writes every `session/prompt` it receives (the content blocks, as JSON;
// image data cut to its length) to the log file given as its first argument,
// and answers with a one-line message.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const log = process.argv[2] || path.join(process.cwd(), 'preview-pick-agent.log');
let sessions = 0;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method, params } = message;
    if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { embeddedContext: true, image: true } }, authMethods: [] } });
    } else if (method === 'session/new') {
        sessions += 1;
        send({ id, result: { sessionId: `preview-pick-${process.pid}-${sessions}` } });
    } else if (method === 'session/prompt') {
        const blocks = (params.prompt || []).map((block) => (block.type === 'image' ? { type: 'image', mimeType: block.mimeType, bytes: Buffer.from(block.data || '', 'base64').length } : block));
        fs.appendFileSync(log, `${JSON.stringify(blocks)}\n`);
        const picked = blocks.some((block) => block.type === 'text' && /picked in the running page/.test(block.text || ''));
        send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: picked ? 'Got the picked element; I will fix that button.' : 'No picked element in this message.' } } } });
        setTimeout(() => send({ id, result: { stopReason: 'end_turn' } }), 150);
    } else if (method === 'session/cancel') {
        // nothing running
    } else if (id !== undefined && method) {
        send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
});
