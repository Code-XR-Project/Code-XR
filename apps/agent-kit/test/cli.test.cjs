'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadTs } = require('./helpers/loadTs.cjs');

const { parseCommandLine } = loadTs('cli/args.ts');
const cwd = path.resolve('/work/project');

test('no command means help; unknown commands and options are errors', () => {
    assert.equal(parseCommandLine([], cwd).command, 'help');
    assert.match(parseCommandLine(['explode'], cwd).error, /Unknown command/);
    assert.match(parseCommandLine(['analyze', '--fast'], cwd).error, /Unknown option/);
    assert.match(parseCommandLine(['analyze', '--root'], cwd).error, /--root needs a folder/);
    assert.match(parseCommandLine(['status', 'a', 'b'], cwd).error, /Unexpected argument/);
});

test('analyze defaults: deep, opens the browser, root is the current folder', () => {
    const line = parseCommandLine(['analyze'], cwd);
    assert.equal(line.command, 'analyze');
    assert.equal(line.root, cwd);
    assert.equal(line.depth, 'deep');
    assert.equal(line.open, true);
    assert.equal(line.yes, false);
    assert.equal(line.lan, false);
});

test('flags map to their options', () => {
    const line = parseCommandLine(['analyze', '--quick', '--no-open', '--yes', '--lan', '--json', '--verbose'], cwd);
    assert.deepEqual(
        [line.depth, line.open, line.yes, line.lan, line.json, line.verbose],
        ['quick', false, true, true, true, true],
    );
    assert.equal(parseCommandLine(['mcp', '--read-only'], cwd).readOnly, true);
});

test('only analyze opens a browser, and CODEXR_NO_BROWSER=1 turns it off', () => {
    assert.equal(parseCommandLine(['serve'], cwd).open, false);
    assert.equal(parseCommandLine(['analyze'], cwd, { CODEXR_NO_BROWSER: '1' }).open, false);
});

test('CLAUDE_PROJECT_DIR is the default root; --root wins', () => {
    const project = path.resolve('/claude/project');
    assert.equal(parseCommandLine(['status'], cwd, { CLAUDE_PROJECT_DIR: project }).root, project);
    assert.equal(parseCommandLine(['status', '--root', 'other'], cwd, { CLAUDE_PROJECT_DIR: project }).root, path.resolve(cwd, 'other'));
});

test('a target inside the root keeps the root; one outside becomes the root', () => {
    const inside = parseCommandLine(['analyze', 'src'], cwd);
    assert.equal(inside.root, cwd);
    assert.equal(inside.target, path.join(cwd, 'src'));
    const outside = parseCommandLine(['analyze', '/elsewhere/repo'], cwd);
    assert.equal(outside.root, path.resolve('/elsewhere/repo'));
});

test('clean-chats takes --yes and --json, nothing else (#1139)', () => {
    const line = parseCommandLine(['clean-chats', '--yes'], '/work/shop');
    assert.equal(line.command, 'clean-chats');
    assert.equal(line.yes, true);
    assert.ok('error' in parseCommandLine(['clean-chats', 'extra'], '/work/shop'));
    assert.ok('error' in parseCommandLine(['clean-chats', '--hook'], '/work/shop'));
});

test('stop, --hook, --agent-flow and --follow (#1124, #1126)', () => {
    const stop = parseCommandLine(['stop'], cwd);
    assert.equal(stop.command, 'stop');
    assert.equal(stop.hook, false);
    assert.equal(parseCommandLine(['stop', '--hook'], cwd).hook, true);
    assert.match(parseCommandLine(['analyze', '--hook'], cwd).error, /--hook goes with stop/);
    const plain = parseCommandLine(['analyze'], cwd);
    assert.deepEqual([plain.agentFlow, plain.follow], [false, null]);
    const flow = parseCommandLine(['analyze', '--agent-flow'], cwd);
    assert.deepEqual([flow.agentFlow, flow.follow], [true, null]);
    const follow = parseCommandLine(['serve', '--follow', 'codex'], cwd);
    assert.deepEqual([follow.agentFlow, follow.follow], [true, 'codex'], '--follow implies Agent Flow');
    assert.match(parseCommandLine(['analyze', '--follow'], cwd).error, /--follow needs a session/);
    assert.match(parseCommandLine(['analyze', '--follow', '--quick'], cwd).error, /--follow needs a session/);
    assert.match(parseCommandLine(['status', '--agent-flow'], cwd).error, /go with analyze or serve/);
});

test('export takes a folder to analyse and --out, which goes with nothing else (#1148)', () => {
    const line = parseCommandLine(['export', 'src', '--out', 'saved'], cwd);
    assert.deepEqual([line.command, line.target, line.out, line.open], ['export', path.join(cwd, 'src'), path.join(cwd, 'saved'), false]);
    assert.equal(parseCommandLine(['export'], cwd).out, null);
    assert.match(parseCommandLine(['export', '--out'], cwd).error, /--out needs a folder/);
    assert.match(parseCommandLine(['analyze', '--out', 'x'], cwd).error, /--out goes with export/);
});
