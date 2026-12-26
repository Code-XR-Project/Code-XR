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

const { withLiveSession, skipFolderReplacedAtOnce } = require('../helpers/liveSession.cjs');

const LINE = 'x = 1\n';
const skipLinks = process.platform === 'win32' && 'links to files need a special right on Windows';

test('saving a file changes that file only: nothing the analysis left out comes in, and nothing moves', async () => {
    const files = { 'a.py': LINE, 'b.ts': LINE, 'style.css': 'a {}\n', 'view.jsx': LINE, 'lib/z.py': LINE };
    await withLiveSession({ files }, async ({ write, settle, rows }) => {
        assert.deepEqual(Object.keys(rows()), ['a.py', 'b.ts', 'lib/z.py']);
        write('a.py', LINE.repeat(3));
        await settle();
        assert.equal(JSON.stringify(rows()), JSON.stringify({ 'a.py': 3, 'b.ts': 1, 'lib/z.py': 1 }));

        // A file left out joins when the person works on it, as before.
        write('view.jsx', LINE.repeat(2));
        await settle();
        assert.equal(rows()['view.jsx'], 2);
        assert.equal(rows()['style.css'], undefined);
    });
});

test('over the file limit of the analysis, a save does not bring in the rest of the project', async () => {
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`f${String(index).padStart(2, '0')}.py`, LINE]));
    await withLiveSession({ files, control: { limit: 10 } }, async ({ write, settle, rows, runs }) => {
        write('f03.py', LINE.repeat(2));
        await settle();
        assert.equal(Object.keys(rows()).length, 10);
        assert.equal(runs().at(-1).length, 1, 'only the saved file is analysed again');
    });
});

test('a file saved while the first analysis runs, or before the watcher starts, is analysed again', async () => {
    const files = { 'a.py': LINE, 'b.py': LINE, 'c.py': LINE };
    await withLiveSession({
        files,
        control: { fullMs: 500 },
        duringLaunch: async ({ write }) => {
            await new Promise((resolve) => setTimeout(resolve, 350)); // read already, not finished
            write('a.py', LINE.repeat(4));
            write('new.py', LINE.repeat(2));
        },
        launched: ({ write }) => write('b.py', LINE.repeat(5)),
    }, async ({ settle, rows }) => {
        await settle();
        assert.deepEqual(rows(), { 'a.py': 4, 'b.py': 5, 'c.py': 1, 'new.py': 2 });
    });
});

test('a folder that is deleted and written again is still followed', { skip: skipFolderReplacedAtOnce }, async () => {
    await withLiveSession({ files: { 'a.py': LINE, 'pkg/sub/b.py': LINE }, delayMs: 250 }, async ({ write, at, settle, rows }) => {
        fs.rmSync(at('pkg'), { recursive: true });
        write('pkg/sub/b.py', LINE.repeat(2));
        await settle();
        assert.equal(rows()['pkg/sub/b.py'], 2);
        write('pkg/sub/b.py', LINE.repeat(3));
        await settle();
        assert.equal(rows()['pkg/sub/b.py'], 3);
    });
});

test('a folder with a name like a skipped file is followed when it is new, and when it is replaced', { skip: skipFolderReplacedAtOnce }, async () => {
    await withLiveSession({ files: { 'a.py': 'x\n', 'Company.lib/c.ts': 'x\n' } }, async ({ at, write, settle, rows }) => {
        write('New.lib/n.ts', 'x\n');
        await settle();
        assert.equal(rows()['New.lib/n.ts'], 1, 'a new folder');
        fs.rmSync(at('Company.lib'), { recursive: true });
        write('Company.lib/c.ts', 'x\nx\n');
        await settle();
        write('Company.lib/c.ts', 'x\nx\nx\n');
        await settle();
        assert.equal(rows()['Company.lib/c.ts'], 3, 'a save in the replaced folder');
    });
});

test('the analysed folder goes away and comes back: the analysis waits for it', { skip: skipFolderReplacedAtOnce }, async () => {
    await withLiveSession({ files: { 'a.py': LINE } }, async ({ root, write, settle, rows, sleep }) => {
        fs.rmSync(root, { recursive: true });
        await settle();
        assert.deepEqual(rows(), { 'a.py': 1 });
        write('a.py', LINE.repeat(2));
        await sleep(2300);
        await settle();
        assert.deepEqual(rows(), { 'a.py': 2 });
        write('a.py', LINE.repeat(3));
        await settle();
        assert.deepEqual(rows(), { 'a.py': 3 });
    });
});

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

