/**
 * #1202: the conversation with the AI beside the shared screen, as the server
 * keeps it (core/server/analysis/agentChatLog.ts): what is said from the scene
 * and what the chat answers, in order, once each, never past its size.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const out = path.resolve(__dirname, '..', '..', 'out', 'core');
const log = require(path.join(out, 'server', 'analysis', 'agentChatLog.js'));
const { AgentVoiceMailbox } = require(path.join(out, 'voice', 'agentVoiceMailbox.js'));
const bridge = require(path.join(out, 'server', 'analysis', 'agentVoiceBridge.js'));
const { SERVER_OWNED_ENTITY_KINDS } = require(path.join(out, 'server', 'collaboration', 'roomSharedState.js'));

const CLAUDE = { id: 'session-1', label: 'Claude Code \u00b7 repo' };

function fakeRoom() {
    let entity = null;
    let writes = 0;
    return {
        getSharedEntity: () => entity,
        upsertSharedEntity: (next) => { entity = next; writes += 1; },
        said: () => (entity?.entries ?? []).map(({ who, name, text, final }) => [who, name, text, final]),
        writes: () => writes,
    };
}

/** A mailbox that only answers: `list` is what the chat has written. */
const answering = (list) => ({ replies: async (id, since) => list.filter((entry) => entry.agentId === id && entry.at > since) });
const reply = (id, text, at, final = true, agentId = CLAUDE.id) => ({ id, text, at, final, agentId });

test('what is said and what is answered, in order; the last message while working is not repeated as the answer', async () => {
    const room = fakeRoom();
    const written = [reply('old', 'From before', 5)];
    await log.catchUp(room, answering(written));
    assert.equal(room.writes(), 0, 'nothing was said from the scene: no conversation');
    log.logSentence(room, 'Ana', CLAUDE, { id: 'u1', text: 'Run the tests', at: 10 });
    written.push(reply('r1', 'First I read them.', 11, false), reply('r2', 'All pass.', 12, false));
    await log.catchUp(room, answering(written));
    written.push(reply('r3', 'All pass.', 13));
    await log.catchUp(room, answering(written));
    assert.deepEqual(room.said(), [
        ['person', 'Ana', 'Run the tests', true],
        ['agent', CLAUDE.label, 'First I read them.', false],
        ['agent', CLAUDE.label, 'All pass.', true],
    ]);
    const writes = room.writes();
    await log.catchUp(room, answering(written));
    assert.equal(room.writes(), writes, 'nothing new: nobody is told');
});

test('two pages that ask at once bring each answer once', async () => {
    const room = fakeRoom();
    log.logSentence(room, 'Ana', CLAUDE, { id: 'u1', text: 'Hi', at: 10 });
    const box = answering([reply('r1', 'Hello', 11)]);
    await Promise.all([log.catchUp(room, box), log.catchUp(room, box)]);
    assert.equal(room.said().length, 2);
});

test('changing to another chat keeps what was said and takes only what the new one says from then on', async () => {
    const room = fakeRoom();
    log.logSentence(room, 'Ana', CLAUDE, { id: 'u1', text: 'Hi', at: 10 });
    log.logSentence(room, 'Ana', { id: 'chat-2', label: 'IDE' }, { id: 'u2', text: 'And you?', at: 20 });
    await log.catchUp(room, answering([reply('a', 'Late', 21), reply('b', 'Before you spoke', 19, true, 'chat-2'), reply('c', 'Here', 22, true, 'chat-2')]));
    assert.deepEqual(room.said().map((entry) => entry[2]), ['Hi', 'And you?', 'Here']);
});

test('it keeps the newest messages that fit, and cuts a very long one', async () => {
    const entry = (index, text) => ({ id: String(index), who: 'agent', name: 'x', text, at: index, final: true });
    const many = Array.from({ length: log.AGENT_CHAT_ENTRIES_KEPT + 5 }, (_unused, index) => entry(index, 'short'));
    assert.deepEqual([log.keepNewest(many).length, log.keepNewest(many)[0].id], [log.AGENT_CHAT_ENTRIES_KEPT, '5']);
    const big = Array.from({ length: 30 }, (_unused, index) => entry(index, 'x'.repeat(log.AGENT_CHAT_ENTRY_CHARS)));
    const kept = log.keepNewest(big);
    assert.equal(kept.length, log.AGENT_CHAT_TOTAL_CHARS / log.AGENT_CHAT_ENTRY_CHARS);
    assert.equal(kept.at(-1).id, '29');
    const room = fakeRoom();
    log.logSentence(room, 'Ana', CLAUDE, { id: 'u1', text: 'Hi', at: 10 });
    await log.catchUp(room, answering([reply('r', 'y'.repeat(log.AGENT_CHAT_ENTRY_CHARS + 1), 11)]));
    assert.equal(room.said()[1][2], `${'y'.repeat(log.AGENT_CHAT_ENTRY_CHARS)}\u2026`);
});

test('through the room messages: a sentence sent from this computer starts it, a refused one leaves no trace', async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-agent-chat-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const repo = path.join(os.tmpdir(), 'codexr-chat-repo');
    const mailbox = new AgentVoiceMailbox(home);
    await mailbox.announce({ ...CLAUDE, kind: 'claude-code', root: repo });
    const room = fakeRoom();
    const page = (local) => ({ peerId: 'p', local, sent: [], send(message) { this.sent.push(message); }, senderName: () => 'Ana', ...room });
    await bridge.handleAgentVoiceSendMessage(page(false), { requestId: 'r', text: 'From outside', agentId: CLAUDE.id }, repo, mailbox);
    assert.deepEqual(room.said(), []);
    const host = page(true);
    await bridge.handleAgentVoiceSendMessage(host, { requestId: 'r', text: 'Run the tests', agentId: CLAUDE.id }, repo, mailbox);
    const { utteranceId } = host.sent[0].payload ?? host.sent[0];
    await mailbox.reply(CLAUDE.id, utteranceId, 'All pass.', Date.now() + 5);
    await bridge.handleAgentVoiceStatusMessage(page(false), { requestId: 's' }, repo, mailbox);
    assert.equal(room.said().length, 1, 'a guest\'s page brings nothing');
    await bridge.handleAgentVoiceStatusMessage(page(true), { requestId: 's' }, repo, mailbox);
    assert.deepEqual(room.said(), [['person', 'Ana', 'Run the tests', true], ['agent', CLAUDE.label, 'All pass.', true]]);
});

test('only the server writes it, and for who may not read the chat it is empty', () => {
    assert.ok(SERVER_OWNED_ENTITY_KINDS.has(log.AGENT_CHAT_KIND));
    const entity = { entityKind: log.AGENT_CHAT_KIND, entityId: 'main', agentId: 'secret', agentName: 'secret', readTo: 1, entries: [{ text: 'secret' }] };
    assert.deepEqual(log.withoutConversation(entity), { entityKind: log.AGENT_CHAT_KIND, entityId: 'main', entries: [] });
    const other = { entityKind: 'screen', entityId: 'main' };
    assert.equal(log.withoutConversation(other), other);
});
