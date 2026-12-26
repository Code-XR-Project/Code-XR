import * as fs from 'fs';
import * as path from 'path';
import type { FileHash } from '../utils/fileHashCalculator';
import { EXPORT_MANIFEST_FILE_NAME, shouldIgnoreDirectoryName, isDirectoryAnalysisFile } from './analysisFilePolicy';

export interface FileStatSnapshot {
    filePath: string;
    size: number;
    mtimeMs: number;
    /** When its content, name or folder last changed: unlike mtime, no tool sets it back. */
    ctimeMs?: number;
}

export interface DirectoryScopeSnapshot {
    files: FileStatSnapshot[];
    watchedDirectories: string[];
}

export async function getFileStatSnapshot(filePath: string): Promise<FileStatSnapshot | null> {
    try {
        const stats = await fs.promises.stat(filePath);
        if (!stats.isFile()) {
            return null;
        }

        return {
            filePath,
            size: stats.size,
            mtimeMs: stats.mtimeMs,
            ctimeMs: stats.ctimeMs,
        };
    } catch {
        return null;
    }
}

/** How often a watcher looks for a target that was deleted. */
export const MISSING_TARGET_RETRY_MS = 2000;

/** How often a watcher that is paused looks whether auto-analysis is on again. */
export const PAUSED_RETRY_MS = 2000;

/** The clock of a file system may lag a few milliseconds behind Date.now(). */
const CLOCK_MARGIN_MS = 20;

/** Whether a file changed, appeared or was moved in at or after `time`; false when either is unknown. */
export function changedSince(file: FileStatSnapshot, time: number | undefined): boolean {
    return time !== undefined && file.ctimeMs !== undefined && file.ctimeMs >= time - CLOCK_MARGIN_MS;
}

/** Whether nobody wrote, moved or replaced a file between two looks at it. Two dates of one disk, never the clock of this computer: that of a network disk may be another. */
export function isUntouched(before: Omit<FileStatSnapshot, 'filePath'> | null, now: Omit<FileStatSnapshot, 'filePath'> | null): boolean {
    return !!before && !!now && before.size === now.size && before.mtimeMs === now.mtimeMs
        && (before.ctimeMs === undefined || before.ctimeMs === now.ctimeMs);
}

/** Whether a file is there as it was in an earlier look: otherwise what was read of it meanwhile may not be what it has. */
export async function isStillAsItWas(filePath: string, before: FileStatSnapshot | null): Promise<boolean> {
    return isUntouched(before, await getFileStatSnapshot(filePath));
}

export async function buildTrackedFileSnapshot(filePath: string, hash: string): Promise<FileHash | null> {
    const statSnapshot = await getFileStatSnapshot(filePath);
    if (!statSnapshot) {
        return null;
    }

    return {
        filePath,
        hash,
        size: statSnapshot.size,
        mtimeMs: statSnapshot.mtimeMs,
        ctimeMs: statSnapshot.ctimeMs,
    };
}

/** What a folder has; nothing when it cannot be read, null when it is a scene exported into the project. */
async function entriesOf(directoryPath: string, rootPath: string): Promise<fs.Dirent[] | null> {
    const entries = await fs.promises.readdir(directoryPath, { withFileTypes: true }).catch((): fs.Dirent[] => []);
    const exported = directoryPath !== rootPath && entries.some(({ name }) => name === EXPORT_MANIFEST_FILE_NAME);
    return exported ? null : entries;
}

export async function scanDirectoryScope(rootPath: string, isDeep: boolean): Promise<DirectoryScopeSnapshot> {
    const files: FileStatSnapshot[] = [];
    const watchedDirectories: string[] = [];

    async function visitDirectory(directoryPath: string, allowRecursion: boolean): Promise<void> {
        const entries = await entriesOf(directoryPath, rootPath);
        if (!entries) { return; }
        watchedDirectories.push(directoryPath);

        for (const entry of entries) {
            const fullPath = path.join(directoryPath, entry.name);

            if (entry.isDirectory()) {
                if (!allowRecursion || shouldIgnoreDirectoryName(entry.name)) {
                    continue;
                }

                await visitDirectory(fullPath, true);
                continue;
            }

            // A link to a file is a file for the full analysis too; getFileStatSnapshot follows it.
            if ((!entry.isFile() && !entry.isSymbolicLink()) || !isDirectoryAnalysisFile(fullPath)) {
                continue;
            }

            const statSnapshot = await getFileStatSnapshot(fullPath);
            if (statSnapshot) {
                files.push(statSnapshot);
            }
        }
    }

    await visitDirectory(rootPath, isDeep);

    return {
        files,
        watchedDirectories,
    };
}

/** Whether `filePath`, or a folder over it, is one of `names`. */
export function isUnderAny(names: ReadonlySet<string>, filePath: string): boolean {
    for (let name = filePath, parent = path.dirname(name); names.size > 0; name = parent, parent = path.dirname(name)) {
        if (names.has(name)) {
            return true;
        }
        if (parent === name) {
            break;
        }
    }
    return false;
}
