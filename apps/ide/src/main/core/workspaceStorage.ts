import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sweepStaleSessionFiles } from '@codexr/core/analysis/session/sessionFiles';

/**
 * The workspace storage of the IDE: what VS Code gives an extension per
 * workspace is here a folder per project, named by a hash of its path, under
 * the core's storage. The analyses write their files in it.
 */
export const WORKSPACES_FOLDER = 'workspaces';

export function workspaceStorageDir(storageDir: string, project: string): string {
    const id = createHash('sha256').update(path.resolve(project)).digest('hex').slice(0, 16);
    return path.join(storageDir, WORKSPACES_FOLDER, id);
}

/**
 * Quitting does not close the analyses one by one, so each run left their
 * files behind for good: deletes what the runs before `startedAt` left, in
 * every project, and the folders of the projects with nothing in them.
 */
export async function sweepWorkspaceStorage(workspaces: string, startedAt: number): Promise<void> {
    for (const id of await fs.promises.readdir(workspaces).catch(() => [])) {
        const storage = path.join(workspaces, id);
        await sweepStaleSessionFiles(storage, startedAt);
        await fs.promises.rmdir(storage).catch(() => undefined); // only when it is empty
    }
}
