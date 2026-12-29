'use strict';

/** Where the agents keep their sessions, as Agent Flow and the chat sync look for them (AI-5, AI-6). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const core = (...parts) => require(path.resolve(__dirname, '..', '..', 'out', 'core', ...parts));
const { discoverClaudeCodeSessions, discoverCodexSessions } = core('agent-flow', 'agentTraceSources.js');
const { claudeCodeSessionRunning, claudeCodeSessionWaiting, interactiveClaudeCodeProcesses } = core('agent-flow', 'claudeCodeSessionRegistry.js');
const { encodeClaudeProjectDir } = core('agent-flow', 'claudeCodeTranscript.js');
const { sessionStoreDirs } = core('chat-sync', 'chatSync.js');

function fixture(t) {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-stores-')));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const root = path.join(home, 'work', 'app');
    fs.mkdirSync(root, { recursive: true });
    const write = (file, entries) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
    };
    return { home, root, write };
}

const codexDay = (home, ...day) => path.join(home, '.codex', 'sessions', ...day);
const rollout = (cwd) => [{ timestamp: '2026-12-01T10:00:00.000Z', type: 'session_meta', payload: { id: 'x', cwd } }];
const prompt = (cwd) => [{ type: 'user', uuid: 'u', cwd, timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'user', content: 'Fix it' } }];

/** Runs `fn` with the variables set (undefined removes one), and puts them back. */
function withEnv(values, fn) {
    const saved = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
    const set = (all) => Object.entries(all).forEach(([name, value]) => { if (value === undefined) { delete process.env[name]; } else { process.env[name] = value; } });
    set(values);
    try { return fn(); } finally { set(saved); }
}

test('Codex: the newest day folders first; Agent Flow reads whole months until it has 60 days, the sync its two newest', (t) => {
    const { home, root, write } = fixture(t);
    const days = (year, month, count) => Array.from({ length: count }, (_, index) => {
        const day = codexDay(home, year, month, String(index + 1).padStart(2, '0'));
        write(path.join(day, `rollout-${year}-${month}-${index + 1}.jsonl`), rollout(root));
        return day;
    });
    days('2025', '12', 3);
    days('2026', '10', 31);
    days('2026', '11', 30);
    const december = days('2026', '12', 1);
    fs.mkdirSync(codexDay(home, '2026', 'notes'), { recursive: true });
    const found = discoverCodexSessions(root, { home, codexHome: path.join(home, '.codex'), limit: 200 }).map((source) => source.id);
    assert.equal(found.length, 62, 'December (1), November (30) and the whole of October (31); not 2025');
    assert.ok(found.includes('codex:rollout-2026-10-1') && !found.some((id) => id.includes('2025')));
    assert.deepEqual(sessionStoreDirs('codex', root, { home, env: {} }), [path.join(home, '.codex'), december[0], codexDay(home, '2026', '11', '30')]);
    assert.deepEqual(sessionStoreDirs('codex', root, { home: path.join(home, 'empty'), env: {} }), [path.join(home, 'empty', '.codex')]);
});

test('the registry: the pid comes from the record, else from the file name; only the hand-driven sessions name it themselves', (t) => {
    const { home, write } = fixture(t);
    const record = (name, value) => write(path.join(home, 'sessions', name), [value]);
    record('11.json', { pid: 11, sessionId: 'a', cwd: '/a', kind: 'interactive', status: 'busy' });
    record('12.json', { sessionId: 'b', cwd: '/b', kind: 'interactive' });
    record('13.json', { pid: 13, sessionId: 'c', cwd: '/c', kind: 'print' });
    record('14.json', { pid: 99, sessionId: 'd', cwd: '/d', kind: 'interactive' });
    record('15.json', { pid: 15, cwd: '/e', kind: 'interactive' });
    record('16.json', null);
    record('notes.json', { pid: 11, sessionId: 'f', cwd: '/f', kind: 'interactive' });
    fs.writeFileSync(path.join(home, 'sessions', '17.json'), '{"pid":17,"sess');
    const isAlive = (pid) => pid !== 99;
    assert.deepEqual(['a', 'b', 'c', 'd', 'f'].map((id) => claudeCodeSessionRunning(home, id, { isAlive })), [true, true, true, false, false]);
    assert.deepEqual(interactiveClaudeCodeProcesses(home, isAlive), [{ pid: 11, sessionId: 'a', cwd: '/a', status: 'busy' }]);
    assert.equal(claudeCodeSessionRunning(path.join(home, 'none'), 'a', { isAlive }), null);
    assert.deepEqual(interactiveClaudeCodeProcesses(path.join(home, 'none'), isAlive), []);
});

test('#1130 the registry says what a session has stopped for, and a menu of the person is not it', (t) => {
    const { home, write } = fixture(t);
    const told = {
        busy: [{ status: 'busy' }, null],
        permission: [{ status: 'waiting', waitingFor: 'permission prompt' }, 'permission'],
        sandbox: [{ status: 'waiting', waitingFor: 'sandbox request' }, 'permission'],
        question: [{ status: 'waiting', waitingFor: 'input needed' }, 'answer'],
        menu: [{ status: 'waiting', waitingFor: 'dialog open' }, null],
        older: [{ status: 'waiting' }, 'person'],
        stale: [{ status: 'busy', waitingFor: 'permission prompt' }, null],
    };
    Object.entries(told).forEach(([sessionId, [record]], index) => write(path.join(home, 'sessions', `${20 + index}.json`), [{ pid: 20 + index, sessionId, cwd: '/a', kind: 'interactive', ...record }]));
    const waiting = (id, isAlive = () => true) => claudeCodeSessionWaiting(home, id, { isAlive });
    assert.deepEqual(Object.keys(told).map((id) => waiting(id)), Object.values(told).map(([, expected]) => expected));
    assert.equal(waiting('permission', () => false), null, 'the terminal was closed');
    assert.equal(claudeCodeSessionWaiting(path.join(home, 'none'), 'permission'), null);
});

test('CLAUDE_CONFIG_DIR and CODEX_HOME move the folders', (t) => {
    const { home, root, write } = fixture(t);
    write(path.join(home, 'cc', 'projects', encodeClaudeProjectDir(root), 'moved.jsonl'), prompt(root));
    write(path.join(home, 'cx', 'sessions', '2026', '12', '01', 'rollout-moved.jsonl'), rollout(root));
    withEnv({ CLAUDE_CONFIG_DIR: path.join(home, 'cc'), CODEX_HOME: path.join(home, 'cx') }, () => {
        assert.deepEqual(discoverClaudeCodeSessions(root, { home }).map((source) => source.id), ['claude-code:moved']);
        assert.deepEqual(discoverCodexSessions(root, { home }).map((source) => source.id), ['codex:rollout-moved']);
    });
});

test('AI-5: an empty CLAUDE_CONFIG_DIR or CODEX_HOME means the home folder, in Agent Flow as in the sync', (t) => {
    const { home, root, write } = fixture(t);
    write(path.join(home, '.claude', 'projects', encodeClaudeProjectDir(root), 'chat.jsonl'), prompt(root));
    write(path.join(codexDay(home, '2026', '12', '01'), 'rollout-chat.jsonl'), rollout(root));
    withEnv({ CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' }, () => {
        assert.equal(sessionStoreDirs('claude', root, { home })[0], path.join(home, '.claude', 'projects'));
        assert.deepEqual(discoverClaudeCodeSessions(root, { home }).map((source) => source.id), ['claude-code:chat']);
        assert.deepEqual(discoverCodexSessions(root, { home }).map((source) => source.id), ['codex:rollout-chat']);
    });
});
