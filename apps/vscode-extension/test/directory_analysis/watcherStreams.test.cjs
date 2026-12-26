'use strict';

/**
 * What the watchers get from each system for the same changes, played through
 * their own seam (fs.watch): FSEvents joins events and may name only the
 * folder, ReadDirectoryChangesW loses count and names nothing, and any of them
 * repeats and comes late. The analysis has to end equal to the disk.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { withLiveSession, sleep } = require('../helpers/liveSession.cjs');

const LINE = 'x = 1\n';
const FILES = { 'a.py': LINE, 'src/b.py': LINE, 'src/deep/c.py': LINE, 'lib/d.py': LINE };

/** Takes the place of fs.watch: `tell(folder, event, name)` is an event of the watcher that is open there. */
function takeWatchers() {
    const real = fs.watch;
    const open = new Map();
    fs.watch = (folder, ...rest) => {
        if (!fs.existsSync(folder)) {
            throw Object.assign(new Error(`ENOENT: ${folder}`), { code: 'ENOENT' });
        }
        const watcher = new EventEmitter();
        const watchers = open.get(folder) ?? new Set();
        open.set(folder, watchers.add(watcher));
        watcher.close = () => watchers.delete(watcher);
        watcher.listener = rest.at(-1);
        return watcher;
    };
    const at = (folder) => [...open.get(folder) ?? []];
    return {
        tell: (folder, event, name) => at(folder).forEach((watcher) => watcher.listener(event, name)),
        fail: (folder) => at(folder).forEach((watcher) => watcher.emit('error', Object.assign(new Error('EPERM'), { code: 'EPERM' }))),
        release: () => { fs.watch = real; },
    };
}

const CHANGES = {
    'a save': ({ write }) => write('src/b.py', LINE.repeat(2)),
    'a new file': ({ write }) => write('src/deep/new.py', LINE),
    'a new folder': ({ write }) => write('src/more/below/e.py', LINE),
    'a deleted folder': ({ at }) => fs.rmSync(at('src/deep'), { recursive: true }),
    'a moved folder': ({ at }) => fs.renameSync(at('src/more'), at('lib/more')),
    'a folder in the place of a file': ({ at, write }) => { fs.rmSync(at('lib/d.py')); write('lib/d.py/e.py', LINE); },
};
/** The folder that a system names for each of them, and what it says in it. */
const NAMED = {
    'a save': ['src', 'b.py'], 'a new file': ['src/deep', 'new.py'], 'a new folder': ['src', 'more'],
    'a deleted folder': ['src', 'deep'], 'a moved folder': ['src', 'more'], 'a folder in the place of a file': ['lib', 'd.py'],
};
const STREAMS = {
    'joined, only the folder over it': (told, at, [folder]) => told.tell(at('.'), 'change', folder),
    'joined, the folder itself without a name': (told, at, [folder]) => told.tell(at(folder), 'change', ''),
    'lost count, no names': (told, at, [folder]) => told.tell(at(folder), 'change', null),
    'one of many got lost': (told, at, [folder, name]) => told.tell(at(folder), 'rename', name),
    'as a change of a name that may be gone': (told, at, [folder, name]) => told.tell(at(folder), 'change', name),
    'repeated and late': async (told, at, [folder, name]) => {
        for (let time = 0; time < 5; time += 1) {
            told.tell(at(folder), 'rename', name);
            told.tell(at(folder), 'change', name);
            await sleep(120);
        }
    },
};

for (const [stream, play] of Object.entries(STREAMS)) {
    test(`events ${stream}: the analysis ends as the disk is`, async () => {
        const told = takeWatchers();
        try {
            await withLiveSession({ files: FILES, delayMs: 0 }, async (live) => {
                const at = (name) => path.join(live.root, ...name.split('/')).replace(/[\\/]\.$/, '');
                for (const [change, make] of Object.entries(CHANGES)) {
                    make({ ...live, at });
                    await play(told, at, NAMED[change]);
                    await live.settle();
                    const disk = Object.fromEntries((await live.fullAnalysis()).map((entry) => [entry.relativePath.replaceAll('\\', '/'), entry.totalLines]));
                    const rows = live.rows();
                    assert.deepEqual(Object.fromEntries(Object.keys(rows).sort().map((name) => [name, rows[name]])),
                        Object.fromEntries(Object.keys(disk).sort().map((name) => [name, disk[name]])), change);
                }
            });
        } finally {
            told.release();
        }
    });
}

test('a folder that Windows only tells by the error of its watcher is looked at', async () => {
    const told = takeWatchers();
    try {
        await withLiveSession({ files: FILES, delayMs: 0 }, async ({ at, settle, until, rows }) => {
            await settle();
            fs.rmSync(at('src/deep'), { recursive: true });
            told.fail(at('src/deep'));
            await until(() => Object.keys(rows()).length === 3);
            assert.deepEqual(Object.keys(rows()).sort(), ['a.py', 'lib/d.py', 'src/b.py']);
        });
    } finally {
        told.release();
    }
});

test('the analysis of one file follows events that name nothing, or only its folder', async () => {
    for (const name of [null, '', 'b.py']) {
        const told = takeWatchers();
        try {
            await withLiveSession({ files: FILES, target: 'src/b.py', delayMs: 0 }, async ({ at, write, settle, data }) => {
                write('src/b.py', LINE.repeat(3));
                told.tell(at('src'), 'change', name);
                await settle();
                assert.equal(data()[0]?.totalLines, 3, String(name));
            });
        } finally {
            told.release();
        }
    }
});
