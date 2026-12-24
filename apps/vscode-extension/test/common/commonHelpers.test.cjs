'use strict';

// #1245: the shared helpers of src/core/common. Containment is a security
// check for most of its callers, so its table covers both platforms.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const common = path.join(__dirname, '..', '..', 'out', 'core', 'common');
const { relativeInside, slashPathInside, isSameOrInside, isBelow } = require(path.join(common, 'containment.js'));
const { escapeHtml } = require(path.join(common, 'escapeHtml.js'));
const { replaceFile, renameWithRetry } = require(path.join(common, 'replaceFile.js'));
const { SerialQueue, KeyedSerialQueue } = require(path.join(common, 'serialTasks.js'));

const CONTAINMENT = [
    // platform, root, candidate, relative (null: outside)
    ['posix', '/a/b', '/a/b', ''],
    ['posix', '/a/b/', '/a/b', ''],
    ['posix', '/a/b', '/a/b/c/d.ts', 'c/d.ts'],
    ['posix', '/a/b', '/a/b/../b/c', 'c'],
    ['posix', '/a/b', '/a', null],
    ['posix', '/a/b', '/a/bc', null],
    ['posix', '/a/b', '/a/b/../c', null],
    ['posix', '/a/b', '/A/b/c', null],
    ['posix', '/a/b', '/a/b/..hidden', null],
    ['posix', '/a/b', '/a/b/.git', '.git'],
    ['posix', '/', '/etc/passwd', 'etc/passwd'],
    ['win32', 'C:\\a', 'C:\\a\\b.ts', 'b.ts'],
    ['win32', 'C:\\a', 'c:\\A\\b.ts', 'b.ts'],
    ['win32', 'C:\\a', 'C:/a/b/c.ts', 'b\\c.ts'],
    ['win32', 'C:\\a', 'D:\\a\\b.ts', null],
    ['win32', 'C:\\a', 'C:\\ab', null],
    ['win32', 'C:\\a', '\\\\server\\share\\a', null],
];

for (const [platform, root, candidate, expected] of CONTAINMENT) {
    test(`containment, ${platform}: ${candidate} in ${root} is ${expected === null ? 'outside' : `"${expected}"`}`, () => {
        assert.equal(relativeInside(root, candidate, path[platform]), expected);
        assert.equal(isSameOrInside(root, candidate, path[platform]), expected !== null);
        assert.equal(isBelow(root, candidate, path[platform]), expected !== null && expected !== '');
    });
}

function scratch(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-common-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test('replaceFile creates the folder, replaces the text and leaves nothing else', async (t) => {
    const dir = path.join(scratch(t), 'new', 'folder');
    const file = path.join(dir, 'state.json');
    await replaceFile(file, 'one');
    await replaceFile(file, 'two');
    assert.equal(fs.readFileSync(file, 'utf8'), 'two');
    assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('replaceFile: many writes at once all succeed and leave one whole text', async (t) => {
    const dir = scratch(t);
    const file = path.join(dir, 'state.json');
    const texts = Array.from({ length: 30 }, (_, index) => String(index).repeat(2000));
    await Promise.all(texts.map((text) => replaceFile(file, text)));
    assert.ok(texts.includes(fs.readFileSync(file, 'utf8')));
    assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('replaceFile that fails reports it and removes its temporary file', async (t) => {
    const dir = scratch(t);
    const target = path.join(dir, 'taken');
    fs.mkdirSync(path.join(target, 'child'), { recursive: true });
    await assert.rejects(replaceFile(target, 'text'));
    assert.deepEqual(fs.readdirSync(dir), ['taken']);
});

test('replaceFile keeps a private file private', { skip: process.platform === 'win32' }, async (t) => {
    const file = path.join(scratch(t), 'keys.json');
    await replaceFile(file, '{}', { mode: 0o600 });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('SerialQueue runs in order, one at a time, and goes on after a failure', async () => {
    const queue = new SerialQueue();
    const log = [];
    const slow = queue.run(async () => { log.push('a+'); await tick(10); log.push('a-'); return 1; });
    const failing = queue.run(async () => { log.push('b'); throw new Error('b failed'); });
    const last = queue.run(() => { log.push('c'); return 3; });
    await assert.rejects(failing, /b failed/);
    assert.deepEqual([await slow, await last], [1, 3]);
    assert.deepEqual(log, ['a+', 'a-', 'b', 'c']);
});

test('KeyedSerialQueue: one key waits for itself, not for another, and is forgotten when empty', async () => {
    const queue = new KeyedSerialQueue();
    const log = [];
    const first = queue.run('x', async () => { log.push('x1+'); await tick(20); log.push('x1-'); throw new Error('x1 failed'); });
    const second = queue.run('x', () => { log.push('x2'); });
    const other = queue.run('y', () => { log.push('y'); });
    assert.equal(queue.size, 2);
    await assert.rejects(first, /x1 failed/);
    await Promise.all([second, other]);
    assert.deepEqual(log, ['x1+', 'y', 'x1-', 'x2']);
    await tick(0);
    assert.equal(queue.size, 0);
});

test('slashPathInside gives forward slashes on both platforms, and null outside', () => {
    assert.equal(slashPathInside('C:\\a', 'c:\\a\\b\\c.ts', path.win32), 'b/c.ts');
    assert.equal(slashPathInside('/a', '/a/b/c.ts', path.posix), 'b/c.ts');
    assert.equal(slashPathInside('/a', '/a', path.posix), '');
    assert.equal(slashPathInside('/a', '/b', path.posix), null);
});

test('escapeHtml leaves nothing that can open a tag or close an attribute', () => {
    assert.equal(escapeHtml(`<a href="x" title='y'>&amp;ñ`), '&#60;a href=&#34;x&#34; title=&#39;y&#39;&#62;&#38;amp;ñ');
});

test('renameWithRetry waits on Windows for a target somebody holds, and gives up at once elsewhere', async (t) => {
    const refused = Object.assign(new Error('held'), { code: 'EPERM' });
    let left = 2;
    let calls = 0;
    t.mock.method(fs.promises, 'rename', async () => { calls += 1; if (left-- > 0) { throw refused; } });
    await renameWithRetry('a', 'b', 'win32');
    assert.equal(calls, 3);
    left = 1;
    await assert.rejects(renameWithRetry('a', 'b', 'linux'), refused);
    left = 1;
    refused.code = 'ENOENT';
    await assert.rejects(renameWithRetry('a', 'b', 'win32'), refused);
});
