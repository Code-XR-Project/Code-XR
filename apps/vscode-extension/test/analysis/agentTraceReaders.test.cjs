'use strict';

/** Reading the agents' chats when they are many, very long, cut or half written (#1265, #1266, #1267). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const core = (...parts) => require(path.resolve(__dirname, '..', '..', 'out', 'core', ...parts));
const { JsonlFileAgentTraceSource, PushAgentTraceSource, claudeSubagentTranscripts, discoverClaudeCodeSessions, discoverCodexSessions, listAgentTraceSources, agentTraceSourcesWith } = core('agent-flow', 'agentTraceSources.js');
const { ClaudeCodeTranscriptParser } = core('agent-flow', 'claudeCodeTranscript.js');
const { AgentFlowService } = core('agent-flow', 'agentFlowService.js');
const { JsonlTail } = core('agent-flow', 'jsonlTail.js');

function fixture(t) {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-readers-')));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const line = (entry) => `${JSON.stringify(entry)}\n`;
    let clock = Date.now() / 1000 - 10_000;
    /** Each file is newer than the one before. */
    const write = (file, text) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
        clock += 1;
        fs.utimesSync(file, clock, clock);
        return file;
    };
    const claude = (cwd, name, text = 'Fix it') => write(path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${name}.jsonl`), line({ type: 'user', uuid: 'u', cwd, timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'user', content: text } }));
    const codex = (cwd, name, instructions = '') => write(path.join(home, '.codex', 'sessions', '2026', '12', '01', `rollout-${name}.jsonl`), line({ timestamp: '2026-12-01T10:00:00.000Z', type: 'session_meta', payload: { id: name, instructions, cwd } }));
    return { home, line, write, claude, codex, options: { home, codexHome: path.join(home, '.codex') }, root: path.join(home, 'work', 'shop') };
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Bytes that `fn` reads from files. */
function bytesRead(fn) {
    const { readSync } = fs;
    let bytes = 0;
    fs.readSync = (...args) => { const read = readSync(...args); bytes += read; return read; };
    try { fn(); } finally { fs.readSync = readSync; }
    return bytes;
}

test('#1265 newer chats of a sibling folder hide none of the project\'s, in Claude Code or in Codex', (t) => {
    const { root, options, claude, codex } = fixture(t);
    claude(root, 'mine', 'Mine');
    codex(root, 'mine');
    for (let i = 0; i < 40; i += 1) { claude(`${root}-old`, `other-${i}`); }
    for (let i = 0; i < 240; i += 1) { codex(`${root}-old`, `other-${i}`); }
    assert.deepEqual(discoverClaudeCodeSessions(root, options).map((source) => source.label()), ['Mine']);
    assert.deepEqual(discoverCodexSessions(root, options).map((source) => source.id), ['codex:rollout-mine']);
    assert.equal(discoverClaudeCodeSessions(`${root}-old`, options).length, 25, 'the sibling still has its own, newest ones');
    assert.equal(discoverClaudeCodeSessions(`${root}-old`, options)[0].id, 'claude-code:other-39');
});

test('a chat followed before its first prompt takes its name from it', (t) => {
    const { root, options, line, write } = fixture(t);
    const file = path.join(options.home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), 'new.jsonl');
    const start = line({ type: 'system', subtype: 'local_command', content: '<command-name>/code-xr</command-name>', cwd: root, timestamp: '2026-12-01T10:00:00.000Z' });
    write(file, start);
    const [source] = discoverClaudeCodeSessions(root, options);
    assert.equal(source.label(), 'Claude Code session');
    const said = (uuid, content) => line({ type: 'user', uuid, cwd: root, timestamp: '2026-12-01T10:00:01.000Z', message: { role: 'user', content } });
    const cleared = said('c', '<command-name>/clear</command-name>\n<command-message>clear</command-message>');
    write(file, start + cleared);
    assert.equal(source.label(), '/clear');
    write(file, start + cleared + said('u', 'Fix the login'));
    assert.equal(source.label(), 'Fix the login');
});

test('#1371 a project opened through a link has its chats, and their files are its buildings', (t) => {
    const { home, root, options, line, claude, codex } = fixture(t);
    fs.mkdirSync(root, { recursive: true });
    const link = path.join(home, 'link');
    fs.symlinkSync(root, link, 'junction');
    const file = claude(root, 'mine', 'Mine');
    const target = path.join(root, 'src', 'a.ts');
    fs.appendFileSync(file, line({ type: 'assistant', cwd: root, timestamp: '2026-12-01T10:00:01.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: target } }] } }));
    codex(root, 'mine');
    assert.deepEqual(listAgentTraceSources(link, options).map((source) => source.id).sort(), ['claude-code:mine', 'codex:rollout-mine']);
    const service = new AgentFlowService({ root: link, staticRoot: home, discovery: options });
    t.after(() => service.dispose());
    service.open('claude-code:mine');
    assert.deepEqual(service.rebuildNow().files.map((entry) => entry.path), ['src/a.ts']);
});

test('#1380 what Codex 0.180 writes: skills and notices are no prompts, MCP calls have a namespace, a sub-agent is no chat', (t) => {
    const { root, options, line, write, home } = fixture(t);
    const entry = (type, payload) => line({ timestamp: '2026-12-25T11:43:44.000Z', type, payload });
    const said = (kind, text) => entry('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }], internal_chat_message_metadata_passthrough: { content_item_kinds: [kind] } });
    const folder = path.join(home, '.codex', 'sessions', '2026', '12', '25');
    const text = entry('session_meta', { id: 'main', cwd: root, source: 'exec', thread_source: 'user' })
        + said('environments.environment_context', '<environment_context>x</environment_context>')
        + said('user.text', '$code-xr')
        + said('skills.selected_skill_instructions', '<skill>\n<name>code-xr</name>\n</skill>')
        + entry('response_item', { type: 'function_call', id: 'fc', call_id: 'c1', name: 'open_scene', namespace: 'mcp__code_xr', arguments: '{}' })
        + entry('event_msg', { type: 'item_completed', item: { type: 'McpToolCall', id: 'c1', server: 'code-xr', tool: 'open_scene', arguments: {}, status: 'completed' } })
        + entry('response_item', { type: 'function_call_output', call_id: 'c1', output: 'Wall time: 0.1 seconds\nOutput:\nopened' })
        + entry('response_item', { type: 'function_call', call_id: 'c2', name: 'exec_command', arguments: JSON.stringify({ cmd: "cd src && apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: n.ts\n+x\n*** End Patch\nEOF" }) })
        + said('multi_agent.subagent_notification', '<subagent_notification>{}</subagent_notification>')
        + entry('event_msg', { type: 'task_complete' });
    write(path.join(folder, 'rollout-main.jsonl'), text);
    write(path.join(folder, 'rollout-helper.jsonl'), entry('session_meta', { id: 'helper', cwd: root, source: { subagent: { thread_spawn: { parent_thread_id: 'main' } } }, thread_source: 'subagent' }) + said('user.text', 'look at b.py'));
    for (let i = 0; i < 2; i += 1) { assert.deepEqual(discoverCodexSessions(root, options).map((source) => source.id), ['codex:rollout-main']); }
    const service = new AgentFlowService({ root, staticRoot: home, discovery: options });
    t.after(() => service.dispose());
    service.open('codex:rollout-main');
    const { turns, steps, mcpServers, files } = service.rebuildNow();
    assert.deepEqual(turns.map((turn) => turn.prompt), ['$code-xr']);
    assert.deepEqual(steps.map((step) => step.kind), ['mcp', 'write']);
    assert.deepEqual(mcpServers.map((server) => [server.name, server.calls]), [['code_xr', 1]]);
    assert.deepEqual(files.map((file) => file.path), ['src/n.ts']);
});

test('#1366 an old chat is not listed, but it opens when it is asked for by its id: it was resumed', (t) => {
    const { root, options, claude } = fixture(t);
    claude(root, 'old', 'Old');
    claude(`${root}-old`, 'sibling');
    for (let i = 0; i < 30; i += 1) { claude(root, `new-${i}`); }
    const listed = listAgentTraceSources(root, options).length;
    const asked = (id) => agentTraceSourcesWith(root, id, options);
    assert.equal(asked('claude-code:old').length, listed + 1);
    assert.equal(asked('claude-code:old').at(-1).label(), 'Old');
    for (const id of ['claude-code:new-29', 'claude-code:sibling', 'claude-code:none', 'claude-code:../x', 'codex:old', '']) {
        assert.equal(asked(id).length, listed, id);
    }
    const service = new AgentFlowService({ root, staticRoot: options.home, discovery: options });
    t.after(() => service.dispose());
    assert.equal(service.open('claude-code:old').sourceId, 'claude-code:old');
});

test('#1267 listing again reads nothing, however many chats there are', (t) => {
    const { root, options, claude, codex } = fixture(t);
    for (let i = 0; i < 25; i += 1) { claude(root, `mine-${i}`); }
    for (let i = 0; i < 300; i += 1) { codex(path.join(root, '..', `p${i}`), String(i)); }
    const list = () => { discoverClaudeCodeSessions(root, options); discoverCodexSessions(root, options); };
    assert.ok(bytesRead(list) > 0);
    assert.equal(bytesRead(list), 0);
});

test('#1266 a Codex chat whose first line is long is in the first list', (t) => {
    const { root, options, codex } = fixture(t);
    codex(root, 'long', 'x'.repeat(200 * 1024));
    assert.equal(discoverCodexSessions(root, options).length, 1);
});

test('#1266 a long transcript is read in parts, none lost, with characters and lines cut anywhere', (t) => {
    const { home, write } = fixture(t);
    const lines = Array.from({ length: 50 }, (_, i) => `${i} línea ñ \u{1F3D9}`);
    const tail = new JsonlTail(write(path.join(home, 'long.jsonl'), `${lines.join('\n')}\n`), { pushLine: (text) => [text] });
    const read = [];
    let parts = 0;
    do { read.push(...tail.read(7)); parts += 1; } while (tail.hasMore);
    assert.deepEqual(read, lines);
    assert.ok(parts > 50);
    assert.deepEqual([tail.read(7), tail.hasMore], [[], false]);
});

test('#1266 the chat panel gets the end of a long chat at once; a line longer than a part is read whole, or skipped when cut', (t) => {
    const { home, line, write } = fixture(t);
    const file = write(path.join(home, 'chat.jsonl'), Array.from({ length: 3000 }, (_, i) => line({ i, text: 'x'.repeat(700) })).join(''));
    const got = [];
    const source = new JsonlFileAgentTraceSource({ id: 'x', kind: 'claude-code', agent: 'Claude Code', file, title: '', createParser: () => null, createChatReader: () => ({ pushLine: (text) => (text ? [JSON.parse(text).i] : []) }) });
    source.followMessages((messages) => got.push(messages))();
    assert.deepEqual([got.length, got[0].at(-1)], [1, 2999]);
    const parts = (text, last) => {
        const tail = new JsonlTail(write(path.join(home, 'one.jsonl'), text), { pushLine: (one) => [one] }, last);
        const read = [];
        do { read.push(...tail.read(5)); } while (tail.hasMore);
        return read;
    };
    assert.deepEqual(parts(`${'y'.repeat(40)}\nshort\n`), ['y'.repeat(40), 'short']);
    assert.deepEqual(parts(`${'y'.repeat(40)}\nshort\n`, 20), ['short']);
    assert.deepEqual(parts('first\nsecond\n', 7), ['second'], 'a cut between two lines loses none');
    const later = write(path.join(home, 'new.jsonl'), 'old\n');
    const only = new JsonlTail(later, { pushLine: (one) => [one] }, 0);
    only.read();
    fs.appendFileSync(later, 'new\n');
    assert.deepEqual(only.read(), ['new'], 'only what comes from now on');
});

test('#1266 a chat with more steps than a call takes arguments is followed', () => {
    const many = Array.from({ length: 200_000 }, () => ({ type: 'turn-start' }));
    const source = new PushAgentTraceSource('live', 'ide', 'IDE', 'Long');
    source.push(many);
    let got = 0;
    source.follow((events) => { got += events.length; })();
    assert.equal(got, many.length);
});

test('#1266 a transcript written again starts again: told first, and read with nothing of the old one', async (t) => {
    const { home, line, write } = fixture(t);
    const file = path.join(home, 'chat.jsonl');
    const typed = (...prompts) => prompts.map((content, i) => line({ type: 'user', uuid: `${content}${i}`, timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'user', content } })).join('');
    write(file, typed('one', 'two', 'three'));
    let prompts = [];
    let resets = 0;
    const source = new JsonlFileAgentTraceSource({ id: 'x', kind: 'claude-code', agent: 'Claude Code', file, title: '', createParser: () => new ClaudeCodeTranscriptParser(), pollMs: 20 });
    const stop = source.follow((events) => { prompts.push(...events.filter((event) => event.type === 'turn-start').map((event) => event.prompt)); }, () => { resets += 1; prompts = []; });
    t.after(stop);
    assert.deepEqual(prompts, ['one', 'two', 'three']);
    write(file, typed('one', 'other'));
    await wait(200);
    assert.deepEqual([prompts, resets], [['one', 'other'], 1]);
});

test('#1266 a sub-agent whose meta file comes after its transcript belongs to its call; one without it is followed all the same', async (t) => {
    const { home, line } = fixture(t);
    const file = path.join(home, 'chat.jsonl');
    const dir = path.join(home, 'chat', 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, '');
    const step = (agentId) => line({ type: 'assistant', uuid: agentId, agentId, isSidechain: true, timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${agentId}`, name: 'Read', input: { file_path: '/a.py' } }] } });
    // One of a version that writes no meta file, from before.
    fs.writeFileSync(path.join(dir, 'agent-old.jsonl'), step('old'));
    const before = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(dir, 'agent-old.jsonl'), before, before);
    fs.writeFileSync(path.join(dir, 'agent-new.jsonl'), step('new'));
    const actors = new Set();
    const source = new JsonlFileAgentTraceSource({ id: 'x', kind: 'claude-code', agent: 'Claude Code', file, title: '', createParser: () => new ClaudeCodeTranscriptParser(), companions: () => claudeSubagentTranscripts(file), pollMs: 20 });
    t.after(source.follow((events) => events.forEach((event) => { if (event.actor) { actors.add(event.actor); } })));
    assert.deepEqual([...actors], ['agent:old']);
    await wait(100);
    fs.writeFileSync(path.join(dir, 'agent-new.meta.json'), JSON.stringify({ toolUseId: 'toolu_1', description: 'Look' }));
    await wait(200);
    assert.deepEqual([...actors].sort(), ['agent:old', 'toolu_1']);
});

test('#1310 a chat is found when Claude Code cut the name of its folder, or wrote it in another case', (t) => {
    const { home, root, line, options, write } = fixture(t);
    const chat = (cwd, folder) => write(path.join(home, '.claude', 'projects', folder, 'mine.jsonl'), line({ type: 'user', uuid: 'u', cwd, message: { role: 'user', content: 'Fix it' } }));
    const encode = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');
    const long = path.join(root, 'a'.repeat(120), 'b'.repeat(120));
    chat(long, `${encode(long).slice(0, 200)}-sxi91j`);
    assert.equal(discoverClaudeCodeSessions(long, options).length, 1);
    assert.equal(discoverClaudeCodeSessions(path.join(path.dirname(long), 'c'.repeat(120)), options).length, 0);
    chat(`${root}2`, encode(`${root}2`).toUpperCase());
    assert.equal(discoverClaudeCodeSessions(`${root}2`, options).length, 1);
});
