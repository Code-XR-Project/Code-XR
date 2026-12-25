import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sweepWorkspaceStorage, WORKSPACES_FOLDER, workspaceStorageDir } from '../src/main/core/workspaceStorage.ts';

it('deletes the files that the analyses of earlier runs left, in every project (#1428)', async (t) => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-workspaces-'));
    t.after(() => fs.rmSync(storage, { recursive: true, force: true }));
    const [one, two] = ['one', 'two'].map((name) => workspaceStorageDir(storage, path.join(storage, name))) as [string, string];
    const past = new Date(Date.now() - 60_000);
    const write = (dir: string, old: boolean): void => {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'data.json'), '[]');
        if (old) {
            fs.utimesSync(dir, past, past);
        }
    };
    write(path.join(one, 'directoryAnalysis', 'one_old'), true);
    write(path.join(one, 'dependency-graphs', 'old'), true);
    write(path.join(two, 'directoryAnalysis', 'two_old'), true);
    write(path.join(two, 'directoryAnalysis', 'two_new'), false);

    await sweepWorkspaceStorage(path.join(storage, WORKSPACES_FOLDER), Date.now() - 1000);
    assert.equal(fs.existsSync(one), false, 'nothing left: its folder goes too');
    assert.deepEqual(fs.readdirSync(path.join(two, 'directoryAnalysis')), ['two_new'], 'an analysis of this run stays');
    await sweepWorkspaceStorage(path.join(storage, 'no-such-folder'), Date.now());
});
