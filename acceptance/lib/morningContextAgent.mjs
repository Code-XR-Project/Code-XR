// A scripted ACP coding agent for the `ide-morning-context` scenario (#944, #945).
// Raw newline-delimited JSON-RPC over stdio. No model, no account: everything
// on the IDE's side (custom agent consent, chat, composer, Changes review,
// context inspector) is the real product.
//   A message that asks to write or improve AGENTS.md: writes a long AGENTS.md
//   (over 5,000 estimated tokens, so the inspector flags it) at the project root
//   through an edit tool call, as a real agent does with its own tools.
//   Any other message: answers in one line.
//   Every turn reports the context window use (usage_update).
// Each prompt's text is appended to $SCRIPTED_AGENT_LOG (or argv[2]).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const log = process.argv[2] || process.env.SCRIPTED_AGENT_LOG || path.join(process.cwd(), 'scripted-agent.log');
const folders = new Map();
let turn = 0;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const notify = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });
const text = (value) => ({ type: 'text', text: value });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function agentsMd() {
    const sections = ['Project', 'Commands', 'Layout', 'Conventions', 'Hotspots', 'Testing', 'Reviews', 'Releases'];
    const body = sections.map((name, index) => `## ${name}\n\n${Array.from({ length: 30 }, (_, line) => `- Rule ${index + 1}.${line + 1}: keep the backend functions small, run the tests before saying a change is done, and read the module before editing it.`).join('\n')}\n`).join('\n');
    return `# AGENTS.md\n\nInstructions for AI coding agents working on the Code-XR demo lab.\n\n${body}`;
}

async function prompt(id, params) {
    turn += 1;
    const sid = params.sessionId;
    const cwd = folders.get(sid) ?? process.cwd();
    const message = (params.prompt ?? []).map((block) => block.text ?? '').join('\n');
    fs.appendFileSync(log, `${JSON.stringify({ turn, message })}\n`);
    if (/^(Write|Improve) AGENTS\.md/u.test(message)) {
        const file = path.join(cwd, 'AGENTS.md');
        notify(sid, { sessionUpdate: 'tool_call', toolCallId: `write-${turn}`, title: 'Write AGENTS.md', kind: 'edit', status: 'in_progress', locations: [{ path: file }] });
        fs.writeFileSync(file, agentsMd());
        notify(sid, { sessionUpdate: 'tool_call_update', toolCallId: `write-${turn}`, status: 'completed' });
        notify(sid, { sessionUpdate: 'agent_message_chunk', content: text('Wrote AGENTS.md from the Code-XR brief: project, commands, layout, conventions, hotspots and testing.') });
    } else {
        notify(sid, { sessionUpdate: 'agent_message_chunk', content: text('Read the attached files.') });
    }
    notify(sid, { sessionUpdate: 'usage_update', used: 42000 + turn * 9000, size: 200000 });
    await sleep(150);
    send({ id, result: { stopReason: 'end_turn' } });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method, params } = message;
    if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    } else if (method === 'session/new') {
        const sessionId = `morning-${process.pid}-${folders.size + 1}`;
        folders.set(sessionId, params.cwd);
        fs.appendFileSync(log, `${JSON.stringify({ mcpServers: (params.mcpServers ?? []).map((server) => server.name) })}\n`);
        send({ id, result: { sessionId } });
    } else if (method === 'session/prompt') {
        void prompt(id, params);
    } else if (method === 'session/cancel') {
        // nothing runs long enough to cancel
    } else if (id !== undefined && method) {
        send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
});
