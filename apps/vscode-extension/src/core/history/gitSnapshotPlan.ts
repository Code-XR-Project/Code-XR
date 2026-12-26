/**
 * Which files of a revision a snapshot copies, and the limits it enforces.
 * Pure helpers split out of GitRepositoryService (no Git, no file system).
 */
import * as path from 'path';
import {
    EXPORT_MANIFEST_FILE_NAME,
    isDirectoryAnalysisFile,
    shouldIgnoreDirectoryName,
} from '../analysis/watchers/analysisFilePolicy';
import { GIT_SYMLINK_MODE } from './gitSymlinks';
import { PARTIAL_CLONE_MISSING_MESSAGE } from './gitOfflineEnvironment';

export const MAX_SNAPSHOT_FILES = 5000;
export const MAX_SNAPSHOT_BYTES = 100 * 1024 * 1024;
export const MAX_SINGLE_FILE_BYTES = 8 * 1024 * 1024;

/** One blob a snapshot copies: where it goes, which object, how big. */
export interface PlannedSnapshotFile {
    repositoryPath: string;
    blobSha: string;
    size: number;
    /** A symbolic link: the blob is the text of the link, not the file it points at. */
    link?: boolean;
}

/** A repository path relative to the analyzed target (POSIX). */
export function relativeToTarget(targetRelativePath: string, repositoryPath: string): string {
    return targetRelativePath === '.'
        ? repositoryPath
        : path.posix.relative(targetRelativePath, repositoryPath);
}

/** Whether a directory analysis would read this file (same rules as the live watcher). */
export function shouldMaterializeDirectoryFile(relativePath: string): boolean {
    if (
        !relativePath
        || relativePath.startsWith('../')
        || path.posix.isAbsolute(relativePath)
    ) {
        return false;
    }
    const pathParts = relativePath.split('/').filter(Boolean);
    const directoryParts = pathParts.slice(0, -1);
    if (directoryParts.some((part) => shouldIgnoreDirectoryName(part))) {
        return false;
    }
    return isDirectoryAnalysisFile(relativePath);
}

/** One `ls-tree -l` entry: a file to copy, a warning, or null when it is not read. */
function planTreeEntry(
    entry: string,
    targetRelativePath: string,
    recursive: boolean,
): PlannedSnapshotFile | { warning: string } | null {
    const match = entry.match(/^(\d+)\s+(\w+)\s+([0-9a-f]{40,64})\s+(\S+)\t([\s\S]+)$/);
    if (!match) {
        return null;
    }
    const [, mode, type, blobSha, rawSize, repositoryPath] = match;
    const relativePath = relativeToTarget(targetRelativePath, repositoryPath);
    if (!recursive && relativePath.includes('/')) {
        // A shallow analysis reads only the target's own files (HIST-5).
        return null;
    }
    if (type !== 'blob' || mode === '160000') {
        return { warning: `Skipped unsupported Git entry: ${repositoryPath}` };
    }
    if (!shouldMaterializeDirectoryFile(relativePath)) {
        return null;
    }
    if (!/^\d+$/.test(rawSize)) {
        // Git lists a blob it does not have (a partial clone) with no size:
        // `-` in older versions, `BAD` in 2.5x. Skipping it would analyze
        // the revision silently without this file.
        throw new Error(PARTIAL_CLONE_MISSING_MESSAGE);
    }
    const size = Number(rawSize);
    if (!Number.isFinite(size) || size > MAX_SINGLE_FILE_BYTES) {
        return { warning: `Skipped oversized file: ${repositoryPath}` };
    }
    return { repositoryPath, blobSha, size, link: mode === GIT_SYMLINK_MODE };
}

function entryPath(entry: string, targetRelativePath: string): string {
    return relativeToTarget(targetRelativePath, entry.slice(entry.indexOf('\t') + 1));
}

/** The folders that hold an exported scene: none of the project's files, as in the analysis (#1393). */
function exportedFolders(entries: string[], targetRelativePath: string): Set<string> {
    const manifest = `/${EXPORT_MANIFEST_FILE_NAME}`;
    return new Set(entries.filter((entry) => entry.endsWith(manifest))
        .map((entry) => path.posix.dirname(entryPath(entry, targetRelativePath)))
        .filter((folder) => folder !== '.'));
}

function isInside(folders: Set<string>, file: string): boolean {
    for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1)) {
        if (folders.has(file.slice(0, at))) {
            return true;
        }
    }
    return false;
}

/**
 * The blobs of an `ls-tree -r -z -l` listing to copy, with the warnings for
 * the entries skipped. Throws when the snapshot would exceed the file or byte
 * limit, before anything is written.
 */
export function planDirectorySnapshot(
    rawTree: Buffer,
    targetRelativePath: string,
    recursive = true,
): { repositoryPaths: string[]; files: PlannedSnapshotFile[]; links: string[]; warnings: string[] } {
    let totalBytes = 0;
    const warnings: string[] = [];
    const files: PlannedSnapshotFile[] = [];
    const entries = rawTree.toString('utf8').split('\0').filter(Boolean);
    const exported = exportedFolders(entries, targetRelativePath);
    for (const entry of entries) {
        if (exported.size > 0 && isInside(exported, entryPath(entry, targetRelativePath))) {
            continue;
        }
        const planned = planTreeEntry(entry, targetRelativePath, recursive);
        if (!planned) {
            continue;
        }
        if ('warning' in planned) {
            warnings.push(planned.warning);
            continue;
        }
        if (files.length >= MAX_SNAPSHOT_FILES) {
            throw new Error('comparison-snapshot-file-limit');
        }
        totalBytes += planned.size;
        if (totalBytes > MAX_SNAPSHOT_BYTES) {
            throw new Error('comparison-snapshot-size-limit');
        }
        files.push(planned);
    }
    return {
        repositoryPaths: files.map((file) => file.repositoryPath),
        files,
        links: files.filter((file) => file.link).map((file) => file.repositoryPath),
        warnings,
    };
}
