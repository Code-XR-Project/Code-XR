'use strict';

/**
 * Which session Agent Flow follows when an agent opens the scene (#1124, KX1):
 * Claude Code its own session, Codex its newest live rollout, Gemini none yet,
 * and a readable note whenever the answer is not what was asked.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { resolveFollow, describeFollow, normaliseFollow, agentOfClient, GEMINI_NOT_SUPPORTED } = require(path.join(projectRoot, 'out', 'core', 'agent-flow', 'agentFlowFollow.js'));

const source = (id, kind, updatedAt, live, label = id) => ({ id, kind, agent: kind === 'codex' ? 'Codex' : 'Claude Code', label, updatedAt, live });
const SOURCES = [
    source('claude-code:aaaa-1111', 'claude-code', 500, true, 'Fix the parser'),
    source('codex:rollout-2026-12-21T10-00-00-bbbb-2222', 'codex', 400, true, 'Add tests'),
    source('claude-code:cccc-3333', 'claude-code', 300, false, 'Old chat'),
    source('codex:rollout-2026-12-20T10-00-00-dddd-4444', 'codex', 100, false, 'Older codex'),
];

test('keywords and unsubstituted placeholders mean the current session', () => {
    assert.equal(normaliseFollow(undefined), 'current');
    assert.equal(normaliseFollow('  '), 'current');
    assert.equal(normaliseFollow('${CLAUDE_SESSION_ID}'), 'current');
    assert.equal(normaliseFollow('$ARGUMENTS'), 'current');
    assert.equal(normaliseFollow('Claude'), 'claude-code');
    assert.equal(normaliseFollow('codex'), 'codex');
    assert.equal(normaliseFollow('cccc-3333'), 'cccc-3333');
    assert.equal(agentOfClient('claude-code'), 'claude-code');
    assert.equal(agentOfClient('codex-mcp-client'), 'codex');
    assert.equal(agentOfClient('gemini-cli-mcp-client'), 'gemini');
    assert.equal(agentOfClient('kit-test'), null);
});

test('Claude Code: the session id the command passes wins, exactly', () => {
    const answer = resolveFollow('cccc-3333', SOURCES, { clientName: 'claude-code' });
    assert.equal(answer.sourceId, 'claude-code:cccc-3333');
    assert.equal(answer.exact, true);
    assert.equal(answer.note, null);
    assert.match(describeFollow(answer), /^Agent Flow: following the Claude Code session "Old chat"\.$/);
});

test('Claude Code: "current" uses the environment\'s session id, else the newest live Claude Code session', () => {
    assert.equal(resolveFollow('current', SOURCES, { clientName: 'claude-code', envSessionId: 'cccc-3333' }).sourceId, 'claude-code:cccc-3333');
    const live = resolveFollow(null, SOURCES, { clientName: 'claude-code' });
    assert.equal(live.sourceId, 'claude-code:aaaa-1111');
    assert.equal(live.exact, true);
    assert.match(describeFollow(live), /following the Claude Code session "Fix the parser" live/);
});

test('an id that is not in the project falls back to the newest live session of the asking agent, and says so', () => {
    const answer = resolveFollow('zzzz-9999', SOURCES, { clientName: 'claude-code' });
    assert.equal(answer.sourceId, 'claude-code:aaaa-1111');
    assert.equal(answer.exact, false);
    assert.match(answer.note, /zzzz-9999 was not found/);
    const unknownClient = resolveFollow('zzzz-9999', SOURCES, {});
    assert.equal(unknownClient.sourceId, 'claude-code:aaaa-1111', 'the newest session of any agent');
    assert.match(unknownClient.note, /newest session of this project instead/);
});

test('Codex follows its newest live rollout; an id in the rollout name matches too', () => {
    assert.equal(resolveFollow('current', SOURCES, { clientName: 'codex-mcp-client', envSessionId: 'cccc-3333' }).sourceId, 'codex:rollout-2026-12-21T10-00-00-bbbb-2222', 'Claude\'s environment id says nothing about Codex');
    assert.equal(resolveFollow('codex', SOURCES).sourceId, 'codex:rollout-2026-12-21T10-00-00-bbbb-2222');
    assert.equal(resolveFollow('dddd-4444', SOURCES).sourceId, 'codex:rollout-2026-12-20T10-00-00-dddd-4444');
    const stale = resolveFollow('codex', SOURCES.map((s) => ({ ...s, live: false })));
    assert.equal(stale.sourceId, 'codex:rollout-2026-12-21T10-00-00-bbbb-2222');
    assert.match(stale.note, /No Codex session of this project is running now/);
});

test('an agent with no session of its own gets the newest session of the project, with a note; none at all keeps the default view', () => {
    const onlyClaude = SOURCES.filter((s) => s.kind === 'claude-code');
    const codex = resolveFollow('codex', onlyClaude);
    assert.equal(codex.sourceId, 'claude-code:aaaa-1111');
    assert.match(codex.note, /No Codex session of this project was found.*newest session of this project instead/);
    const empty = resolveFollow('current', [], { clientName: 'claude-code' });
    assert.equal(empty.sourceId, null);
    assert.match(empty.note, /default mode/);
    assert.match(describeFollow(empty), /not following any session/);
});

test('Gemini: Agent Flow cannot follow its sessions yet', () => {
    for (const answer of [resolveFollow('current', SOURCES, { clientName: 'gemini-cli-mcp-client' }), resolveFollow('gemini', SOURCES)]) {
        assert.equal(answer.sourceId, null);
        assert.equal(answer.note, GEMINI_NOT_SUPPORTED);
    }
});

test('newest and full source ids', () => {
    assert.equal(resolveFollow('newest', SOURCES).sourceId, 'claude-code:aaaa-1111');
    assert.equal(resolveFollow('claude-code:cccc-3333', SOURCES).sourceId, 'claude-code:cccc-3333');
});
