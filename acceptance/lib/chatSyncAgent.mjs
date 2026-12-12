// A scripted stand-in for Claude Code's ACP adapter, for the `ide-morning-chat-sync`
// scenario (#953). Installed as the IDE's Claude Code preset package, it keeps its
// sessions the way Claude Code does: one JSONL file per session in
// `$CLAUDE_CONFIG_DIR/projects/<cwd with every non-alphanumeric as ->/<id>.jsonl`,
// so the IDE's watcher sees real timestamps move and a "terminal" (the scenario)
// can append to a session outside the IDE. Raw newline-delimited JSON-RPC, no model.
//   initialize: loadSession + sessionCapabilities.list (as claude-agent-acp 0.117).
//   session/list: the folder's files; title = first prompt, updatedAt = file mtime.
//   session/load: replays the file's messages.
//   session/new + session/prompt: writes the session's file (first prompt creates it).
//   --cli --resume <id>: what "Continue in Claude Code" runs; prints the session and waits.
// Remote Control (#984-#987), as claude-agent-acp 0.117.1 serves it:
//   `/remote-control` is listed in available_commands_update and answered by the adapter
//   (no model turn, nothing written to the session file). A session opened with
//   `_meta.claudeCode.options.settings.remoteControlAtStartup` (or SCRIPTED_RC_AUTO=1, a
//   rollout) connects by itself REMOTE_CONTROL_CONNECT_MS after it opens, sends the
//   "Remote Control connected" notice, and until then refuses `/remote-control` with the
//   adapter's own in-flight error (adapter-command.js, connectAtStartup).
//   A file `scripted-rc-fail` next to the projects folder (the IDE passes the agent only some
//   variables, CLAUDE_CONFIG_DIR among them) makes `/remote-control` answer "Could not start
//   Remote Control: <its text>", as for a person signed in with an API key.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

export const encodeProjectDir = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');
export const projectsDir = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const remoteControlFailure = () => {
    try {
        return fs.readFileSync(path.join(projectsDir(), '..', 'scripted-rc-fail'), 'utf8').trim() || null;
    } catch {
        return null;
    }
};
export const sessionFile = (cwd, id) => path.join(projectsDir(), encodeProjectDir(cwd), `${id}.jsonl`);

/** Appends one exchange to a session file (the IDE's turn, or the "terminal" outside it). */
export function appendExchange(file, cwd, id, prompt, answer) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const at = new Date().toISOString();
    fs.appendFileSync(file, `${JSON.stringify({ type: 'user', sessionId: id, cwd, text: prompt, timestamp: at })}\n${JSON.stringify({ type: 'assistant', sessionId: id, cwd, text: answer, timestamp: at })}\n`);
}

function readSession(file) {
    try {
        return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    } catch {
        return [];
    }
}

export const REMOTE_CONTROL_CONNECT_MS = 1500;
const IN_FLIGHT = 'Invalid request: Remote Control is already being changed. Try again in a moment.';

