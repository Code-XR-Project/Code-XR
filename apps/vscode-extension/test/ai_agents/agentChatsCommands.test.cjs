'use strict';

/**
 * #984/#985 in the VS Code extension: the Agent chats commands run for real
 * (compiled from out/) against the scoped fake of `vscode`.
 *
 * - Sync is on by default and its toggle asks nothing.
 * - Open in lists only what can open the chat on this computer: without the
 *   Claude Code CLI nothing works (the terminal and claude.ai both go through
 *   it), so the person is told what to install instead of seeing dead entries.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const SESSION = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';

function workspace() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chats-'));
    return { workspaceFolders: [{ uri: { fsPath: root }, name: 'demo', index: 0 }] };
}

function chat() {
    return { tool: 'claude', toolName: 'Claude Code', sessionId: SESSION, sourceId: `claude-code:${SESSION}`, title: 'Explain the loan service' };
}

/** Runs `fn` with PATH holding only a folder that has (or lacks) a `claude` program. */
async function withPath(hasClaude, fn) {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chats-bin-'));
    if (hasClaude) {
        const file = path.join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude');
        fs.writeFileSync(file, '#!/bin/sh\n');
        fs.chmodSync(file, 0o755);
    }
    // One assignment: on Windows process.env is case-insensitive, so PATH and Path are the same
    // variable (deleting `Path` after setting `PATH` emptied it there).
    const saved = process.env.PATH;
    process.env.PATH = bin;
    try {
        return await fn();
    } finally {
        process.env.PATH = saved;
    }
}

test('#985: chat sync is on by default and its toggle asks nothing', async () => {
    const fake = createFakeVscode({ overrides: { workspace: workspace() } });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const commands = requireOut('features/ai-agents/commands/agentChatsCommands.js');
        assert.equal(commands.chatSyncEnabled('claude'), true, 'on with no setting');
        await commands.toggleChatSync('claude');
        assert.equal(commands.chatSyncEnabled('claude'), false);
        await commands.toggleChatSync('claude');
        assert.equal(commands.chatSyncEnabled('claude'), true);
    });
    assert.deepEqual(fake.messages, [], 'no confirmation, no message');
});

test('#984: Open in lists only what works: the terminal, the VS Code extension when installed, and claude.ai', async () => {
    const fake = createFakeVscode({
        overrides: {
            workspace: workspace(),
            extensions: { getExtension: (id) => (id === 'anthropic.claude-code' ? { id } : undefined) },
        },
    });
    await withPath(true, () => withFakeVscode(fake, async ({ requireOut }) => {
        const commands = requireOut('features/ai-agents/commands/agentChatsCommands.js');
        await commands.openIn(chat());
    }));
    const pick = fake.dialogs.find((dialog) => dialog.kind === 'quickPick');
    assert.ok(pick, JSON.stringify(fake.messages));
    assert.deepEqual(pick.options.items.map((item) => item.label), ['Claude Code (terminal)', 'Claude Code for VS Code', 'claude.ai and the Claude app']);
});

test('#984: without the Claude Code CLI, Open in says what to install instead of listing dead entries', async () => {
    const fake = createFakeVscode({ overrides: { workspace: workspace() } });
    await withPath(false, () => withFakeVscode(fake, async ({ requireOut }) => {
        const commands = requireOut('features/ai-agents/commands/agentChatsCommands.js');
        await commands.openIn(chat());
    }));
    assert.equal(fake.dialogs.filter((dialog) => dialog.kind === 'quickPick').length, 0);
    assert.equal(fake.messages.length, 1);
    assert.match(fake.messages[0].message, /install Claude Code's command line/);
});

test('#986: Open in > claude.ai asks once; Every chat turns on Claude Code\'s own setting, and the next chat goes without a question', async () => {
    const config = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chats-claude-'));
    fs.writeFileSync(path.join(config, 'settings.json'), '{\n  "theme": "dark"\n}\n');
    const sent = [];
    const fake = createFakeVscode({
        overrides: {
            workspace: workspace(),
            window: { createTerminal: (options) => ({ show() {}, sendText: (text) => sent.push({ name: options.name, text }), dispose() {} }) },
        },
    });
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = config;
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const share = requireOut('features/ai-agents/commands/claudeSessionCommands.js');
            fake.queueAnswer('Every chat');
            await share.continueOnClaudeAi(SESSION);
            await share.continueOnClaudeAi(SESSION);
        });
    } finally {
        if (saved === undefined) {
            delete process.env.CLAUDE_CONFIG_DIR;
        } else {
            process.env.CLAUDE_CONFIG_DIR = saved;
        }
    }
    const questions = fake.messages.filter((message) => message.message === 'Continue this chat on claude.ai?');
    assert.equal(questions.length, 1, 'asked the first time only');
    assert.deepEqual(questions[0].items, ['This chat', 'Every chat']);
    const settings = JSON.parse(fs.readFileSync(path.join(config, 'settings.json'), 'utf8'));
    assert.equal(settings.theme, 'dark', 'other settings kept');
    assert.equal(settings.remoteControlAtStartup, true);
    assert.equal(sent.length, 2);
    for (const entry of sent) {
        assert.match(entry.text, new RegExp(`--resume ${SESSION}`));
        assert.match(entry.text, /--remote-control/);
    }
});

test('#986: Cancel on the claude.ai question runs nothing and changes nothing', async () => {
    const config = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chats-claude-'));
    const sent = [];
    const fake = createFakeVscode({
        overrides: {
            workspace: workspace(),
            window: { createTerminal: () => ({ show() {}, sendText: (text) => sent.push(text), dispose() {} }) },
        },
    });
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = config;
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const share = requireOut('features/ai-agents/commands/claudeSessionCommands.js');
            await share.continueOnClaudeAi(SESSION); // no answer queued: the dialog was dismissed
        });
    } finally {
        if (saved === undefined) {
            delete process.env.CLAUDE_CONFIG_DIR;
        } else {
            process.env.CLAUDE_CONFIG_DIR = saved;
        }
    }
    assert.deepEqual(sent, []);
    assert.equal(fs.existsSync(path.join(config, 'settings.json')), false);
});

test('#1053: an app link nobody opens is said in words, not dropped silently', async () => {
    const fake = createFakeVscode({
        overrides: {
            workspace: workspace(),
            extensions: { getExtension: (id) => (id === 'anthropic.claude-code' ? { id } : undefined) },
            env: { openExternal: () => Promise.resolve(false) },
        },
    });
    await withPath(true, () => withFakeVscode(fake, async ({ requireOut }) => {
        const { openTargets } = requireOut('core/chat-sync/openTargets.js');
        const target = openTargets('claude', SESSION, { uriScheme: 'vscode' }).find((entry) => entry.id === 'claude-vscode');
        fake.queueAnswer({ label: target.label, target }); // the quick pick answers with that entry
        const commands = requireOut('features/ai-agents/commands/agentChatsCommands.js');
        await commands.openIn(chat());
    }));
    assert.equal(fake.messages.length, 1, JSON.stringify(fake.messages));
    assert.equal(fake.messages[0].kind, 'warning');
    assert.match(fake.messages[0].message, /^Claude Code for VS Code did not open the chat/);
});
