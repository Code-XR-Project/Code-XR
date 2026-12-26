'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { skipFolderReplacedAtOnce, sleep } = require('../helpers/liveSession.cjs');

const out = process.env.CODEXR_OUT ?? path.resolve(__dirname, '..', '..', 'out');

/** Watches a target of a small project; `seen` says whether something was told of `change`. */
async function watching(target, kind, body) {
    // Not while the suites load: others give the refresh coordinator a new copy, and drillDownCore needs both to share one.
    const { watchDrillTarget } = require(path.join(out, 'core', 'server', 'analysis', 'drillDownHostWiring.js'));
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-drill-watch-')));
    const at = (name) => path.join(root, ...name.split('/'));
    const write = (name, text) => {
        fs.mkdirSync(path.dirname(at(name)), { recursive: true });
        fs.writeFileSync(at(name), text);
    };
    ['src/a.ts', 'src/util/b.ts', 'src/util/deep/c.ts'].forEach((name) => write(name, '1\n'));
    let told = 0;
    const stop = watchDrillTarget(at(target), kind, () => { told += 1; });
    const seen = async (change) => {
        await sleep(400);
        told = 0;
        change();
        for (const end = Date.now() + 3000; told === 0 && Date.now() < end;) {
            await sleep(20);
        }
        return told > 0;
    };
    try {
        await body({ at, write, seen });
    } finally {
        stop();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
}

test('a drilled folder is followed after a checkout takes it away and brings it back', { skip: skipFolderReplacedAtOnce }, async () => {
    await watching('src', 'directory', async ({ at, write, seen }) => {
        assert.ok(await seen(() => write('src/util/deep/c.ts', '2\n')), 'a save under it');
        fs.rmSync(at('src'), { recursive: true });
        await sleep(200);
        ['src/a.ts', 'src/util/b.ts'].forEach((name) => write(name, '1\n'));
        await sleep(2500);
        assert.ok(await seen(() => write('src/a.ts', '3\n')), 'a save in the folder that is back');
        assert.ok(await seen(() => write('src/util/b.ts', '3\n')), 'and under it');
        assert.ok(await seen(() => write('src/more/d.ts', '3\n')), 'a new folder');
        assert.ok(await seen(() => write('src/more/d.ts', '4\n')), 'and a save in it');
    });
});

test('a drilled file is followed after its folder is replaced', { skip: skipFolderReplacedAtOnce }, async () => {
    await watching('src/util/b.ts', 'file', async ({ at, write, seen }) => {
        fs.renameSync(at('src/util'), at('old'));
        await sleep(200);
        write('src/util/b.ts', '1\n');
        await sleep(2500);
        assert.ok(await seen(() => write('src/util/b.ts', '3\n')));
    });
});

test('a folder that becomes a file, and back, does not end the process', { skip: skipFolderReplacedAtOnce }, async () => {
    const uncaught = [];
    const listener = (error) => uncaught.push(error);
    process.on('uncaughtException', listener);
    try {
        await watching('src', 'directory', async ({ at, write, seen }) => {
            for (let round = 0; round < 40; round += 1) {
                fs.rmSync(at('src/util'), { recursive: true });
                fs.writeFileSync(at('src/util'), 'x');
                await sleep(round % 5);
                fs.rmSync(at('src/util'));
                write('src/util/b.ts', '1\n');
                await sleep(round % 7);
            }
            assert.ok(await seen(() => write('src/util/b.ts', '3\n')));
        });
    } finally {
        process.off('uncaughtException', listener);
    }
    assert.deepEqual(uncaught, []);
});
