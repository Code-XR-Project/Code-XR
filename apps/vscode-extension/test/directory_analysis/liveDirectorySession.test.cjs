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
