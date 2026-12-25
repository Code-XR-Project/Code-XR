/**
 * The files an analysis writes, and their end: they live as long as its
 * session, so closing it takes them away. What a killed window leaves is swept
 * at the next start (`sweepStaleSessionFiles`).
 */

import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../../../platform/logging/sink';
import { GIT_EXPORT_STORAGE_FOLDER, getSweptStorageFolders } from '../launch/storageFolders';
import { sweepPythonWorkFolders } from '../launch/workFolders';

const logger = getLogger('SESSION_FILES');

/**
 * Deletes everything a closed session wrote in Code-XR's private storage: the
 * folder it served and the caches of its modes. `outputPath` is
 * `<storage>/<kind>/<name>_<session id>`. An export that is still being
 * written keeps its own folder and removes it when it ends.
 */
export async function removeSessionFiles(session: { readonly id: string; readonly outputPath: string }): Promise<void> {
    const served = path.basename(session.outputPath);
    if (!session.id || !path.isAbsolute(session.outputPath) || !served.endsWith(`_${session.id}`)) {
        return;
    }
    const storage = path.dirname(path.dirname(session.outputPath));
    for (const folder of getSweptStorageFolders().filter((name) => name !== GIT_EXPORT_STORAGE_FOLDER)) {
        for (const name of [served, session.id]) {
            const target = path.join(storage, folder, name);
            try {
                await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
            } catch (error) {
                logger.warn(`Could not delete ${target}; the next start does.`, error);
            }
        }
    }
}

/**
 * Deletes what the sessions of earlier runs left in a workspace's storage.
 * Sessions live in memory only, so nothing written before `startedAt` (when
 * this run began) belongs to a session that is still there. Never throws.
 */
export async function sweepStaleSessionFiles(storage: string, startedAt: number): Promise<void> {
    for (const folder of getSweptStorageFolders()) {
        const root = path.join(storage, folder);
        try {
            for (const name of await fs.promises.readdir(root).catch(() => [])) {
                const target = path.join(root, name);
                if ((await fs.promises.stat(target)).mtimeMs < startedAt) {
                    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
                }
            }
            await fs.promises.rmdir(root).catch(() => undefined); // only when nothing is left in it
        } catch (error) {
            logger.warn(`Could not clean ${root}; the next start tries again.`, error);
        }
    }
    await sweepPythonWorkFolders();
}
