const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const out = path.resolve(__dirname, '..', '..', 'out', 'core');
const { TerminalChats } = require(path.join(out, 'server', 'analysis', 'terminalChats.js'));
const { AgentVoiceMailbox } = require(path.join(out, 'voice', 'agentVoiceMailbox.js'));
const { parentsFromListing, processAncestors, ancestorsOf, isInForeground } = require(path.join(out, 'host', 'processTree.js'));

/** #1224: what is said in the scene is typed in the terminal where Claude Code runs, and its answer comes back. */

const ROOT = '/work/demo';
const SESSION = 'aaaaaaaa-0000-4000-8000-000000000001';

/** A home with one `claude` (this test's own pid, which is alive) in the terminal 501. */
function setup(t, options = {}) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-terminal-'));
    const configDir = path.join(home, 'claude');
    const transcript = path.join(configDir, 'projects', 'demo', `${SESSION}.jsonl`);
    fs.mkdirSync(path.join(configDir, 'sessions'), { recursive: true });
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    const status = (value, more = {}) => fs.writeFileSync(path.join(configDir, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SESSION, cwd: ROOT, kind: 'interactive', status: value, ...more }));
    let line = 0;
    const write = (entry) => fs.appendFileSync(transcript, `${JSON.stringify({ uuid: `m${line += 1}`, timestamp: new Date().toISOString(), ...entry })}\n`);
    const person = (text) => write({ type: 'user', message: { role: 'user', content: text } });
    const agent = (text, stop) => write({ type: 'assistant', message: { stop_reason: stop, content: [{ type: 'text', text }] } });
    const typed = [];
    let onEnter = () => undefined;
    const terminal = (pid) => ({ pid, send: (text, enter) => { typed.push([pid, text, enter]); if (enter) { onEnter(); } } });
    const mailbox = new AgentVoiceMailbox(path.join(home, 'voice'));
    const state = { foreground: true, terminals: [terminal(501), terminal(777)] };
    const chats = new TerminalChats({
        configDir, mailbox, pollMs: 10, takenMs: 300, terminals: async () => state.terminals, ancestors: async () => [501, 400], inForeground: async () => state.foreground, ...options,
    });
    t.after(async () => { await chats.stop(); fs.rmSync(home, { recursive: true, force: true }); });
    return { chats, mailbox, status, person, agent, typed, terminal, state, home, whenEntered: (action) => { onEnter = action; }, listeners: () => mailbox.listeners(ROOT) };
}

test('a sentence is typed in its terminal, and what Claude writes comes back message by message', async (t) => {
    const it = setup(t);
    it.status('idle');
    it.person('An older prompt');
    it.agent('An older answer.', 'end_turn');
    await it.chats.settle();
    assert.deepEqual((await it.listeners()).map(({ id, kind, label }) => [id, kind, label]), [[SESSION, 'claude-code', 'Claude Code \u00b7 demo']]);

    it.whenEntered(() => {
        it.status('busy');
        it.person('why is the parser so complex?');
        it.agent('I will read it.', 'tool_use');
        it.agent('Because of its states.', 'end_turn');
        it.status('idle');
    });
    // `!` would run a command in Claude Code.
    const posted = await it.mailbox.post(ROOT, SESSION, '! why is the\nparser so complex?', 'en');
    await it.chats.settle();
    assert.deepEqual(it.typed, [[501, 'why is the parser so complex?', false], [501, '', true]]);
    const reply = await it.mailbox.lastReply(SESSION, 0);
    assert.equal(reply.text, 'Because of its states.');
    assert.equal(reply.utteranceId, posted.utterance.id);
});

test('nothing is typed while it works or asks something: a sentence would answer the question', async (t) => {
    const it = setup(t);
    it.status('waiting');
    await it.chats.settle();
    await it.mailbox.post(ROOT, SESSION, 'yes', 'en');
    await it.chats.settle();
    assert.deepEqual(it.typed, []);
    it.whenEntered(() => { it.person('yes'); it.agent('Good.', 'end_turn'); });
    it.status('idle');
    await it.chats.settle();
    assert.equal((await it.mailbox.lastReply(SESSION, 0)).text, 'Good.');
});

test('a terminal that does not send it says so', async (t) => {
    const it = setup(t);
    it.status('idle');
    await it.chats.settle();
    await it.mailbox.post(ROOT, SESSION, 'hello', 'en');
    await it.chats.settle();
    assert.match((await it.mailbox.lastReply(SESSION, 0)).text, /did not take it: the terminal did not send it/);
});

test('in Spanish it says so in Spanish', async (t) => {
    const it = setup(t);
    it.status('idle');
    await it.chats.settle();
    await it.mailbox.post(ROOT, SESSION, 'hola', 'es');
    await it.chats.settle();
    assert.equal((await it.mailbox.lastReply(SESSION, 0)).text, 'El chat no lo ha recibido: la terminal no lo ha enviado. Mira lo que muestra.');
});

