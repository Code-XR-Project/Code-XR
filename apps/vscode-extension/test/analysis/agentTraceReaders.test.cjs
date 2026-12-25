'use strict';

/** Reading the agents' chats when they are many, very long, cut or half written (#1265, #1266, #1267). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const core = (...parts) => require(path.resolve(__dirname, '..', '..', 'out', 'core', ...parts));
const { discoverClaudeCodeSessions, discoverCodexSessions } = core('agent-flow', 'agentTraceSources.js');

function fixture(t) {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-readers-')));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const line = (entry) => `${JSON.stringify(entry)}\n`;
    let clock = Date.now() / 1000 - 10_000;
    /** Each file is newer than the one before. */
    const write = (file, text) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
        clock += 1;
        fs.utimesSync(file, clock, clock);
        return file;
    };
    const claude = (cwd, name, text = 'Fix it') => write(path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${name}.jsonl`), line({ type: 'user', uuid: 'u', cwd, timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'user', content: text } }));
    const codex = (cwd, name, instructions = '') => write(path.join(home, '.codex', 'sessions', '2026', '12', '01', `rollout-${name}.jsonl`), line({ timestamp: '2026-12-01T10:00:00.000Z', type: 'session_meta', payload: { id: name, instructions, cwd } }));
    return { home, line, write, claude, codex, options: { home, codexHome: path.join(home, '.codex') }, root: path.join(home, 'work', 'shop') };
}

/** Bytes that `fn` reads from files. */
function bytesRead(fn) {
    const { readSync } = fs;
    let bytes = 0;
    fs.readSync = (...args) => { const read = readSync(...args); bytes += read; return read; };
    try { fn(); } finally { fs.readSync = readSync; }
    return bytes;
}

test('#1265 newer chats of a sibling folder hide none of the project\'s, in Claude Code or in Codex', (t) => {
    const { root, options, claude, codex } = fixture(t);
    claude(root, 'mine', 'Mine');
    codex(root, 'mine');
    for (let i = 0; i < 40; i += 1) { claude(`${root}-old`, `other-${i}`); }
    for (let i = 0; i < 240; i += 1) { codex(`${root}-old`, `other-${i}`); }
    assert.deepEqual(discoverClaudeCodeSessions(root, options).map((source) => source.label()), ['Mine']);
    assert.deepEqual(discoverCodexSessions(root, options).map((source) => source.id), ['codex:rollout-mine']);
    assert.equal(discoverClaudeCodeSessions(`${root}-old`, options).length, 25, 'the sibling still has its own, newest ones');
    assert.equal(discoverClaudeCodeSessions(`${root}-old`, options)[0].id, 'claude-code:other-39');
});

test('#1267 listing again reads nothing, however many chats there are', (t) => {
    const { root, options, claude, codex } = fixture(t);
    for (let i = 0; i < 25; i += 1) { claude(root, `mine-${i}`); }
    for (let i = 0; i < 300; i += 1) { codex(path.join(root, '..', `p${i}`), String(i)); }
    const list = () => { discoverClaudeCodeSessions(root, options); discoverCodexSessions(root, options); };
    assert.ok(bytesRead(list) > 0);
    assert.equal(bytesRead(list), 0);
});

test('#1266 a Codex chat whose first line is long is in the first list', (t) => {
    const { root, options, codex } = fixture(t);
    codex(root, 'long', 'x'.repeat(200 * 1024));
    assert.equal(discoverCodexSessions(root, options).length, 1);
});
