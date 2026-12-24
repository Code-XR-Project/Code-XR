const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const out = path.resolve(__dirname, '..', '..', 'out', 'core');
const { ClaudeChatReader, CodexChatReader } = require(path.join(out, 'agent-flow', 'chatMessages.js'));
const { JsonlTail } = require(path.join(out, 'agent-flow', 'jsonlTail.js'));
const { AgentFlowService } = require(path.join(out, 'agent-flow', 'agentFlowService.js'));
const { followChatInPanel, showFollowedChat } = require(path.join(out, 'server', 'analysis', 'followedChat.js'));
const log = require(path.join(out, 'server', 'analysis', 'agentChatLog.js'));

/** #1224: the panel of the scene shows the conversation of the session Agent Flow follows. */

const at = (second) => new Date(1_700_000_000_000 + second * 1000).toISOString();
const user = (text, second, more = {}) => ({ type: 'user', uuid: `u${second}`, timestamp: at(second), message: { role: 'user', content: text }, ...more });
const agent = (text, second, stop = 'end_turn', more = {}) => ({ type: 'assistant', uuid: `a${second}`, timestamp: at(second), message: { stop_reason: stop, content: [{ type: 'text', text }] }, ...more });
const read = (reader, entries) => entries.flatMap((entry) => reader.pushLine(JSON.stringify(entry))).map(({ who, text, final }) => [who, text, final]);

function fakeRoom() {
    let entity = null;
    return {
        getSharedEntity: () => entity,
        upsertSharedEntity: (next) => { entity = next; },
        said: () => (entity?.entries ?? []).map((entry) => [entry.typed ? 'typed' : entry.who, entry.text, entry.final]),
    };
}

test('of a Claude Code transcript, only what the person typed and what Claude wrote', () => {
    assert.deepEqual(read(new ClaudeChatReader(), [
        user('Fix the parser\nand the tests', 1),
        user('<system-reminder>context</system-reminder>', 2),
        user('hidden', 3, { isMeta: true }),
        user('Summary of before', 3, { isCompactSummary: true }),
        user([{ type: 'tool_result', tool_use_id: 't', content: 'output' }], 4),
        user('<command-name>/code-xr</command-name>', 5),
        user('<task-notification>done</task-notification>', 5),
        agent('I will read it first.', 6, 'tool_use'),
        agent('From a sub-agent', 7, 'end_turn', { isSidechain: true }),
        { type: 'assistant', timestamp: at(8), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }] } },
        { type: 'attachment', timestamp: at(9), attachment: { type: 'queued_command', prompt: 'also the docs' } },
        agent('Done.', 10),
    ]), [['person', 'Fix the parser\nand the tests', true], ['agent', 'I will read it first.', false], ['person', 'also the docs', true], ['agent', 'Done.', true]]);
    assert.deepEqual(new ClaudeChatReader().pushLine('{half'), []);
});

test('of a Codex rollout, the same; its last message becomes the answer when the task ends', () => {
    const item = (payload, second) => ({ timestamp: at(second), type: 'response_item', payload });
    assert.deepEqual(read(new CodexChatReader(), [
        item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x' }] }, 1),
        item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix it' }] }, 2),
        item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixed.' }] }, 3),
        { timestamp: at(4), type: 'event_msg', payload: { type: 'task_complete' } },
    ]), [['person', 'Fix it', true], ['agent', 'Fixed.', false], ['agent', 'Fixed.', true]]);
});

test('a long transcript is read from its end, whole lines only, and then what is appended', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-tail-'));
    try {
        const file = path.join(folder, 'a.jsonl');
        fs.writeFileSync(file, 'first line\nsecond\nthird\n');
        const tail = new JsonlTail(file, { pushLine: (line) => [line] }, 10);
        assert.deepEqual(tail.read(), ['third']);
        fs.appendFileSync(file, 'fourth\nhal');
        assert.deepEqual(tail.read(), ['fourth']);
        fs.appendFileSync(file, 'f\n');
        assert.deepEqual(tail.read(), ['half']);
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
});

test('a sentence said in the scene is there once, with its name, and the answer is not repeated', async () => {
    const room = fakeRoom();
    const chat = { id: 's1', label: 'Claude Code' };
    const message = (who, text, second, final = true) => ({ id: `${who}${second}`, who, text, at: second * 1000, final });
    log.logTranscript(room, chat, [message('person', 'Hello', 1), message('agent', 'Hi.', 2)], true);
    log.logSentence(room, 'Ana', { id: 's1', label: 'Claude Code \u00b7 shop' }, { id: 'v1', text: '/explain  the parser', at: 3000 });
    log.logTranscript(room, chat, [message('person', 'explain the parser', 4), message('agent', 'It reads.', 5)], false);
    await log.catchUp(room, { replies: async () => [{ id: 'r', text: 'It reads.', at: 9000, final: true }] });
    assert.deepEqual(room.said(), [['typed', 'Hello', true], ['agent', 'Hi.', true], ['person', '/explain  the parser', true], ['agent', 'It reads.', true]]);
    log.logTranscript(room, { id: 's2', label: 'Claude Code' }, [], true);
    assert.deepEqual(room.said(), [], 'another session is another conversation');
});

test('Agent Flow brings the conversation of the session it opens, only where the host asks for it', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-followed-'));
    const root = path.join(folder, 'shop');
    const projects = path.join(folder, 'claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(root);
    fs.mkdirSync(projects, { recursive: true });
    fs.writeFileSync(path.join(projects, 's1.jsonl'), `${[user('Fix it', 1, { cwd: root }), agent('Fixed.', 2)].map((entry) => JSON.stringify(entry)).join('\n')}\n`);
    const service = new AgentFlowService({ root, staticRoot: folder, discovery: { claudeConfigDir: path.join(folder, 'claude'), codexHome: path.join(folder, 'codex') } });
    try {
        const quiet = fakeRoom();
        followChatInPanel(service, () => quiet);
        service.open('claude-code:s1');
        assert.deepEqual(quiet.said(), []);
        showFollowedChat(true);
        const room = fakeRoom();
        const stop = followChatInPanel(service, () => room);
        service.open('claude-code:s1');
        assert.deepEqual(room.said(), [['typed', 'Fix it', true], ['agent', 'Fixed.', true]]);
        assert.equal(room.getSharedEntity().agentId, 's1', 'the id with which it listens to the scene');
        stop();
    } finally {
        showFollowedChat(false);
        service.dispose();
        fs.rmSync(folder, { recursive: true, force: true });
    }
});
