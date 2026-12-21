'use strict';

/**
 * Deleting a repository's Claude Code chats (#1139): which transcripts are
 * the repository's, and that the chat asking and the live ones are kept.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { listClaudeCodeChats, deleteClaudeCodeChats } = require(path.join(projectRoot, 'out', 'core', 'agent-flow', 'claudeCodeChats.js'));
const { encodeClaudeProjectDir } = require(path.join(projectRoot, 'out', 'core', 'agent-flow', 'claudeCodeTranscript.js'));

const HOUR = 60 * 60 * 1000;

/** A config dir with chats of `root` (old, live, self), one of a sub-folder, one of a colliding name and one of another project. */
function fixture() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-chats-'));
    const root = path.join(base, 'work', 'shop');
    const claudeDir = path.join(base, 'claude');
    const write = (cwd, id, ageMs, dirName = encodeClaudeProjectDir(cwd)) => {
        const dir = path.join(claudeDir, 'projects', dirName);
        fs.mkdirSync(path.join(dir, id, 'subagents'), { recursive: true });
        const file = path.join(dir, `${id}.jsonl`);
        fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd, sessionId: id, message: { role: 'user', content: 'hi' } })}\n`);
        fs.writeFileSync(path.join(dir, id, 'subagents', 'agent-a.jsonl'), '{}\n');
        const at = (Date.now() - ageMs) / 1000;
        fs.utimesSync(file, at, at);
        return file;
    };
    const files = {
        old: write(root, 'old-1', 2 * HOUR),
        older: write(path.join(root, 'apps', 'web'), 'sub-1', 3 * HOUR),
        live: write(root, 'live-1', 10 * 1000),
        self: write(root, 'self-1', 1000),
        // `/work/shop-2` encodes to a folder starting with the root's: its recorded cwd says it is not ours.
        sibling: write(`${root}-2`, 'sib-1', 2 * HOUR),
        other: write(path.join(base, 'elsewhere'), 'other-1', 2 * HOUR),
    };
    return { root, claudeDir, files };
}

test('the chats of a repository are those whose cwd is the root or inside it', () => {
    const { root, claudeDir } = fixture();
    const chats = listClaudeCodeChats({ root, claudeDir });
    assert.deepEqual(chats.map((chat) => chat.sessionId), ['self-1', 'live-1', 'old-1', 'sub-1']);
    assert.deepEqual(chats.map((chat) => chat.live), [true, true, false, false]);
});

test('a dry run deletes nothing and says what would go', () => {
    const { root, claudeDir, files } = fixture();
    const result = deleteClaudeCodeChats({ root, claudeDir, sessionIds: 'all', exceptSessionId: 'self-1', dryRun: true });
    assert.deepEqual(result, { deleted: ['old-1', 'sub-1'], keptLive: ['live-1'], keptSelf: 'self-1', failed: [] });
    for (const file of Object.values(files)) {
        assert.ok(fs.existsSync(file));
    }
});

test('deleting removes the transcript and its folder, never the asking chat, a live one or another project\'s', () => {
    const { root, claudeDir, files } = fixture();
    const result = deleteClaudeCodeChats({ root, claudeDir, sessionIds: 'all', exceptSessionId: 'self-1' });
    assert.deepEqual(result.deleted, ['old-1', 'sub-1']);
    assert.equal(fs.existsSync(files.old), false);
    assert.equal(fs.existsSync(files.old.replace(/\.jsonl$/, '')), false, 'the sub-agents folder goes with it');
    assert.equal(fs.existsSync(files.older), false);
    for (const kept of [files.live, files.self, files.sibling, files.other]) {
        assert.ok(fs.existsSync(kept), `${kept} is kept`);
    }
});

test('a list of session ids deletes only those', () => {
    const { root, claudeDir, files } = fixture();
    const result = deleteClaudeCodeChats({ root, claudeDir, sessionIds: ['sub-1', 'other-1', 'live-1'] });
    assert.deepEqual(result, { deleted: ['sub-1'], keptLive: ['live-1'], keptSelf: null, failed: [] });
    assert.ok(fs.existsSync(files.old));
    assert.ok(fs.existsSync(files.other));
});

test('no Claude Code folder means no chats', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-chats-none-'));
    assert.deepEqual(listClaudeCodeChats({ root: base, claudeDir: path.join(base, 'missing') }), []);
});
