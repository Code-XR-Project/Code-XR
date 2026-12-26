'use strict';

/**
 * `/code-xr clean-chats` and `codexr clean-chats` (#1139), on the built kit:
 * the clean_chats tool only counts until it gets confirm: true, the command
 * line asks unless --yes, and neither deletes the asking chat or a live one.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { startMcp, textOf, KIT_BIN } = require('./helpers/mcpClient.cjs');

const skip = fs.existsSync(KIT_BIN) ? false : 'dist/codexr.js is not built (npm run build)';
const encode = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');

/** A project with three Claude Code chats: an old one, a live one and the asking one. */
function fixture() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-kit-chats-'));
    const root = path.join(base, 'shop');
    fs.mkdirSync(root);
    const claudeDir = path.join(base, 'claude');
    const dir = path.join(claudeDir, 'projects', encode(root));
    fs.mkdirSync(dir, { recursive: true });
    const write = (id, ageMs) => {
        const file = path.join(dir, `${id}.jsonl`);
        fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: root, sessionId: id })}\n`);
        const at = (Date.now() - ageMs) / 1000;
        fs.utimesSync(file, at, at);
        return file;
    };
    return {
        root, claudeDir, home: path.join(base, 'codexr-home'),
        old: write('old-1', 60 * 60 * 1000), live: write('live-1', 5000), self: write('self-1', 1000),
    };
}

test('clean_chats counts first and deletes only with confirm: true, keeping this chat and live ones', { skip }, async () => {
    const f = fixture();
    const client = startMcp({ root: f.root, env: { CODEXR_HOME: f.home, CLAUDE_CONFIG_DIR: f.claudeDir, CLAUDE_CODE_SESSION_ID: '' } });
    try {
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        const tool = (await client.request('tools/list', {})).result.tools.find((entry) => entry.name === 'clean_chats');
        assert.equal(tool.annotations.destructiveHint, true);
        const preview = await client.call('clean_chats', { except_session: 'self-1' });
        assert.match(textOf(preview), /^1 Claude Code chat of .+ would be deleted .* Kept: this chat and 1 live one\. Nothing is deleted until the person confirms\.$/);
        assert.equal(preview.structuredContent.confirmed, false);
        assert.deepEqual(preview.structuredContent.toDelete.map((chat) => chat.sessionId), ['old-1']);
        assert.deepEqual(preview.structuredContent.skipped.map((skip) => [skip.sessionId, skip.reason]).sort(), [['live-1', 'live'], ['self-1', 'excepted']]);
        assert.ok(fs.existsSync(f.old), 'nothing deleted without confirm');
        const done = await client.call('clean_chats', { except_session: 'self-1', confirm: true });
        assert.match(textOf(done), /^Deleted 1 Claude Code chat of /);
        assert.equal(fs.existsSync(f.old), false);
        assert.ok(fs.existsSync(f.live) && fs.existsSync(f.self));
    } finally {
        await client.close();
    }
});

test('codexr clean-chats asks (no terminal: it refuses), --yes deletes; the running chat is kept', { skip }, () => {
    const f = fixture();
    const run = (...args) => spawnSync(process.execPath, [KIT_BIN, 'clean-chats', '--root', f.root, ...args], {
        env: { ...process.env, CODEXR_HOME: f.home, CLAUDE_CONFIG_DIR: f.claudeDir, CLAUDE_CODE_SESSION_ID: 'self-1' },
        encoding: 'utf8', input: '',
    });
    const refused = run();
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /1 Claude Code chat of .+ would be deleted/);
    assert.match(refused.stderr, /pass --yes/);
    assert.ok(fs.existsSync(f.old));
    const agreed = run('--yes');
    assert.equal(agreed.status, 0, agreed.stderr);
    assert.match(agreed.stdout, /^Deleted 1 Claude Code chat of .+ Kept: this chat and 1 live one\.\n$/);
    assert.equal(fs.existsSync(f.old), false);
    assert.ok(fs.existsSync(f.live) && fs.existsSync(f.self));
    const again = run();
    assert.equal(again.status, 0);
    assert.match(again.stdout, /^No Claude Code chat of .+ to delete\./);
});
