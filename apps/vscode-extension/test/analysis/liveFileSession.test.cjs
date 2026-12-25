'use strict';

/** A file session while its file is saved, replaced, moved away or closed: test/helpers/liveSession.cjs. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { withLiveSession, skipFolderReplacedAtOnce } = require('../helpers/liveSession.cjs');

const LINE = 'x = 1\n';
const lines = (data) => data()[0].totalLines;
const only = { files: { 'pkg/a.py': LINE }, target: 'pkg/a.py' };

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
