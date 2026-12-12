'use strict';

/**
 * "Open in" (12-dic): the official apps of a chat's agent, shared by the IDE's
 * chat header and the extension's Agent chats.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { openTargets, openTarget, isOpenTargetId } = require(path.join(projectRoot, 'out', 'core', 'chat-sync', 'openTargets.js'));

const UUID = '0f8b7c2e-1a2b-4c3d-9e8f-001122334455';

test('Open in: each agent lists its official apps, with honest reasons for the ones that cannot open a chat', () => {
    const claude = openTargets('claude', UUID);
    assert.deepEqual(claude.map((target) => target.id), ['claude-cli', 'claude-vscode', 'claude-web', 'claude-desktop']);
    assert.equal(claude[0].kind, 'terminal');
    assert.equal(claude[0].command.line, `claude --resume ${UUID}`);
    assert.equal(claude[1].link, `vscode://anthropic.claude-code/open?session=${UUID}`);
    assert.equal(claude[2].kind, 'share');
    assert.equal(claude[3].kind, 'unavailable');
    assert.match(claude[3].why, /claude:\/\/code\/new/);
    assert.equal(openTarget('claude', 'claude-vscode', UUID, { uriScheme: 'cursor' }).link, `cursor://anthropic.claude-code/open?session=${UUID}`);
    assert.equal(openTarget('claude', 'claude-vscode', UUID, { uriScheme: 'bad scheme' }).link.startsWith('vscode://'), true);

    const codex = openTargets('codex', UUID);
    assert.deepEqual(codex.map((target) => [target.id, target.kind]), [['codex-cli', 'terminal'], ['codex-app', 'link'], ['codex-vscode', 'unavailable']]);
    assert.equal(codex[1].link, `codex://threads/${UUID}`);

    const gemini = openTargets('gemini', UUID);
    assert.deepEqual(gemini.map((target) => [target.id, target.kind]), [['gemini-cli', 'terminal'], ['antigravity', 'unavailable']]);
    assert.equal(gemini[0].command.line, `gemini --resume ${UUID}`);

    // A target of another agent is not one of this chat's apps.
    assert.equal(openTarget('codex', 'claude-vscode', UUID), null);
    assert.equal(isOpenTargetId('codex-app'), true);
    assert.equal(isOpenTargetId('file:///etc'), false);
});

test('Open in: an unsafe or missing session id opens nothing', () => {
    for (const id of ['', '--dangerously-skip-permissions', 'a b', 'x?y=1']) {
        for (const target of openTargets('claude', id)) {
            assert.equal(target.kind, 'unavailable', `${target.id} with ${JSON.stringify(id)}`);
            assert.equal(target.link, null);
            assert.equal(target.command, null);
        }
    }
});
