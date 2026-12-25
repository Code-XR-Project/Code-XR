/**
 * The files an analysis writes, and their end: they live as long as its
 * session, so closing it takes them away. What a killed window leaves is swept
 * at the next start (features/analysis/commands/cleanAnalysisCommands.ts).
 */

import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../../../platform/logging/sink';
import { GIT_EXPORT_STORAGE_FOLDER, getSweptStorageFolders } from '../launch/storageFolders';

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
