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
