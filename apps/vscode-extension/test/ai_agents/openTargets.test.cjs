'use strict';

/**
 * "Open in" (12-dic): the official apps of a chat's agent, shared by the IDE's
 * chat header and the extension's Agent chats.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { openTargets, openTarget, isOpenTargetId, usableOpenTargets, isClaudeCodeExtensionFolder, codexAppPaths, CLAUDE_AI_SIGN_IN } = require(path.join(projectRoot, 'out', 'core', 'chat-sync', 'openTargets.js'));

const UUID = '0f8b7c2e-1a2b-4c3d-9e8f-001122334455';

test('Open in: each agent lists only the official apps that can open an existing chat (#984)', () => {
    const claude = openTargets('claude', UUID);
    assert.deepEqual(claude.map((target) => target.id), ['claude-cli', 'claude-vscode', 'claude-web']);
    assert.equal(claude[0].kind, 'terminal');
    assert.equal(claude[0].command.line, `claude --resume ${UUID}`);
    assert.equal(claude[1].link, `vscode://anthropic.claude-code/open?session=${UUID}`);
    assert.equal(claude[2].kind, 'share');
    assert.equal(openTarget('claude', 'claude-vscode', UUID, { uriScheme: 'cursor' }).link, `cursor://anthropic.claude-code/open?session=${UUID}`);
    assert.equal(openTarget('claude', 'claude-vscode', UUID, { uriScheme: 'bad scheme' }).link.startsWith('vscode://'), true);

    const codex = openTargets('codex', UUID);
    assert.deepEqual(codex.map((target) => [target.id, target.kind]), [['codex-cli', 'terminal'], ['codex-app', 'link']]);
    assert.equal(codex[1].link, `codex://threads/${UUID}`);

    const gemini = openTargets('gemini', UUID);
    assert.deepEqual(gemini.map((target) => [target.id, target.kind]), [['gemini-cli', 'terminal']]);
    assert.equal(gemini[0].command.line, `gemini --resume ${UUID}`);

    // A target of another agent is not one of this chat's apps.
    assert.equal(openTarget('codex', 'claude-vscode', UUID), null);
    assert.equal(isOpenTargetId('codex-app'), true);
    assert.equal(isOpenTargetId('file:///etc'), false);
    // #984: apps that can never open a chat are not targets any more.
    for (const gone of ['claude-desktop', 'codex-vscode', 'antigravity']) {
        assert.equal(isOpenTargetId(gone), false, gone);
    }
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

test('Open in: only what works on this computer is listed (#984)', () => {
    const ids = (targets) => targets.map((target) => `${target.id}:${target.kind}`);
    const claude = openTargets('claude', UUID);
    // Nothing checked: everything stays.
    assert.deepEqual(ids(usableOpenTargets(claude, {})), ['claude-cli:terminal', 'claude-vscode:link', 'claude-web:share']);
    // No Claude Code extension in VS Code, Remote Control ready.
    assert.deepEqual(ids(usableOpenTargets(claude, { apps: { 'claude-vscode': false }, claudeAi: 'ready', cli: { claude: true } })), ['claude-cli:terminal', 'claude-web:share']);
    // Remote Control turned off by the person, or not offered: claude.ai is left out.
    assert.deepEqual(ids(usableOpenTargets(claude, { claudeAi: 'off' })), ['claude-cli:terminal', 'claude-vscode:link']);
    // An API-key sign-in: one actionable line instead of the entry.
    const signIn = usableOpenTargets(claude, { claudeAi: 'sign-in' }).find((target) => target.id === 'claude-web');
    assert.equal(signIn.kind, 'unavailable');
    assert.equal(signIn.why, CLAUDE_AI_SIGN_IN);
    // Codex without its CLI or app: nothing to show.
    assert.deepEqual(ids(usableOpenTargets(openTargets('codex', UUID), { cli: { codex: false }, apps: { 'codex-app': false } })), []);
    assert.deepEqual(ids(usableOpenTargets(openTargets('codex', UUID), { cli: { codex: true }, apps: { 'codex-app': false } })), ['codex-cli:terminal']);
    assert.deepEqual(ids(usableOpenTargets(openTargets('gemini', UUID), { cli: { gemini: false } })), []);
});

test('Open in: how hosts find Claude Code for VS Code and the Codex app (#984)', () => {
    assert.equal(isClaudeCodeExtensionFolder('anthropic.claude-code-2.1.30-win32-x64'), true);
    assert.equal(isClaudeCodeExtensionFolder('anthropic.claude-code-1.0.0'), true);
    assert.equal(isClaudeCodeExtensionFolder('anthropic.claude-codex-1.0.0'), false);
    assert.equal(isClaudeCodeExtensionFolder('openai.chatgpt-0.4.0'), false);
    assert.deepEqual(codexAppPaths('/Users/ada/'), ['/Applications/Codex.app', '/Users/ada/Applications/Codex.app']);
});

test('Open in: the apps found on this computer (#984)', async () => {
    const { detectLinkApps } = require(path.join(projectRoot, 'out', 'core', 'chat-sync', 'openInEnvironment.js'));
    const home = '/home/ada';
    const none = () => Promise.resolve([]);
    const cursor = (dir) => Promise.resolve(dir.includes('.cursor') ? ['anthropic.claude-code-2.1.30-linux-x64', 'ms-python.python-1'] : []);
    assert.deepEqual(await detectLinkApps({ home, platform: 'linux', list: cursor, run: () => Promise.resolve('') }), { 'claude-vscode': true, 'codex-app': false });
    assert.deepEqual(await detectLinkApps({ home, platform: 'linux', list: none, run: () => Promise.resolve('codex.desktop\n') }), { 'claude-vscode': false, 'codex-app': true });
    assert.equal((await detectLinkApps({ home, platform: 'darwin', list: none, exists: (file) => Promise.resolve(file === '/Applications/Codex.app') }))['codex-app'], true);
    assert.equal((await detectLinkApps({ home, platform: 'darwin', list: none, exists: () => Promise.resolve(false) }))['codex-app'], false);
    const asked = [];
    const win = await detectLinkApps({ home, platform: 'win32', list: none, run: (_command, args) => {
        asked.push(args[1]);
        return Promise.resolve(args[1] === 'HKCR\\codex' ? 'URL Protocol REG_SZ' : null);
    } });
    assert.equal(win['codex-app'], true);
    assert.deepEqual(asked, ['HKCU\\Software\\Classes\\codex', 'HKCR\\codex']);
    assert.equal((await detectLinkApps({ home, platform: 'win32', list: none, run: () => Promise.resolve(null) }))['codex-app'], false);
});