test('sent after what the person had half-written, its answer comes back', async (t) => {
    const it = setup(t);
    it.status('idle');
    await it.chats.settle();
    it.whenEntered(() => { it.person('borrador a medias hola tres'); it.agent('Hola.', 'end_turn'); });
    await it.mailbox.post(ROOT, SESSION, 'hola tres', 'es');
    await it.chats.settle();
    assert.equal((await it.mailbox.lastReply(SESSION, 0)).text, 'Hola.');
});

test('without a sure match there is no chat', async (t) => {
    const it = setup(t);
    const offered = async () => { await it.chats.settle(); return (await it.listeners()).length; };
    it.status('idle', { kind: 'print' });
    assert.equal(await offered(), 0, 'claude -p');
    it.status(undefined);
    assert.equal(await offered(), 0, 'a Claude Code that does not say what it is doing');
    it.status('idle');
    it.state.terminals = [it.terminal(777)];
    assert.equal(await offered(), 0, 'it runs outside these terminals');
    it.state.terminals = [it.terminal(501), it.terminal(400)];
    assert.equal(await offered(), 0, 'one terminal inside another');
    it.state.terminals = [it.terminal(501)];
    assert.equal(await offered(), 1);
});

test('a chat the plugin listens for is left to the plugin', async (t) => {
    const it = setup(t);
    it.status('idle');
    // The parent of this test is alive and is not this process.
    const file = path.join(it.home, 'voice', 'listeners', `${SESSION}.json`);
    await it.mailbox.announce({ id: SESSION, kind: 'claude-code', label: 'Plugin', root: ROOT });
    const own = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...own, pid: process.ppid }));
    await it.chats.settle();
    await it.chats.stop();
    assert.deepEqual((await it.listeners()).map(({ label }) => label), ['Plugin']);
});

test('the ancestors of a process, also from the one listing Windows gives', async () => {
    assert.deepEqual(processAncestors(30, 8, (pid) => parentsFromListing('30 20\r\n20 10\r\n10 0\r\n').get(pid) ?? null), [20, 10]);
    if (process.platform !== 'win32') {
        assert.ok((await ancestorsOf(process.pid)).includes(process.ppid));
    }
});

test('put aside between the words and Enter: Enter is not pressed', async (t) => {
    let asked = 0;
    // Offered, looked at again before the words, and gone before Enter.
    const it = setup(t, { inForeground: async () => (asked += 1) < 4 });
    it.status('idle');
    await it.chats.settle();
    await it.mailbox.post(ROOT, SESSION, 'hello', 'en');
    await it.chats.settle();
    assert.deepEqual(it.typed, [[501, 'hello', false]]);
    assert.match((await it.mailbox.lastReply(SESSION, 0)).text, /showing something else/);
});

test('suspended with Ctrl+Z in a real terminal it is not offered, and the shell receives nothing', { skip: process.platform === 'win32' && 'Windows does not suspend' }, async (t) => {
    const pty = require('node-pty');
    const it = setup(t, { inForeground: isInForeground, ancestors: ancestorsOf });
    const shell = pty.spawn('bash', ['--norc', '-i'], { cwd: it.home, cols: 80, rows: 24, env: { ...process.env, PS1: '$ ' } });
    t.after(() => shell.kill('SIGKILL'));
    let screen = '';
    shell.onData((data) => { screen += data; });
    const until = async (check, what) => {
        for (let i = 0; i < 200; i += 1) {
            if (await check()) { return; }
            await new Promise((resolve) => { setTimeout(resolve, 25); });
        }
        assert.fail(`${what}: ${screen}`);
    };
    const typed = [];
    it.state.terminals = [{ pid: shell.pid, send: (text, enter) => { typed.push(text); shell.write(enter ? '\r' : text); } }];

    // It stands for Claude Code: a program that holds the terminal.
    shell.write("sh -c 'echo $$ > pid; exec sleep 60'\r");
    const pidFile = path.join(it.home, 'pid');
    await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim(), 'started');
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    it.status('idle', { pid });
    const offered = async () => { await it.chats.settle(); return (await it.listeners()).length === 1; };
    await until(offered, 'offered while it holds the terminal');

    shell.write('\x1a');
    await until(async () => !await isInForeground(pid), 'suspended');
    process.kill(pid, 0);
    // Said just before the scene knew.
    await it.mailbox.post(ROOT, SESSION, 'touch ran', 'en');
    await it.chats.settle();
    assert.equal((await it.listeners()).length, 0);
    assert.deepEqual(typed, []);

    shell.write('fg\r');
    await until(offered, 'offered again');
    process.kill(pid, 'SIGKILL');
    assert.equal(fs.existsSync(path.join(it.home, 'ran')), false);
});
