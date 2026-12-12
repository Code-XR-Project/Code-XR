'use strict';

/**
 * #953: the shared rules of two-way chat sync with the agents' own tools
 * (which tools, which sessions belong to the folder, what changed, the
 * continue commands, and the Agent chats list of the extension).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const {
    CHAT_SYNC_TOOLS, canSync, chatSyncSettingKey, agentSupportsSync, isToolSessionId, continueCommand,
    sessionStoreDirs, storeSignature, planChatSync, sessionIdOfSource, listToolChats, chatSyncConsent, isChatSyncTool,
} = require(path.join(projectRoot, 'out', 'core', 'chat-sync', 'chatSync.js'));

const UUID = '0f8b7c2e-1a2b-4c3d-9e8f-001122334455';
const ROOT = path.resolve(os.tmpdir(), 'chat-sync-root');

test('verdicts and settings per tool', () => {
    assert.equal(CHAT_SYNC_TOOLS.claude.verdict, 'two-way');
    assert.equal(CHAT_SYNC_TOOLS.codex.verdict, 'two-way');
    assert.equal(CHAT_SYNC_TOOLS.gemini.verdict, 'one-way');
    assert.ok(canSync('claude') && canSync('codex') && !canSync('gemini'));
    assert.equal(chatSyncSettingKey('codex'), 'agents.chatSync.codex');
    assert.ok(isChatSyncTool('claude') && !isChatSyncTool('cursor') && !isChatSyncTool(3));
});

test('an agent supports sync when it lists and reopens sessions', () => {
    assert.ok(agentSupportsSync({ loadSession: true, sessionCapabilities: { list: {} } }));
    assert.ok(!agentSupportsSync({ loadSession: true, sessionCapabilities: { close: {} } }), 'Gemini CLI 0.73');
    assert.ok(!agentSupportsSync({ loadSession: false, sessionCapabilities: { list: {} } }));
    assert.ok(!agentSupportsSync(null));
});

test('continue commands, with ids that cannot inject arguments', () => {
    assert.deepEqual(continueCommand('claude', UUID), { bin: 'claude', args: ['--resume', UUID], line: `claude --resume ${UUID}` });
    assert.equal(continueCommand('codex', UUID).line, `codex resume ${UUID}`);
    assert.equal(continueCommand('gemini', UUID).line, `gemini --resume ${UUID}`);
    assert.equal(continueCommand('claude', '--dangerously-skip-permissions'), null);
    assert.equal(continueCommand('claude', 'a b'), null);
    assert.ok(isToolSessionId('ses_d967af3b3ffeaz98lQQDlLf1OE'));
    assert.ok(!isToolSessionId(''));
});

const chat = (over = {}) => ({ agentSessionId: UUID, baseline: '2026-12-12T10:00:00.000Z', ownWriteUntil: 0, turnActive: false, connected: false, ...over });

test('a session of the folder the IDE does not show is added, unless removed from the list or elsewhere', () => {
    const listed = [
        { sessionId: 'a1', cwd: ROOT, title: 'New one', updatedAt: '2026-12-12T10:00:00Z' },
        { sessionId: 'a2', cwd: path.join(ROOT, 'sub'), updatedAt: null },
        { sessionId: 'a3', cwd: path.resolve(os.tmpdir(), 'elsewhere') },
        { sessionId: 'gone', cwd: ROOT },
        { sessionId: '--bad', cwd: ROOT },
        { sessionId: 'a1', cwd: ROOT },
    ];
    const plan = planChatSync(ROOT, [], listed, { dismissed: new Set(['gone']) });
    assert.deepEqual(plan.add.map((s) => s.sessionId), ['a1', 'a2']);
});

test('a change in the tool after the baseline and the IDE\'s own writes is "updated"', () => {
    const listed = [{ sessionId: UUID, cwd: ROOT, updatedAt: '2026-12-12T10:05:00Z' }];
    assert.deepEqual(planChatSync(ROOT, [chat()], listed).updated, [{ agentSessionId: UUID, updatedAt: '2026-12-12T10:05:00.000Z', conflict: false }]);
    // Not newer than the baseline: nothing.
    const same = planChatSync(ROOT, [chat({ baseline: '2026-12-12T10:05:00Z' })], listed);
    assert.equal(same.updated.length + same.adopt.length + same.add.length, 0);
});

test('the IDE\'s own writes (a turn, a reload, the agent exiting) are adopted, not reported', () => {
    const listed = [{ sessionId: UUID, cwd: ROOT, updatedAt: '2026-12-12T10:05:00Z' }];
    const own = planChatSync(ROOT, [chat({ ownWriteUntil: Date.parse('2026-12-12T10:05:10Z') })], listed);
    assert.deepEqual(own.adopt, [{ agentSessionId: UUID, updatedAt: '2026-12-12T10:05:00.000Z' }]);
    assert.equal(own.updated.length, 0);
    // Never synced before: the current time becomes the baseline.
    assert.equal(planChatSync(ROOT, [chat({ baseline: null })], listed).adopt.length, 1);
    // A turn running here: nothing can be told apart.
    const running = planChatSync(ROOT, [chat({ turnActive: true, connected: true })], listed);
    assert.equal(running.adopt.length + running.updated.length, 0);
});

test('a change in the tool while the IDE holds the session open is a conflict (one writer)', () => {
    const listed = [{ sessionId: UUID, cwd: ROOT, updatedAt: '2026-12-12T10:05:00Z' }];
    assert.equal(planChatSync(ROOT, [chat({ connected: true })], listed).updated[0].conflict, true);
});

test('store folders and their signature use timestamps only', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-sync-home-'));
    const root = path.join(home, 'work', 'proj');
    const env = {};
    const projects = path.join(home, '.claude', 'projects');
    const encoded = root.replace(/[^A-Za-z0-9]/g, '-');
    fs.mkdirSync(path.join(projects, encoded), { recursive: true });
    fs.mkdirSync(path.join(projects, '-unrelated'), { recursive: true });
    const dirs = sessionStoreDirs('claude', root, { home, env });
    assert.deepEqual(dirs, [projects, path.join(projects, encoded)]);
    const before = storeSignature('claude', root, { home, env });
    const file = path.join(projects, encoded, `${UUID}.jsonl`);
    fs.writeFileSync(file, '{}\n');
    const after = storeSignature('claude', root, { home, env });
    assert.notEqual(after, before);
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    assert.notEqual(storeSignature('claude', root, { home, env }), after);
    // CLAUDE_CONFIG_DIR wins.
    assert.equal(sessionStoreDirs('claude', root, { home, env: { CLAUDE_CONFIG_DIR: path.join(home, 'cfg') } })[0], path.join(home, 'cfg', 'projects'));
    // Codex: its index and the newest day folders.
    const day = path.join(home, '.codex', 'sessions', '2026', '12', '12');
    fs.mkdirSync(day, { recursive: true });
    assert.deepEqual(sessionStoreDirs('codex', root, { home, env }), [path.join(home, '.codex'), day]);
    const codexBefore = storeSignature('codex', root, { home, env });
    fs.writeFileSync(path.join(home, '.codex', 'logs_2.sqlite'), 'x');
    assert.equal(storeSignature('codex', root, { home, env }), codexBefore, 'logs do not count');
    fs.writeFileSync(path.join(home, '.codex', 'state_5.sqlite'), 'x');
    assert.notEqual(storeSignature('codex', root, { home, env }), codexBefore);
});

test('the extension\'s Agent chats list reads the Agent Flow sources of the enabled tools', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-sync-list-'));
    const root = path.join(home, 'proj');
    fs.mkdirSync(root);
    const claudeDir = path.join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, `${UUID}.jsonl`), `${JSON.stringify({ type: 'user', cwd: root, sessionId: UUID, message: { role: 'user', content: 'Make it faster' }, timestamp: '2026-12-12T10:00:00Z' })}\n`);
    const codexDay = path.join(home, '.codex', 'sessions', '2026', '12', '12');
    fs.mkdirSync(codexDay, { recursive: true });
    const codexId = '01a26985-ce7f-7c02-8ddd-aaaaaaaaaaaa';
    fs.writeFileSync(path.join(codexDay, `rollout-2026-12-12T08-00-00-${codexId}.jsonl`), [
        JSON.stringify({ timestamp: '2026-12-12T08:00:00Z', type: 'session_meta', payload: { id: codexId, cwd: root } }),
        JSON.stringify({ timestamp: '2026-12-12T08:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Refactor the parser' }] } }),
    ].join('\n'));
    const both = listToolChats(root, ['claude', 'codex'], { home });
    assert.deepEqual(both.map((c) => [c.tool, c.sessionId, c.title]).sort(), [['claude', UUID, 'Make it faster'], ['codex', codexId, 'Refactor the parser']]);
    assert.deepEqual(listToolChats(root, ['codex'], { home }).map((c) => c.toolName), ['Codex']);
    assert.deepEqual(listToolChats(root, [], { home }), []);
});

test('session ids behind Agent Flow sources', () => {
    assert.equal(sessionIdOfSource(`claude-code:${UUID}`), UUID);
    assert.equal(sessionIdOfSource(`codex:rollout-2026-12-12T08-00-00-${UUID}`), UUID);
    assert.equal(sessionIdOfSource('codex:rollout-nothing'), null);
});

test('the consent text names the folder and that the tool stays the source of truth', () => {
    const text = chatSyncConsent('claude', { home: '/h', env: {} });
    assert.match(text, /\/h\/\.claude\/projects|\\h\\\.claude\\projects/);
    assert.match(text, /source of truth/);
    assert.match(text, /never deletes it in Claude Code/);
});
