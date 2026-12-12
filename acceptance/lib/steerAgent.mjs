// A scripted ACP coding agent for the `ide-morning-steer` scenario (#943, #592).
// Raw newline-delimited JSON-RPC over stdio. No model, no account: everything
// on the IDE's side is the real product.
//   argv[2]: the log file (every request it gets, one line each).
//   argv[3]: `steer` advertises the ACP steering extension (`_session/steering`,
//            `InitializeResponse._meta.steering.supported`) as claude-agent-acp
//            0.117 does; anything else does not, so "Send now" must interrupt.
//   A prompt that starts with "long" streams a long turn (a read every 400 ms)
//   until it is cancelled, steered (it then answers the steered message and
//   ends) or 90 s pass. Any other prompt is answered at once.
//   session/fork copies the session; a prompt to a fork is a side question: it
//   reads a file, asks to edit one (the IDE must refuse) and streams an answer.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const log = process.argv[2] || path.join(process.cwd(), 'steer-agent.log');
const steering = process.argv[3] === 'steer';
const sessions = new Map();
const forks = new Set();
const running = new Map();
let next = 0;
let nextRequest = 5000;
const pending = new Map();
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const notify = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });
const text = (value) => ({ type: 'text', text: value });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const record = (line) => fs.appendFileSync(log, `${line}\n`);
const request = (method, params) => new Promise((resolve) => {
    const id = nextRequest++;
    pending.set(id, resolve);
    send({ id, method, params });
});
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'acceptEdits', name: 'Accept edits' }, { id: 'plan', name: 'Plan mode' }] };

async function longTurn(id, sid, prompt) {
    const turn = { cancelled: false, steered: [] };
    running.set(sid, turn);
    const files = ['backend/__init__.py', 'backend/routes.py', 'backend/models.py', 'backend/services.py', 'backend/utils.py', 'README.md'];
    notify(sid, { sessionUpdate: 'agent_message_chunk', content: text(`Starting: ${prompt.slice(0, 80)}. I will read the backend first.\n\n`) });
    for (let step = 0; step < 225 && !turn.cancelled; step += 1) {
        const file = files[step % files.length];
        const toolCallId = `read-${sid}-${step}`;
        notify(sid, { sessionUpdate: 'tool_call', toolCallId, title: `Read ${file}`, kind: 'read', status: 'in_progress' });
        await sleep(400);
        notify(sid, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
        // A tool boundary: a steered message is taken in here.
        const note = turn.steered.shift();
        if (note) {
            notify(sid, { sessionUpdate: 'agent_message_chunk', content: text(`\n\nNoted while working: "${note}". I will include it in this turn.\n\n`) });
            await sleep(600);
            notify(sid, { sessionUpdate: 'agent_message_chunk', content: text('Done with the refactor and with your note.') });
            break;
        }
    }
    running.delete(sid);
    record(`turn-end ${sid} ${turn.cancelled ? 'cancelled' : 'end_turn'}`);
    send({ id, result: { stopReason: turn.cancelled ? 'cancelled' : 'end_turn' } });
}

async function sideQuestion(id, sid, prompt) {
    record(`side-prompt ${sid} ${JSON.stringify(prompt)}`);
    notify(sid, { sessionUpdate: 'tool_call', toolCallId: `side-read-${sid}`, title: 'Read backend/__init__.py', kind: 'read', status: 'completed' });
    await sleep(500);
    const answer = await request('session/request_permission', {
        sessionId: sid,
        toolCall: { toolCallId: `side-edit-${sid}`, title: 'Edit backend/__init__.py', kind: 'edit' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
    });
    record(`side-permission ${sid} ${JSON.stringify(answer?.outcome ?? answer)}`);
    const words = 'The most complex function is `route_request` in `backend/__init__.py`: twelve `if` branches, cyclomatic complexity 13, over the limit of 10. A dictionary from value to result would bring it down to 1. Nothing was changed: this copy of the chat is read-only.'.split(' ');
    for (const word of words) {
        notify(sid, { sessionUpdate: 'agent_message_chunk', content: text(`${word} `) });
        await sleep(60);
    }
    send({ id, result: { stopReason: 'end_turn' } });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method, params } = message;
    if (method === undefined && pending.has(id)) {
        pending.get(id)(message.result ?? message.error);
        pending.delete(id);
        return;
    }
    if (method) {
        const first = params?.prompt?.[0];
        record(`${method} ${params?.sessionId ?? ''} ${first?.type === 'text' ? JSON.stringify(first.text.slice(0, 200)) : ''}`.trim());
    }
    if (method === 'initialize') {
        send({ id, result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, close: {} } },
            authMethods: [],
            ...(steering ? { _meta: { steering: { supported: true } } } : {}),
        } });
    } else if (method === 'session/new') {
        const sessionId = `steer-${process.pid}-${++next}`;
        sessions.set(sessionId, params.cwd);
        send({ id, result: { sessionId, modes } });
    } else if (method === 'session/load') {
        send({ id, result: { modes } });
    } else if (method === 'session/fork') {
        const sessionId = `fork-${process.pid}-${++next}`;
        forks.add(sessionId);
        send({ id, result: { sessionId, modes } });
    } else if (method === 'session/set_mode') {
        record(`mode ${params.sessionId} ${params.modeId}`);
        send({ id, result: {} });
    } else if (method === 'session/close') {
        forks.delete(params.sessionId);
        send({ id, result: {} });
    } else if (method === '_session/steering') {
        const turn = running.get(params.sessionId);
        if (!steering) {
            send({ id, error: { code: -32601, message: 'Method not found: _session/steering' } });
        } else if (!turn) {
            send({ id, result: { outcome: 'promptRequired', reason: 'noRunningTurn' } });
        } else {
            const first = params.prompt?.[0];
            turn.steered.push(first?.type === 'text' ? first.text : '');
            send({ id, result: { outcome: 'injected' } });
        }
    } else if (method === 'session/prompt') {
        const first = params.prompt?.[0];
        const prompt = first?.type === 'text' ? first.text : '';
        if (forks.has(params.sessionId)) {
            void sideQuestion(id, params.sessionId, prompt);
        } else if (/^long/i.test(prompt)) {
            void longTurn(id, params.sessionId, prompt);
        } else {
            notify(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(`Done: ${prompt.slice(0, 120)}`) });
            setTimeout(() => send({ id, result: { stopReason: 'end_turn' } }), 300);
        }
    } else if (method === 'session/cancel') {
        const turn = running.get(params.sessionId);
        if (turn) { turn.cancelled = true; }
    } else if (id !== undefined && method) {
        send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
});