function serve() {
    const cwds = new Map();
    const connecting = new Set();
    const remoteUrl = (sid) => `https://claude.ai/code/session_01Scripted${sid.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`;
    const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    const notify = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });
    const text = (value) => ({ type: 'text', text: value });
    const opened = (sid, meta) => {
        setTimeout(() => notify(sid, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Compact' }, { name: 'remote-control', description: 'Continue this session from claude.ai/code or the Claude mobile app; `off` disconnects', input: { hint: '[session name | off]' } }] }), 20);
        if (meta?.claudeCode?.options?.settings?.remoteControlAtStartup === true || process.env.SCRIPTED_RC_AUTO === '1') {
            connecting.add(sid);
            setTimeout(() => {
                connecting.delete(sid);
                notify(sid, { sessionUpdate: 'notice', severity: 'info', title: 'Remote Control connected', description: `Continue this session from claude.ai/code or the Claude mobile app: ${remoteUrl(sid)}\nRun /remote-control off to disconnect.` });
            }, REMOTE_CONTROL_CONNECT_MS);
        }
    };
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        const { id, method, params } = message;
        if (method === 'initialize') {
            send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} }, promptCapabilities: { image: false, embeddedContext: true } }, agentInfo: { name: 'scripted-claude', title: 'Claude Agent (scripted)', version: '0.117.1' }, authMethods: [] } });
        } else if (method === 'session/new') {
            const sessionId = crypto.randomUUID();
            cwds.set(sessionId, params.cwd);
            send({ id, result: { sessionId } });
            opened(sessionId, params._meta);
        } else if (method === 'session/list') {
            const dir = path.join(projectsDir(), encodeProjectDir(params.cwd));
            let names = [];
            try { names = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')); } catch { names = []; }
            const sessions = names.map((name) => {
                const file = path.join(dir, name);
                const lines = readSession(file);
                return { sessionId: name.slice(0, -6), cwd: lines[0]?.cwd ?? params.cwd, title: lines.find((entry) => entry.type === 'user')?.text ?? 'Session', updatedAt: fs.statSync(file).mtime.toISOString() };
            });
            send({ id, result: { sessions } });
        } else if (method === 'session/load') {
            cwds.set(params.sessionId, params.cwd);
            for (const entry of readSession(sessionFile(params.cwd, params.sessionId))) {
                notify(params.sessionId, { sessionUpdate: entry.type === 'user' ? 'user_message_chunk' : 'agent_message_chunk', content: text(entry.text) });
            }
            send({ id, result: {} });
            opened(params.sessionId, params._meta);
        } else if (method === 'session/prompt') {
            const sid = params.sessionId;
            const cwd = cwds.get(sid) ?? process.cwd();
            // The person's words are the first block; the IDE adds its context blocks after it.
            const prompt = String((params.prompt ?? []).find((block) => block.type === 'text')?.text ?? '').trim();
            if (/^\/remote-control(?:\s|$)/.test(prompt)) {
                if (connecting.has(sid)) {
                    send({ id, error: { code: -32600, message: IN_FLIGHT } });
                    return;
                }
                const off = /\boff$/.test(prompt);
                const failure = remoteControlFailure();
                if (!off && failure) {
                    // A person signed in with an API key: Remote Control cannot start.
                    notify(sid, { sessionUpdate: 'agent_message_chunk', content: text(`Could not start Remote Control: ${failure}`) });
                    setTimeout(() => send({ id, result: { stopReason: 'end_turn' } }), 50);
                    return;
                }
                notify(sid, { sessionUpdate: 'agent_message_chunk', content: text(off ? 'Remote Control is off. Run /remote-control to reconnect.' : `Remote Control is active. Continue this session from claude.ai/code or the Claude mobile app:\n\n${remoteUrl(sid)}\n\nRun /remote-control off to disconnect.`) });
                setTimeout(() => send({ id, result: { stopReason: 'end_turn' } }), 50);
                return;
            }
            const answer = `Answered in Code-XR: ${prompt.slice(0, 80)}`;
            appendExchange(sessionFile(cwd, sid), cwd, sid, prompt, answer);
            notify(sid, { sessionUpdate: 'agent_message_chunk', content: text(answer) });
            setTimeout(() => send({ id, result: { stopReason: 'end_turn' } }), 150);
        } else if (method === 'session/cancel' || id === undefined) {
            // Notifications need no answer.
        } else {
            send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
        }
    });
}

const cli = process.argv.indexOf('--cli');
if (cli >= 0) {
    // "Continue in Claude Code": `claude-agent-acp --cli --resume <id>`, as the real adapter runs the Claude CLI.
    const args = process.argv.slice(cli + 1);
    process.stdout.write(`Scripted Claude CLI: claude ${args.join(' ')}\nResuming session ${args[args.indexOf('--resume') + 1] ?? '?'} in ${process.cwd()}\n`);
    setInterval(() => undefined, 60_000);
} else if (process.argv[1] && fs.realpathSync(process.argv[1]).endsWith(path.join('claude-agent-acp', 'index.js'))) {
    serve();
}
