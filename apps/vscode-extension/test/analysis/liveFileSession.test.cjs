'use strict';

/** A file session while its file is saved, replaced, moved away or closed: test/helpers/liveSession.cjs. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { withLiveSession, skipFolderReplacedAtOnce } = require('../helpers/liveSession.cjs');

const LINE = 'x = 1\n';
const lines = (data) => data()[0].totalLines;
const only = { files: { 'pkg/a.py': LINE }, target: 'pkg/a.py' };

test('many quick saves, a save during a refresh and an editor that replaces the file: the last text wins', async () => {
    await withLiveSession(only, async ({ write, at, tune, settle, data, sleep }) => {
        for (let count = 2; count <= 12; count += 1) {
            write('pkg/a.py', LINE.repeat(count));
            await sleep(10);
        }
        await settle();
        assert.equal(lines(data), 12);

        tune({ fullMs: 400 });
        write('pkg/a.py', LINE.repeat(13));
        await sleep(300);
        write('pkg/a.py', LINE.repeat(14));
        await settle(900);
        assert.equal(lines(data), 14);

        write('pkg/a.py.tmp', LINE.repeat(15));
        fs.renameSync(at('pkg/a.py.tmp'), at('pkg/a.py'));
        await settle(900);
        assert.equal(lines(data), 15);
    });
});

test('a file saved while its first analysis runs, or before the watcher starts, is analysed again', async () => {
    const pause = () => new Promise((resolve) => setTimeout(resolve, 350));
    await withLiveSession({ ...only, control: { fullMs: 500 }, duringLaunch: async ({ write }) => { await pause(); write('pkg/a.py', LINE.repeat(3)); } }, async ({ settle, data }) => {
        await settle(1000);
        assert.equal(lines(data), 3);
    });
    await withLiveSession({ ...only, launched: ({ write }) => write('pkg/a.py', LINE.repeat(4)) }, async ({ settle, data }) => {
        await settle(1000);
        assert.equal(lines(data), 4);
    });
});

test('the folder of the file goes away and comes back: the file is still followed', { skip: skipFolderReplacedAtOnce }, async () => {
    await withLiveSession(only, async ({ write, at, settle, data, sleep }) => {
        fs.rmSync(at('pkg'), { recursive: true });
        write('pkg/a.py', LINE.repeat(2));
        await sleep(2300);
        await settle();
        assert.equal(lines(data), 2);
        write('pkg/a.py', LINE.repeat(3));
        await settle();
        assert.equal(lines(data), 3);
    });
});

test('closing the analysis in the middle of a refresh shows no error and does not reopen the session', async () => {
    await withLiveSession(only, async ({ write, tune, session, registry, sleep, fake, LaunchControl, SessionWatcherManager }) => {
        tune({ fullMs: 1500 });
        write('pkg/a.py', LINE.repeat(2));
        await sleep(450);
        assert.equal(session.status, 'analyzing');
        await LaunchControl.getInstance().close(session.id);
        await SessionWatcherManager.stopSession(session.id);
        registry.closeSession(session.id);
        await sleep(500);
        assert.equal(session.status, 'closed');
        assert.deepEqual(fake.messages, []);
    });
});

test('a LivePanel of a file without functions has the lines of the file, at launch and after a save', async () => {
    await withLiveSession({ ...only, control: { noFunctions: true } }, async ({ write, settle, data, session }) => {
        const summary = () => JSON.parse(fs.readFileSync(path.join(session.savedFilesPath, 'file-summary.json'), 'utf8'));
        assert.deepEqual([data(), lines(summary)], [[], 1]);
        write('pkg/a.py', LINE.repeat(3));
        await settle();
        assert.deepEqual([data(), lines(summary)], [[], 3]);
    });
});

test('a save that is read while the folder of the file is moved away counts when the folder is back', { skip: skipFolderReplacedAtOnce }, async () => {
    await withLiveSession(only, async ({ write, at, session, coordinator, data, until }) => {
        coordinator.changeActiveMode(session.id, 'selection');
        write('pkg/a.py', LINE.repeat(2));
        const waiting = () => coordinator.getUnappliedFiles(session.id, 'single').length;
        await until(() => waiting() > 0);
        fs.renameSync(at('pkg'), at('away'));
        coordinator.changeActiveMode(session.id, 'single');
        await until(() => waiting() === 0);
        fs.renameSync(at('away'), at('pkg'));
        await until(() => lines(data) === 2);
        assert.equal(lines(data), 2);
    });
});
