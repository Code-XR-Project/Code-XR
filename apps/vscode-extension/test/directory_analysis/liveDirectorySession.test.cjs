'use strict';

/**
 * A directory session while its project changes under it, end to end: the
 * bootstrap, the watchers, the refresh and data.json are the real ones, and
 * the files are really saved, moved and deleted (test/helpers/liveSession.cjs).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { withLiveSession } = require('../helpers/liveSession.cjs');

const LINE = 'x = 1\n';
const skipLinks = process.platform === 'win32' && 'links to files need a special right on Windows';

test('files in links and in folders with a name like a file stay in the analysis after a save', { skip: skipLinks }, async () => {
    await withLiveSession({
        files: { 'a.py': LINE, 'Company.lib/m.py': LINE, 'old.log/n.py': LINE },
        links: { 'link.py': 'a.py' },
    }, async ({ write, settle, rows }) => {
        assert.deepEqual(Object.keys(rows()), ['Company.lib/m.py', 'a.py', 'link.py', 'old.log/n.py']);
        write('a.py', LINE.repeat(2));
        await settle();
        assert.deepEqual(rows(), { 'Company.lib/m.py': 1, 'a.py': 2, 'link.py': 2, 'old.log/n.py': 1 });
    });
});

test('a checkout that changes hundreds of files fits in the command line of Windows', async () => {
    const names = Array.from({ length: 1200 }, (_, index) => `src/some/deeply/nested/package/folder/module_number_${index}.py`);
    await withLiveSession({ files: { 'keep.py': LINE, ...Object.fromEntries(names.slice(0, 600).map((name) => [name, LINE])) }, delayMs: 300 }, async ({ write, until, settle, rows, runs }) => {
        names.forEach((name) => write(name, LINE.repeat(2)));
        await until(() => Object.keys(rows()).length > names.length); // hashing them takes a while
        await settle();
        const now = rows();
        assert.equal(Object.keys(now).length, 1201);
        assert.equal(names.every((name) => now[name] === 2), true);
        for (const args of runs()) {
            assert.ok(args.join(' ').length < 32_000, `a command line of ${args.join(' ').length} characters`);
        }
    });
});

test('a save that arrives while a refresh is failing is not lost', async () => {
    await withLiveSession({ files: { 'a.py': LINE, 'b.py': LINE } }, async ({ write, tune, settle, rows, sleep }) => {
        tune({ fail: true, beforeReadMs: 600 });
        write('a.py', LINE.repeat(2));
        await sleep(350); // its backend run has started, and will fail
        tune({});
        write('b.py', LINE.repeat(3));
        await settle(1200);
        assert.deepEqual(rows(), { 'a.py': 2, 'b.py': 3 });
    });
});

test('data.json is replaced whole when the view is recomputed', async () => {
    await withLiveSession({ files: { 'a.py': LINE } }, async ({ session, coordinator, settle }) => {
        const file = path.join(session.savedFilesPath, 'data.json');
        const before = fs.statSync(file, { bigint: true }).ino;
        await coordinator.forceRefreshModeAndWait(session.id, 'single');
        await settle();
        assert.notEqual(fs.statSync(file, { bigint: true }).ino, before, 'the page that has the file open keeps the old text whole');
        assert.deepEqual(fs.readdirSync(session.savedFilesPath).filter((name) => name.endsWith('.tmp')), []);
    });
});
