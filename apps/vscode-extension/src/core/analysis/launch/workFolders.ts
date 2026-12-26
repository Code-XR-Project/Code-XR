import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Where the copies of files that Python reads go: the snapshots of the Git
 * analyses and the blobs of an export.
 *
 * Windows gives Python no path of 260 characters or more unless the person has
 * switched long paths on, which is not the default (Node does not have that
 * limit). The workspace storage of VS Code and a session's folder there take
 * about 215, so Python found hardly any file of a revision: a comparison said
 * that all the project was new. There the copies go in the temporary folder of
 * the person instead, under a short name. The name starts with the process, so
 * that the next start deletes what a killed window left.
 */
const SHORT_ROOT = 'codexr-work';

/** The temporary folder with its real name: Windows may give `C:\Users\JOSGAR~1`, and Python answers with the whole one. */
function temporaryFolder(): string {
    const folder = os.tmpdir();
    try {
        return fs.realpathSync.native(folder);
    } catch {
        return folder;
    }
}

export function pythonWorkFolder(storageRoot: string, names: readonly string[], platform: NodeJS.Platform = process.platform): string {
    const folder = path.join(storageRoot, ...names);
    if (platform !== 'win32') {
        return folder;
    }
    const id = createHash('sha256').update(folder).digest('hex').slice(0, 10);
    return path.join(temporaryFolder(), SHORT_ROOT, `${process.pid}-${id}`);
}

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/** Deletes the work folders of processes that ended without doing it. Never throws. */
export async function sweepPythonWorkFolders(): Promise<void> {
    const root = path.join(temporaryFolder(), SHORT_ROOT);
    for (const name of await fs.promises.readdir(root).catch((): string[] => [])) {
        const pid = Number(/^(\d+)-/.exec(name)?.[1]);
        if (pid > 0 && !isRunning(pid)) {
            await fs.promises.rm(path.join(root, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
        }
    }
    await fs.promises.rmdir(root).catch(() => undefined); // only when nothing is left in it
}
