// A scripted ACP coding agent for the `ide-ai-ide-trends` scenario (epic #584).
// Raw newline-delimited JSON-RPC over stdio, so the unstable session updates
// (prompt suggestions, subagents, compaction) go out exactly as an adapter
// sends them. No model, no account: everything on the IDE's side is real.
//   session/new: writes a REVIEW.md in backend/ (the project's own review rules, #590).
//   turn 1: adds a branchy function to backend/__init__.py (metrics worse), announces
//           two subagents (one cancellable), compacts the context, reports usage with
//           15 % of the window left and suggests a next prompt (#586-#589).
//   turn 2: adds a one-line function (no complexity change) and withdraws nothing.
// A `session/cancel` for a child is appended to $SCRIPTED_AGENT_LOG.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const log = process.argv[2] || process.env.SCRIPTED_AGENT_LOG || path.join(process.cwd(), 'scripted-agent.log');
const folders = new Map();
let turn = 0;
let nextId = 1000;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const notify = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });
const text = (value) => ({ type: 'text', text: value });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const record = (line) => fs.appendFileSync(log, `${line}\n`);

async function prompt(id, params) {
    turn += 1;
    const sid = params.sessionId;
    const cwd = folders.get(sid) ?? process.cwd();
    const file = path.join(cwd, 'backend', '__init__.py');
    const toolCallId = `edit-${turn}`;
    notify(sid, { sessionUpdate: 'tool_call', toolCallId, title: 'Edit backend/__init__.py', kind: 'edit', status: 'in_progress', locations: [{ path: file }] });
    if (turn === 1) {
        const branches = Array.from({ length: 12 }, (_, i) => `    if value == ${i}:\n        return ${i}\n`).join('');
        fs.appendFileSync(file, `\n\ndef route_request(value):\n${branches}    return -1\n`);
        notify(sid, { sessionUpdate: 'subagent_update', sessionId: `${sid}-explore`, title: 'Explore the backend', state: { state: 'running' }, capabilities: { cancel: {} } });
        notify(sid, { sessionUpdate: 'subagent_update', sessionId: `${sid}-tests`, title: 'Write the tests', state: { state: 'requires_action' } });
        notify(`${sid}-explore`, { sessionUpdate: 'agent_message_chunk', content: text('CHILD TEXT THAT MUST NOT SHOW') });
        notify(sid, { sessionUpdate: 'compaction_update', compactionId: 'k1', status: 'in_progress' });
        notify(sid, { sessionUpdate: 'compaction_summary_chunk', compactionId: 'k1', content: text('Kept: the routing task, backend/__init__.py, the review rules in backend/REVIEW.md.') });
        notify(sid, { sessionUpdate: 'compaction_update', compactionId: 'k1', status: 'completed' });
        notify(sid, { sessionUpdate: 'usage_update', used: 170000, size: 200000 });
    } else {
        fs.appendFileSync(file, `\n\ndef scripted_turn_${turn}(value):\n    return value\n`);
        notify(sid, { sessionUpdate: 'subagent_update', sessionId: `${sid}-tests`, state: { state: 'idle', stopReason: 'end_turn' } });
    }
    notify(sid, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
    notify(sid, { sessionUpdate: 'agent_message_chunk', content: text(turn === 1 ? 'Added route_request to backend/__init__.py.' : `Added scripted_turn_${turn}.`) });
    if (turn === 1) {
        notify(sid, { sessionUpdate: 'prompt_suggestions_update', suggestions: [{ prompt: [text('Write unit tests for route_request in '), { type: 'resource_link', uri: `file://${file}`, name: '__init__.py' }] }] });
    }
    await sleep(200);
    send({ id, result: { stopReason: 'end_turn' } });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method, params } = message;
    if (method === 'initialize') {
        record(`initialize ${JSON.stringify(params.clientCapabilities)}`);
        send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    } else if (method === 'session/new') {
        const sessionId = `scripted-${process.pid}-${folders.size + 1}`;
        folders.set(sessionId, params.cwd);
        fs.mkdirSync(path.join(params.cwd, 'backend'), { recursive: true });
        fs.writeFileSync(path.join(params.cwd, 'backend', 'REVIEW.md'), '# Backend review rules\n\n- Keep every function under complexity 10.\n');
        send({ id, result: { sessionId } });
    } else if (method === 'session/prompt') {
        void prompt(id, params);
    } else if (method === 'session/cancel') {
        record(`cancel ${params.sessionId}`);
    } else if (id !== undefined && method) {
        send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
});
void nextId;
