import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../../../platform/logging/sink';
import { shouldIgnoreDirectoryName } from './analysisFilePolicy';
import { MISSING_TARGET_RETRY_MS } from './directorySnapshot';

const logger = getLogger('FOLDER_WATCH');

/** A checkout makes hundreds of events: the folders are looked through once. */
const LOOK_AGAIN_MS = 100;

/**
 * Calls `onChange` for what happens in a folder (`deep`: and in those under
 * it), with the path from the folder, or null when that is not known. It goes
 * on after the folder is deleted, moved or replaced, when there is one there
 * again. Windows and macOS watch a tree with one handle. For Linux, Node makes
 * one of a watcher per file, which ends the process when a folder becomes a
 * file and stays with a folder that was replaced: here there is one per folder.
 */
export function watchFolder(folder: string, deep: boolean, onChange: (relativePath: string | null) => void): () => void {
    const oneHandle = !deep || process.platform === 'win32' || process.platform === 'darwin';
    const watchers = new Map<string, fs.FSWatcher>();
    let stopped = false;
    let timer: NodeJS.Timeout | undefined;

    const forget = (gone: string): void => {
        for (const [directory, watcher] of watchers) {
            if (directory === gone || directory.startsWith(gone + path.sep)) {
                watchers.delete(directory);
                watcher.close();
            }
        }
    };
    const lookAgain = (delayMs: number): void => {
        clearTimeout(timer);
        timer = setTimeout(() => void look(), delayMs);
        timer.unref?.();
    };
    const open = (directory: string): boolean => {
        try {
            const watcher = fs.watch(directory, { recursive: deep && oneHandle, persistent: false }, (event, name) => {
                const itself = name === path.basename(directory);
                if (event === 'rename' && name && (itself || !oneHandle)) {
                    forget(itself ? directory : path.join(directory, name));
                    lookAgain(LOOK_AGAIN_MS);
                }
                onChange(name ? path.relative(folder, path.join(directory, name)) : null);
            });
            // Windows reports a deleted folder as an error, and an error nobody listens to is an uncaught exception.
            watcher.on('error', (error) => {
                logger.warn(`Lost the watcher of ${directory}`, error);
                forget(directory);
                lookAgain(LOOK_AGAIN_MS);
            });
            watchers.set(directory, watcher);
            return true;
        } catch {
            return false; // gone meanwhile, or no watchers left
        }
    };
    /** Opens a watcher on this folder and those under it, and says whether any is new. */
    const openUnder = async (directory: string): Promise<boolean> => {
        let opened = !stopped && !watchers.has(directory) && open(directory);
        if (!oneHandle) {
            const entries = await fs.promises.readdir(directory, { withFileTypes: true }).catch((): fs.Dirent[] => []);
            for (const entry of entries) {
                if (!stopped && entry.isDirectory() && !shouldIgnoreDirectoryName(entry.name)) {
                    opened = await openUnder(path.join(directory, entry.name)) || opened;
                }
            }
        }
        return opened;
    };
    const look = async (first = false): Promise<void> => {
        const opened = await openUnder(folder);
        if (stopped) {
            return;
        }
        if (!watchers.has(folder)) {
            lookAgain(MISSING_TARGET_RETRY_MS);
        }
        if (opened && !first) {
            onChange(null); // something may have been saved there before its watcher
        }
    };
    void look(true);
    return () => {
        stopped = true;
        clearTimeout(timer);
        watchers.forEach((watcher) => watcher.close());
        watchers.clear();
    };
}
