'use strict';

/** #1152: what each prompt changed, however it was changed, from Git trees of our own. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadTs } = require('./helpers/loadTs.cjs');

const { TurnSnapshots } = loadTs('runtime/turnSnapshots.ts');

function repository() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-turns-'));
    const root = path.join(base, 'shop');
    const dir = path.join(base, 'kit', 'turns');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });
    const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    write('.gitignore', 'out/\n');
    write('src/a.py', 'a = 1\n');
    write('src/gone.py', 'def gone():\n    return "a function long enough to be found again"\n');
    git('add', '.');
    git('commit', '-qm', 'first');
    return { root, dir, git, write, turns: new TurnSnapshots(root, dir) };
}

const named = (turn) => turn.files.map((file) => [file.path, file.before, file.after]).sort();

test('a turn is what changed since its prompt: not what was already changed, staged or not, nor ignored files', async () => {
    const f = repository();
    f.turns.enable();
    f.write('src/mine.py', 'mine\n');
    f.write('src/a.py', 'a = 2\n');
    f.git('add', 'src/a.py');
    await f.turns.promptSent('chat-1', 'first\n  prompt');
    f.write('src/a.py', 'a = 3\n');
    f.write('src/new file.py', 'new\n');
    fs.mkdirSync(path.join(f.root, 'out'));
    f.write('out/built.js', 'built\n');
    fs.writeFileSync(path.join(f.root, 'logo.png'), Buffer.from([1, 0, 2]));
    const status = f.git('status', '--porcelain');
    const objects = f.git('count-objects');
    const turn = await f.turns.turn('chat-1', 1);
    assert.equal(turn.prompt, 'first prompt');
    assert.equal(turn.complete, true);
    assert.deepEqual(named(turn), [['src/a.py', 'a = 2\n', 'a = 3\n'], ['src/new file.py', null, 'new\n']]);
    assert.deepEqual(turn.unmeasured, ['logo.png']);
    assert.equal(f.git('status', '--porcelain'), status, 'the index of the repository is as it was');
    assert.equal(f.git('count-objects'), objects, 'and so are its objects');
});

test('each prompt has its own changes; a commit in the middle hides none, and a moved file is one change', async () => {
    const f = repository();
    f.turns.enable();
    await f.turns.promptSent('chat-1', 'one');
    f.write('src/a.py', 'a = 2\n');
    f.git('commit', '-qam', 'by Claude');
    await f.turns.promptSent('chat-1', '/code-xr turn');
    await f.turns.promptSent('chat-1', '<task-notification> done');
    await f.turns.promptSent('chat-1', 'two');
    fs.renameSync(path.join(f.root, 'src/gone.py'), path.join(f.root, 'src/kept.py'));
    assert.deepEqual((await f.turns.turn('chat-1', 1)).files.map((file) => [file.oldPath, file.path]), [['src/gone.py', 'src/kept.py']]);
    assert.deepEqual(named(await f.turns.turn('chat-1', 2)), [['src/a.py', 'a = 1\n', 'a = 2\n']]);
    assert.equal(await f.turns.turn('chat-1', 3), null);
    // Another process (the chat resumed) knows them too.
    assert.equal((await new TurnSnapshots(f.root, f.dir).turn('chat-1', 2)).prompt, 'one');
    f.turns.forget(['chat-1', '../..']);
    assert.deepEqual(fs.readdirSync(f.dir), []);
});

test('nothing is kept before the first /code-xr, outside Git, or for an id that is not one', async () => {
    const f = repository();
    await f.turns.promptSent('chat-1', 'one');
    assert.equal(fs.existsSync(f.dir), false);
    f.turns.enable();
    await f.turns.promptSent('../chat', 'one');
    assert.deepEqual(fs.readdirSync(f.dir), []);
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-plain-'));
    const outside = new TurnSnapshots(plain, f.dir);
    await outside.promptSent('chat-2', 'one');
    assert.equal(await outside.turn('chat-2', 1), null);
});

test('a project that is a folder of the repository only sees its own files', async () => {
    const f = repository();
    const turns = new TurnSnapshots(path.join(f.root, 'src'), f.dir);
    turns.enable();
    await turns.promptSent('chat-1', 'one');
    f.write('src/a.py', 'a = 2\n');
    f.write('top.py', 'top\n');
    assert.deepEqual(named(await turns.turn('chat-1', 1)), [['a.py', 'a = 1\n', 'a = 2\n']]);
});

test('#1264: a second window that starts does not take away the chat whose first prompt is being kept; one unused for a week goes', async () => {
    const f = repository();
    f.turns.enable();
    const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
    fs.mkdirSync(path.join(f.dir, 'old', 'objects'), { recursive: true });
    fs.writeFileSync(path.join(f.dir, 'old', 'turns.json'), '[]');
    fs.utimesSync(path.join(f.dir, 'old', 'turns.json'), old, old);
    fs.utimesSync(path.join(f.dir, 'old'), old, old);
    // As the first window has it before Git ends: a folder without its turns.json.
    fs.mkdirSync(path.join(f.dir, 'chat-1', 'objects'), { recursive: true });
    await new TurnSnapshots(f.root, f.dir).promptSent('chat-2', 'from the second window');
    assert.deepEqual(fs.readdirSync(f.dir).sort(), ['chat-1', 'chat-2']);
});

test('#1264: a lock left by a Git that was killed does not end the turns of the chat; a new one is somebody\'s', async () => {
    const f = repository();
    f.turns.enable();
    await f.turns.promptSent('chat-1', 'one');
    const lock = path.join(f.dir, 'chat-1', 'index.lock');
    fs.writeFileSync(lock, '');
    const before = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, before, before);
    f.write('src/a.py', 'a = 2\n');
    assert.deepEqual(named(await f.turns.turn('chat-1', 1)), [['src/a.py', 'a = 1\n', 'a = 2\n']]);
    fs.writeFileSync(lock, '');
    await assert.rejects(f.turns.turn('chat-1', 1), /index\.lock/);
    assert.equal(fs.existsSync(lock), true);
});

test('#1328: of many untracked files the small ones are kept, up to a limit; the others are never told as new', async () => {
    const f = repository();
    f.turns.enable();
    for (let i = 0; i < 40; i += 1) {
        f.write(`data-${i}.bin`, randomBytes(1024 * 1024));
    }
    f.write('src/mine.py', 'mine\n');
    await f.turns.promptSent('chat-1', 'one');
    const kept = fs.readdirSync(path.join(f.dir, 'chat-1'), { recursive: true }).reduce((sum, file) => sum + fs.statSync(path.join(f.dir, 'chat-1', file)).size, 0);
    assert.ok(kept < 25 * 1024 * 1024, `${kept} bytes`);
    f.write('src/mine.py', 'changed\n');
    f.write('src/new.py', 'new\n');
    for (let i = 0; i < 2; i += 1) {
        // The chat resumed in another process knows what was left out.
        const turn = await new TurnSnapshots(f.root, f.dir).turn('chat-1', 1);
        assert.deepEqual(named(turn), [['src/mine.py', 'mine\n', 'changed\n'], ['src/new.py', null, 'new\n']]);
        assert.deepEqual(turn.unmeasured, []);
    }
});

test('#1328: source code is kept before anything else, and a file that is not kept is named when it changes', async () => {
    const f = repository();
    f.turns.enable();
    for (let i = 0; i < 250; i += 1) {
        f.write(`data-${i}.bin`, randomBytes(100 * 1024));
    }
    const long = 'line of code\n'.repeat(12_000);
    f.write('src/long.js', long);
    await f.turns.promptSent('chat-1', 'one');
    f.write('src/long.js', `${long}more\n`);
    f.write('data-249.bin', randomBytes(1024));
    f.write('video.bin', randomBytes(3 * 1024 * 1024));
    fs.rmSync(path.join(f.root, 'data-248.bin'));
    const said = async (back) => { const { files, unmeasured } = await f.turns.turn('chat-1', back); return [files.map((file) => file.path), unmeasured.sort()]; };
    const changed = [['src/long.js'], ['data-248.bin', 'data-249.bin', 'video.bin']];
    // Which of the 250 are kept depends on the order Git lists them in: the changed ones are named either way.
    const names = ([files, others]) => [...files, ...others].sort();
    assert.deepEqual(names(await said(1)), changed.flat().sort());
    assert.deepEqual(names(await said(1)), changed.flat().sort(), 'asking changes nothing');
    await f.turns.promptSent('chat-1', 'two');
    assert.deepEqual(names(await said(1)), []);
    assert.deepEqual(names(await said(2)), changed.flat().sort());
    assert.deepEqual((await said(2))[0], ['src/long.js']);
});

test('#1328: ignoring the files that were left out does not change them, and asking twice keeps no more of them', async () => {
    const f = repository();
    f.turns.enable();
    fs.mkdirSync(path.join(f.root, 'data'));
    const files = (from, to) => { for (let i = from; i < to; i += 1) { f.write(`data/${i}.bin`, randomBytes(1024 * 1024)); } };
    const size = () => fs.readdirSync(path.join(f.dir, 'chat-1'), { recursive: true }).reduce((sum, file) => sum + fs.statSync(path.join(f.dir, 'chat-1', file)).size, 0);
    files(0, 25);
    if (process.platform !== 'win32') { fs.symlinkSync('itself', path.join(f.root, 'itself')); }
    await f.turns.promptSent('chat-1', 'one');
    files(25, 70);
    const first = await f.turns.turn('chat-1', 1);
    const kept = size();
    const second = await f.turns.turn('chat-1', 1);
    assert.equal(size(), kept);
    const names = (turn) => [...turn.files.map((file) => file.path), ...turn.unmeasured].sort();
    assert.equal(names(first).length, 45);
    assert.deepEqual(names(second), names(first));
    await f.turns.promptSent('chat-1', 'two');
    f.write('.gitignore', 'out/\ndata/\n');
    assert.deepEqual(names(await f.turns.turn('chat-1', 1)), ['.gitignore']);
});

test('#1328: a kept file that the project ignores later is nobody\'s change, and one that grows is named, not copied', async () => {
    const f = repository();
    f.turns.enable();
    f.write('src/built.js', 'one\n');
    f.write('app.log', 'small\n');
    f.write('followed.log', 'x\n');
    f.git('add', 'followed.log');
    f.git('commit', '-qm', 'log');
    await f.turns.promptSent('chat-1', 'one');
    f.write('src/built.js', 'two\n');
    f.write('followed.log', 'y\n');
    f.write('.gitignore', 'out/\nsrc/built.js\nfollowed.log\n');
    f.write('app.log', randomBytes(6 * 1024 * 1024));
    f.write('src/a.py', randomBytes(3 * 1024 * 1024));
    const turn = await f.turns.turn('chat-1', 1);
    assert.deepEqual(turn.files.map(({ path: file }) => file).sort(), ['.gitignore', 'followed.log']);
    assert.deepEqual([...turn.unmeasured].sort(), ['app.log', 'src/a.py']);
    const size = fs.readdirSync(path.join(f.dir, 'chat-1'), { recursive: true }).reduce((sum, file) => sum + fs.statSync(path.join(f.dir, 'chat-1', file)).size, 0);
    assert.ok(size < 1024 * 1024, `${size} bytes`);
    await f.turns.promptSent('chat-1', 'two');
    assert.deepEqual((await f.turns.turn('chat-1', 1)).unmeasured, [], 'told once');
    fs.rmSync(path.join(f.root, 'app.log'));
    f.write('src/a.py', 'small again\n');
    const back = await f.turns.turn('chat-1', 1);
    assert.deepEqual([back.files.map(({ path: file }) => file).sort(), back.unmeasured], [['app.log', 'src/a.py'], []]);
});

test('#1328: big files in a conflict, written again unchanged, in a subfolder or where a folder was', async () => {
    const big = () => randomBytes(3 * 1024 * 1024);
    const f = repository();
    fs.mkdirSync(path.join(f.root, 'app/lib'), { recursive: true });
    f.write('app/lock.json', '{}\n');
    f.write('app/same.json', randomBytes(3 * 1024 * 1024));
    f.write('app/lib/a.js', 'a\n');
    f.git('add', '.');
    f.git('commit', '-qm', 'one');
    f.git('checkout', '-qb', 'other');
    f.write('app/lock.json', big());
    f.git('commit', '-qam', 'theirs');
    f.git('checkout', '-q', '-');
    f.write('app/lock.json', big());
    f.git('commit', '-qam', 'ours');
    assert.throws(() => f.git('merge', '-q', 'other'));

    const dir = path.join(f.dir, 'app');
    const app = new TurnSnapshots(path.join(f.root, 'app'), dir);
    app.enable();
    await app.promptSent('chat-1', 'one');
    assert.equal(app.count('chat-1'), 1, 'kept in the middle of a merge');
    const sizeOf = () => fs.readdirSync(dir, { recursive: true }).reduce((sum, file) => sum + fs.statSync(path.join(dir, file)).size, 0);
    const before = sizeOf();
    const same = path.join(f.root, 'app/same.json');
    const content = fs.readFileSync(same);
    fs.rmSync(same);
    fs.writeFileSync(same, content);
    fs.utimesSync(same, 1, 1);
    f.write('app/lock.json', big());
    fs.rmSync(path.join(f.root, 'app/lib'), { recursive: true });
    f.write('app/lib', 'a file\n');
    await app.promptSent('chat-1', 'two');
    assert.equal(app.count('chat-1'), 2);
    assert.ok(sizeOf() - before < 1024 * 1024, 'the big one is not copied');
    const turn = await app.turn('chat-1', 2);
    assert.deepEqual([turn.files.map(({ path: file }) => file).sort(), turn.unmeasured], [['lib', 'lib/a.js'], ['lock.json']]);
});
