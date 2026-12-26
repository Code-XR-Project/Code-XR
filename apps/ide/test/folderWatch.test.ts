import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watchFolder } from '../src/extensionHost/folderWatch.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-folder-watch-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const write = (relative: string, text = relative): void => {
    const file = path.join(base, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
};
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('the file watchers of extensions', () => {
    it('tell a save from a creation, follow new folders and leave node_modules out', async () => {
        write('src/a.ts');
        write('node_modules/lib/index.js');
        const events: string[] = [];
        const stop = watchFolder(base, true, (event, relative) => events.push(`${event} ${relative}`));
        let shallow = 0;
        const stopShallow = watchFolder(base, false, () => {
            shallow += 1;
        });
        /** What was reported since the last call, once it has all arrived. */
        const seen = async (expected: number): Promise<string[]> => {
            for (let i = 0; i < 100 && events.length < expected; i += 1) {
                await pause(20);
            }
            await pause(150);
            return [...new Set(events.splice(0))].sort();
        };
        await pause(300);
        events.length = 0;

        write('src/a.ts', 'saved');
        assert.deepEqual(await seen(1), ['changed src/a.ts'], 'the first save of a file is a change');
        write('src/a.ts.tmp');
        fs.renameSync(path.join(base, 'src/a.ts.tmp'), path.join(base, 'src/a.ts'));
        assert.deepEqual(await seen(1), ['changed src/a.ts'], 'so is a save by rename');
        write('lib/deep/b.ts');
        assert.deepEqual(await seen(3), ['created lib', 'created lib/deep', 'created lib/deep/b.ts']);
        shallow = 0;
        write('lib/deep/b.ts', 'saved');
        assert.deepEqual(await seen(1), ['changed lib/deep/b.ts'], 'a folder made later is watched too');
        write('node_modules/lib/index.js', 'updated');
        assert.deepEqual(await seen(0), []);
        assert.equal(shallow, 0, 'the watch of the folder alone does not look below it');
        fs.rmSync(path.join(base, 'lib'), { recursive: true });
        assert.deepEqual(await seen(3), ['deleted lib', 'deleted lib/deep', 'deleted lib/deep/b.ts']);
        stop();
        stopShallow();
        write('src/a.ts', 'after');
        assert.deepEqual(await seen(0), []);
    });

    it('go on when a folder is replaced by another with its name, as a checkout does', async () => {
        write('app/one.ts');
        const events: string[] = [];
        const stop = watchFolder(base, true, (event, relative) => events.push(`${event} ${relative}`));
        await pause(300);
        fs.renameSync(path.join(base, 'app'), path.join(base, 'old'));
        write('app/two.ts');
        await pause(400);
        events.length = 0;
        write('app/two.ts', 'saved');
        await pause(400);
        assert.deepEqual([...new Set(events)], ['changed app/two.ts']);
        stop();
    });
});