test('new files are not stored with zeros when the backend fails: they wait for the next change', async () => {
    await withLiveSession({ files: { 'a.py': LINE } }, async ({ write, tune, settle, rows }) => {
        tune({ fail: true });
        write('b.py', LINE.repeat(2));
        await settle();
        assert.deepEqual(rows(), { 'a.py': 1 });
        tune({});
        write('c.py', LINE);
        await settle();
        assert.deepEqual(rows(), { 'a.py': 1, 'b.py': 2, 'c.py': 1 });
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

/** A rebase right after a save: `a.py` is away while the backend reads it, and back as it was before a listing sees that. */
async function saveAndRebase({ write, at, until, sleep, runs }, saved) {
    const before = runs().length;
    saved.forEach((file) => write(file, LINE.repeat(3)));
    await until(() => runs().length > before); // the backend runs, and has not read the files yet
    fs.rmSync(at('a.py'));
    await sleep(700);
    write('a.py', LINE.repeat(3));
}
const REBASE = { files: { 'a.py': LINE, 'b.py': LINE }, delayMs: 1000, control: { beforeReadMs: 400 } };

test('a saved file that a rebase takes away while it is read gets its numbers', async () => {
    for (const saved of [['a.py'], ['a.py', 'b.py']]) {
        await withLiveSession(REBASE, async (live) => {
            await saveAndRebase(live, saved);
            await live.settle();
            assert.deepEqual(live.rows(), { 'a.py': 3, 'b.py': saved.length > 1 ? 3 : 1 }, saved.join());
            assert.deepEqual(live.fake.messages.filter(({ kind }) => kind === 'error'), []);
        });
    }
});

test('the analysis of one file follows it when a rebase takes it away while it is read', async () => {
    await withLiveSession({ ...REBASE, target: 'a.py' }, async (live) => {
        await saveAndRebase(live, ['a.py']);
        await live.settle();
        assert.equal(live.data()[0]?.totalLines, 3);
        assert.deepEqual(live.fake.messages.filter(({ kind }) => kind === 'error'), []);
    });
});

test('a saved file that has other content for a moment while it is read gets its numbers', async () => {
    // As with git stash and git stash pop: every listing finds the content that was saved.
    for (const target of ['', 'a.py']) {
        await withLiveSession({ ...REBASE, target }, async ({ write, until, runs, sleep, settle, data }) => {
            const before = runs().length;
            write('a.py', LINE.repeat(3));
            await until(() => runs().length > before);
            write('a.py', LINE);
            await sleep(700);
            write('a.py', LINE.repeat(3));
            await settle();
            assert.equal(data()[0]?.totalLines, 3, target || 'folder');
        });
    }
});

test('the page of one file is not emptied while the file is away', async () => {
    await withLiveSession({ ...REBASE, target: 'a.py' }, async (live) => {
        let emptied = false;
        const looking = setInterval(() => { emptied ||= live.data().length === 0; }, 10);
        await saveAndRebase(live, ['a.py']);
        await live.settle();
        clearInterval(looking);
        assert.equal(emptied, false);
        assert.equal(live.data()[0]?.totalLines, 3);
    });
});

test('a disk whose clock is ahead does not make the analysis run for ever', async () => {
    for (const target of ['', 'a.py']) {
        await withLiveSession({ files: { 'a.py': LINE, 'b.py': LINE }, target }, async ({ write, until, runs, sleep, data }) => {
            const { now } = Date;
            Date.now = () => now() - 3_600_000; // the files of a server that is an hour ahead
            try {
                write('a.py', LINE.repeat(2));
                await until(() => data()[0]?.totalLines === 2);
                await sleep(700);
                const before = runs().length;
                await sleep(1500);
                assert.equal(runs().length, before, target || 'folder');
            } finally {
                Date.now = now;
            }
        });
    }
});

test('a tool that writes the same text again and again does not make the analysis run each time', async () => {
    for (const target of ['', 'a.py']) {
        await withLiveSession({ files: { 'a.py': LINE, 'b.py': LINE }, target, delayMs: 0 }, async ({ write, settle, runs, sleep, data }) => {
            write('a.py', LINE.repeat(2));
            await settle();
            const before = runs().length;
            for (let time = 0; time < 8; time += 1) {
                write('a.py', LINE.repeat(2));
                await sleep(400);
            }
            assert.ok(runs().length - before <= 2, `${runs().length - before} runs for ${target || 'the folder'}`);
            assert.equal(data()[0]?.totalLines, 2);
        });
    }
});

test('two comparisons with the disk never overlap: a new file is not taken for deleted by an older listing', async () => {
    await withLiveSession({ files: { 'a.py': LINE }, delayMs: 0 }, async ({ write, settle, rows, load }) => {
        const snapshots = load('core/analysis/watchers/directorySnapshot.js');
        const scan = snapshots.scanDirectoryScope;
        let running = 0;
        let most = 0;
        let first = true;
        snapshots.scanDirectoryScope = async (...args) => {
            running += 1;
            most = Math.max(most, running);
            const slow = first;
            first = false;
            const snapshot = await scan(...args);
            await new Promise((resolve) => setTimeout(resolve, slow ? 400 : 10)); // a big folder, a busy disk
            running -= 1;
            return snapshot;
        };
        write('a.py', LINE.repeat(2));
        await new Promise((resolve) => setTimeout(resolve, 100));
        write('new.py', LINE.repeat(2));
        await settle(900);
        snapshots.scanDirectoryScope = scan;
        assert.deepEqual(rows(), { 'a.py': 2, 'new.py': 2 });
        assert.equal(most, 1);
    });
});

test('a watcher that fails is dropped, not an uncaught exception', async () => {
    const opened = [];
    const watch = fs.watch;
    fs.watch = (...args) => {
        const watcher = watch(...args);
        opened.push([args[0], watcher]);
        return watcher;
    };
    try {
        await withLiveSession({ files: { 'a.py': LINE, 'pkg/b.py': LINE } }, async ({ write, at, settle, rows }) => {
            const [, watcher] = opened.find(([folder]) => folder === at('pkg'));
            // What Windows does when a watched folder is deleted.
            assert.doesNotThrow(() => watcher.emit('error', Object.assign(new Error('EPERM'), { code: 'EPERM' })));
            write('a.py', LINE.repeat(2)); // the next comparison watches the folder again
            await settle();
            write('pkg/b.py', LINE.repeat(3));
            await settle();
            assert.deepEqual(rows(), { 'a.py': 2, 'pkg/b.py': 3 });
        });
    } finally {
        fs.watch = watch;
    }
});

test('closing the analysis in the middle of a refresh leaves nothing running and nothing written', async () => {
    const opened = new Set();
    const watch = fs.watch;
    fs.watch = (...args) => {
        const watcher = watch(...args);
        opened.add(watcher);
        watcher.on('close', () => opened.delete(watcher));
        return watcher;
    };
    try {
        await withLiveSession({ files: { 'a.py': LINE } }, async ({ write, tune, session, registry, sleep, data, fake, SessionWatcherManager, LaunchControl }) => {
            tune({ partialMs: 1500 });
            write('a.py', LINE.repeat(2));
            await sleep(450);
            await LaunchControl.getInstance().close(session.id);
            await SessionWatcherManager.stopSession(session.id);
            registry.closeSession(session.id);
            await sleep(500);
            assert.equal(data()[0].totalLines, 1);
            assert.equal(session.status, 'closed');
            assert.deepEqual(fake.messages, []);
            await sleep(50);
            assert.equal(opened.size, 0);
        });
    } finally {
        fs.watch = watch;
    }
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

test('a file that was there only while the whole folder was read leaves the data', async () => {
    await withLiveSession({ files: { 'a.py': LINE }, delayMs: 1000 }, async ({ write, at, tune, session, coordinator, rows, sleep, until }) => {
        await sleep(300);
        tune({ fullMs: 500 });
        write('branch.py', LINE);
        const refreshed = coordinator.forceRefreshMode(session.id, 'single');
        await sleep(350);
        fs.rmSync(at('branch.py'));
        await refreshed;
        await until(() => !('branch.py' in rows()));
        await sleep(1200);
        assert.deepEqual(rows(), { 'a.py': 1 });
    });
});

test('a file of a full run that came after the listing waits for the next one', async () => {
    await withLiveSession({ files: { 'a.py': LINE, 'late.py': LINE }, mode: 'XR' }, async ({ at, session, coordinator }) => {
        coordinator.takeGoneUnseen(session.id, []);
        coordinator.noteFullRead(session.id, [at('a.py'), at('late.py')]);
        assert.deepEqual(coordinator.takeGoneUnseen(session.id, [at('a.py')]), [], 'it is there');
        fs.rmSync(at('late.py'));
        assert.deepEqual(coordinator.takeGoneUnseen(session.id, [at('a.py')]), [at('late.py')]);
        assert.deepEqual(coordinator.takeGoneUnseen(session.id, [at('a.py')]), [], 'told once');
    });
});

test('a folder that is moved and moved back while its saved files are read keeps no old numbers', { skip: skipFolderReplacedAtOnce }, async () => {
    await withLiveSession({ files: { 'src/a.py': LINE, 'b.py': LINE }, delayMs: 900 }, async ({ write, at, session, coordinator, rows, sleep, until }) => {
        await sleep(300);
        coordinator.changeActiveMode(session.id, 'selection');
        write('src/a.py', LINE.repeat(3));
        await until(() => coordinator.getUnappliedFiles(session.id, 'single').length > 0);
        fs.renameSync(at('src'), at('away'));
        coordinator.changeActiveMode(session.id, 'single');
        await until(() => coordinator.getUnappliedFiles(session.id, 'single').length === 0);
        fs.renameSync(at('away'), at('src'));
        await until(() => rows()['src/a.py'] === 3);
        assert.deepEqual(rows(), { 'b.py': 1, 'src/a.py': 3 });
    });
});
