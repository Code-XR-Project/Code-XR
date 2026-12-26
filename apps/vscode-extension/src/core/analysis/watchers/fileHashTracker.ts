/**
 * File Hash Tracker
 * Maintains the live directory snapshot used by incremental re-analysis.
 */

import * as path from 'path';
import { FileHash } from '../utils/fileHashCalculator';
import { SHA256Generator } from '../utils/sha256Generator';
import { buildTrackedFileSnapshot, FileStatSnapshot, isUnderAny, isUntouched } from './directorySnapshot';
import { shouldIgnoreFileName } from './analysisFilePolicy';
import type { MayHaveMisread } from '../refresh/analysisRefreshCoordinator';

export interface SnapshotDiff {
    added: string[];
    removed: string[];
    suspectedChanged: string[];
}

const leftOutKey = (file: FileStatSnapshot): string => `${path.basename(file.filePath)}|${file.size}|${file.mtimeMs}`;

const lookOf = ({ size, mtimeMs, ctimeMs }: FileHash): Omit<FileStatSnapshot, 'filePath'> | null =>
    (size === undefined || mtimeMs === undefined ? null : { size, mtimeMs, ctimeMs });

export class FileHashTracker {
    private trackedFiles: Map<string, FileHash> = new Map();
    /** Files of the folder the analysis did not include, as they were then: by name, size and date, so that moving one does not bring it in. */
    private leftOut: Set<string> = new Set();

    /** What was renamed, came or went before the listing that is compared next. */
    private moved: ReadonlySet<string> = new Set();

    constructor(filesToHash?: FileHash[]) {
        if (!filesToHash) {
            return;
        }

        for (const entry of filesToHash) {
            this.trackedFiles.set(entry.filePath, { ...entry });
        }
    }

    getTrackedFiles(): FileHash[] {
        return Array.from(this.trackedFiles.values()).sort((left, right) => left.filePath.localeCompare(right.filePath));
    }

    getTrackedPaths(): Set<string> {
        return new Set(this.trackedFiles.keys());
    }

    /**
     * The full analysis left these out (over its file limit, or an extension
     * it does not measure): they are not news until they change.
     */
    leaveOut(files: Iterable<FileStatSnapshot>): void {
        for (const file of files) {
            this.leftOut.add(leftOutKey(file));
        }
    }

    shouldSkipEvent(filename: string): boolean {
        return shouldIgnoreFileName(filename);
    }

    /** The files of a folder that was moved and moved back look untouched: the next comparison does not take them for it. */
    noteMoved(moved: ReadonlySet<string>): void {
        this.moved = moved;
    }

    /**
     * `mayHaveMisread`: whether an analysis may have found other content in a
     * file for a moment since the last listing, as with git stash and git stash
     * pop. If the file was touched, having the hash it had proves nothing then.
     */
    diffAgainst(currentFiles: FileStatSnapshot[], mayHaveMisread: MayHaveMisread = () => false): SnapshotDiff {
        const currentByPath = new Map(currentFiles.map((entry) => [entry.filePath, entry]));
        const added: string[] = [];
        const suspectedChanged: string[] = [];

        for (const [filePath, currentEntry] of currentByPath) {
            const previousEntry = this.trackedFiles.get(filePath);
            if (!previousEntry) {
                if (!this.leftOut.has(leftOutKey(currentEntry))) {
                    added.push(filePath);
                }
                continue;
            }

            if (previousEntry.size !== currentEntry.size || previousEntry.mtimeMs !== currentEntry.mtimeMs
                || (mayHaveMisread(filePath, lookOf(previousEntry)) && (!isUntouched(lookOf(previousEntry), currentEntry) || isUnderAny(this.moved, filePath)))) {
                suspectedChanged.push(filePath);
            }
        }

        const removed = Array.from(this.trackedFiles.keys()).filter((filePath) => !currentByPath.has(filePath));

        return { added, removed, suspectedChanged };
    }

    async resolveActuallyChanged(
        candidatePaths: string[],
        currentFilesByPath: Map<string, FileStatSnapshot>,
        mayHaveMisread: MayHaveMisread = () => false,
    ): Promise<string[]> {
        const changed: string[] = [];

        for (const filePath of candidatePaths) {
            const previousEntry = this.trackedFiles.get(filePath);
            const currentEntry = currentFilesByPath.get(filePath);
            if (!currentEntry) {
                continue;
            }

            try {
                const currentHash = await SHA256Generator.generateFileHash(filePath);
                if (!previousEntry || previousEntry.hash !== currentHash || mayHaveMisread(filePath, lookOf(previousEntry))) {
                    changed.push(filePath);
                }

                this.trackedFiles.set(filePath, {
                    filePath,
                    hash: currentHash,
                    size: currentEntry.size,
                    mtimeMs: currentEntry.mtimeMs,
                    ctimeMs: currentEntry.ctimeMs,
                });
            } catch {
                changed.push(filePath);
                if (!previousEntry) {
                    this.trackedFiles.set(filePath, { filePath, hash: '', size: currentEntry.size, mtimeMs: currentEntry.mtimeMs });
                }
            }
        }

        return changed;
    }

    async trackNewFile(filePath: string, hash: string): Promise<void> {
        const snapshot = await buildTrackedFileSnapshot(filePath, hash);
        if (snapshot) {
            this.trackedFiles.set(filePath, snapshot);
            return;
        }

        this.trackedFiles.set(filePath, { filePath, hash });
    }

    untrackFile(filePath: string): void {
        this.trackedFiles.delete(filePath);
    }

    replaceAll(snapshot: FileHash[]): void {
        this.trackedFiles.clear();
        for (const entry of snapshot) {
            this.trackedFiles.set(entry.filePath, { ...entry });
        }
    }
}
