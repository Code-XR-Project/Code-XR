/**
 * #1159: talking to the open AI chat from the scene, the shared core. The
 * mailbox on this computer where the scene's server leaves a sentence and the
 * chat takes it (core/voice/agentVoiceMailbox.ts), and the room messages the
 * scene uses (core/server/analysis/agentVoiceBridge.ts).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { AgentVoiceMailbox, LISTENER_FRESH_MS, UTTERANCE_TTL_MS, rootsMatch, agentVoiceHome } = require(path.join(projectRoot, 'out', 'core', 'voice', 'agentVoiceMailbox.js'));
const bridge = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'agentVoiceBridge.js'));

const repo = path.join(os.tmpdir(), 'codexr-voice-repo');

function freshMailbox(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-agent-voice-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    return { home, mailbox: new AgentVoiceMailbox(home) };
}

function peer(local = true) {
    const sent = [];
    return { sent, peerId: 'p1', local, send: (message) => sent.push(message) };
}

const claude = { id: 'session-1', kind: 'claude-code', label: 'Claude Code · repo', root: repo };

test('the home follows CODEXR_HOME, else ~/.codexr', () => {
    assert.equal(agentVoiceHome({ CODEXR_HOME: '/tmp/x' }), path.join(path.resolve('/tmp/x'), 'agent-voice'));
    assert.equal(agentVoiceHome({}), path.join(os.homedir(), '.codexr', 'agent-voice'));
});

test('a scene talks to chats of its own Git repository only, never to a chat in a folder around it (#1164)', () => {
    const exists = (file) => file === path.join(repo, '.git');
    assert.equal(rootsMatch(repo, repo, exists), true);
    assert.equal(rootsMatch(path.join(repo, 'src'), repo, exists), true, 'a scene of a sub-folder');
    assert.equal(rootsMatch(repo, path.join(repo, 'backend'), exists), true, 'a chat started in a sub-folder');
    assert.equal(rootsMatch(repo, path.dirname(repo), exists), false, 'a chat in the folder that holds the project (Desarrollo around codexr-demo-lab) is another job');
    assert.equal(rootsMatch(repo, `${repo}-other`, exists), false);
    assert.equal(rootsMatch(repo, path.dirname(repo) + path.sep + 'elsewhere', exists), false);
    assert.equal(rootsMatch(repo, path.join(repo, 'sub'), () => false), false, 'without Git: the same folder only');
    const nested = (file) => file === path.join(repo, '.git') || file === path.join(repo, 'vendor', 'lib', '.git');
    assert.equal(rootsMatch(repo, path.join(repo, 'vendor', 'lib'), nested), false, 'a nested repository is another project');
});

test('a chat is offered while it refreshes, and drops out by itself when it stops', async (t) => {
    const { mailbox } = freshMailbox(t);
    assert.deepEqual(await mailbox.listeners(repo), []);
    await mailbox.announce(claude, 1_000);
    await mailbox.announce({ id: 'chat-2', kind: 'ide-chat', label: 'Code-XR IDE · Fix', root: repo }, 2_000);
    await mailbox.announce({ id: 'other', kind: 'claude-code', label: 'Claude Code · other', root: `${repo}-other` }, 2_000);
    const listed = await mailbox.listeners(repo, 3_000);
    assert.deepEqual(listed.map((entry) => entry.id), ['session-1', 'chat-2'], 'oldest first, only this project');
    const later = await mailbox.listeners(repo, 1_000 + LISTENER_FRESH_MS + 1);
    assert.deepEqual(later.map((entry) => entry.id), ['chat-2'], 'a chat that stopped refreshing is gone');
    await assert.rejects(mailbox.announce({ ...claude, id: '../escape' }), /Not a listener id/);
});

test('#1164 a heartbeat never reshuffles the chats: the order is when each first appeared', async (t) => {
    const { mailbox } = freshMailbox(t);
    await mailbox.announce(claude, 1_000);
    await mailbox.announce({ id: 'chat-2', kind: 'ide-chat', label: 'IDE', root: repo }, 2_000);
    await mailbox.announce(claude, 3_000);
    assert.deepEqual((await mailbox.listeners(repo, 3_500)).map((entry) => [entry.id, entry.since]), [['session-1', 1_000], ['chat-2', 2_000]]);
});

test('a sentence goes to the chosen chat (else the one that opened the scene, else the only one), once, and stale ones are dropped', async (t) => {
    const { mailbox } = freshMailbox(t);
    const now = Date.now();
    await mailbox.announce(claude, now);
    await mailbox.announce({ id: 'chat-2', kind: 'ide-chat', label: 'IDE', root: repo }, now - 10);
    assert.equal(await mailbox.post(repo, null, 'Hola', 'es', now), null, '#1164: two chats and no opener: no guess');
    await mailbox.setOwner(repo, 'session-1');
    assert.equal(await mailbox.owner(repo), 'session-1');
    const first = await mailbox.post(repo, null, '  ¿Por qué\n es tan complejo?  ', 'es', now);
    assert.equal(first.listener.id, 'session-1');
    assert.equal(first.utterance.text, '¿Por qué es tan complejo?');
    const second = await mailbox.post(repo, 'chat-2', 'Fix it', 'en', now + 1);
    assert.equal(second.listener.id, 'chat-2');
    assert.equal(await mailbox.post(repo, 'nobody', 'Hi', 'en', now), null, 'a chat that is not listening');
    assert.equal(await mailbox.post(`${repo}-other`, null, 'Hi', 'en', now), null, 'another project has no chat');
    assert.equal(await mailbox.post(repo, null, '   ', 'en', now), null, 'nothing said, nothing sent');
    const taken = await mailbox.take('session-1', now + 2);
    assert.equal(taken.text, '¿Por qué es tan complejo?');
    assert.equal(taken.lang, 'es');
    assert.equal(await mailbox.take('session-1', now + 3), null, 'taken once');
    await mailbox.post(repo, 'session-1', 'old', 'en', now);
    assert.equal(await mailbox.take('session-1', now + UTTERANCE_TTL_MS + 1), null, 'said too long ago');
    assert.equal((await mailbox.take('chat-2', now + 4)).text, 'Fix it');
});

test('wait announces the chat and returns the sentence as soon as it is left', async (t) => {
    const { mailbox } = freshMailbox(t);
    const waiting = mailbox.wait(claude, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual((await mailbox.listeners(repo)).map((entry) => entry.id), ['session-1'], 'waiting is listening');
    await mailbox.post(repo, null, 'show me the parser', 'en');
    const heard = await waiting;
    assert.equal(heard.text, 'show me the parser');
    const controller = new AbortController();
    const aborted = mailbox.wait(claude, 5_000, controller.signal);
    controller.abort();
    assert.equal(await aborted, null);
    assert.equal(await mailbox.wait(claude, 0), null, 'nothing waiting: empty at once');
    await mailbox.withdraw('session-1');
    assert.deepEqual(await mailbox.listeners(repo), []);
});

test('the chat\'s answer keeps its lines for the scene, and only an answer after the sentence counts', async (t) => {
    const { mailbox } = freshMailbox(t);
    await mailbox.reply('session-1', 'u1', 'Done.\r\n\r\n```\nnpm test\n```', 5_000);
    assert.equal(await mailbox.lastReply('session-1', 5_000), null);
    const reply = await mailbox.lastReply('session-1', 4_999);
    assert.equal(reply.text, 'Done.\n\n```\nnpm test\n```');
    assert.equal(reply.utteranceId, 'u1');
    assert.equal(await mailbox.reply('session-1', null, '   '), null);
    // Two at once, as when a sentence is refused while the answer of the one before is sent.
    await Promise.all(['a', 'b', 'c'].map((id) => mailbox.reply('session-1', id, id, 6_000)));
    assert.deepEqual((await mailbox.replies('session-1', 5_999)).map(({ text }) => text), ['a', 'b', 'c']);
});

test('the room: only a peer on this computer sees chats and sends to them', async (t) => {
    const { mailbox } = freshMailbox(t);
    await mailbox.announce(claude);
    const guest = peer(false);
    await bridge.handleAgentVoiceStatusMessage(guest, { requestId: 'r1' }, repo, mailbox);
    assert.deepEqual(guest.sent[0], { type: 'agent-voice-status-result', payload: { requestId: 'r1', ok: false, agents: [], reason: 'not-local', hear: true } }, 'only that a chat may be heard (#1191), not which');
    await bridge.handleAgentVoiceSendMessage(guest, { requestId: 'r2', text: 'rm -rf', lang: 'en' }, repo, mailbox);
    assert.deepEqual(guest.sent[1], { type: 'agent-voice-sent', payload: { requestId: 'r2', ok: false, reason: 'not-local' } });
    assert.equal(await mailbox.take('session-1'), null, 'a guest\'s words never reach the chat');
    const noFolder = peer();
    await bridge.handleAgentVoiceStatusMessage(noFolder, { requestId: 'r3' }, null, mailbox);
    assert.equal(noFolder.sent[0].payload.reason, 'no-folder');
    await mailbox.withdraw('session-1');
    await bridge.handleAgentVoiceStatusMessage(guest, { requestId: 'r4' }, repo, mailbox);
    assert.equal('hear' in guest.sent[2].payload, false, 'no chat open: nothing to hear');
});

test('the room: the scene lists the chats, sends a sentence and polls for the answer', async (t) => {
    const { mailbox } = freshMailbox(t);
    await mailbox.announce(claude);
    const local = peer();
    await bridge.handleAgentVoiceStatusMessage(local, { requestId: 'r1' }, repo, mailbox);
    assert.deepEqual(local.sent[0].payload, { requestId: 'r1', ok: true, agents: [{ id: 'session-1', kind: 'claude-code', label: 'Claude Code · repo' }] });
    await bridge.handleAgentVoiceSendMessage(local, { requestId: 'r2', text: 'why so complex?', lang: 'en', agentId: 'session-1' }, repo, mailbox);
    const sent = local.sent[1].payload;
    assert.equal(sent.ok, true);
    assert.equal(sent.agent.id, 'session-1');
    assert.equal((await mailbox.take('session-1')).text, 'why so complex?');
    await mailbox.reply('session-1', sent.utteranceId, 'Because of 40 branches.', sent.at + 10);
    await bridge.handleAgentVoiceStatusMessage(local, { requestId: 'r3', agentId: 'session-1', since: sent.at }, repo, mailbox);
    assert.equal(local.sent[2].payload.reply.text, 'Because of 40 branches.');
    await bridge.handleAgentVoiceStatusMessage(local, { requestId: 'r4' }, repo, mailbox);
    assert.equal(local.sent[3].payload.reply, undefined, 'no answer asked for, none given');
    await bridge.handleAgentVoiceSendMessage(local, { requestId: 'r5', text: '', lang: 'en' }, repo, mailbox);
    assert.equal(local.sent[4].payload.reason, 'empty');
    await mailbox.withdraw('session-1');
    await bridge.handleAgentVoiceSendMessage(local, { requestId: 'r6', text: 'hello', lang: 'en' }, repo, mailbox);
    assert.equal(local.sent[5].payload.reason, 'no-agent');
});

test('#1298 the answers of a chat silent for a day are deleted when another chat opens', async (t) => {
    const { home, mailbox } = freshMailbox(t);
    await mailbox.reply('old-chat', 'u1', 'Said long ago.');
    await mailbox.reply('new-chat', 'u1', 'Said now.');
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    fs.utimesSync(path.join(home, 'replies', 'old-chat.json'), twoDaysAgo, twoDaysAgo);
    await mailbox.announce(claude);
    assert.deepEqual(fs.readdirSync(path.join(home, 'replies')), ['new-chat.json']);
});
