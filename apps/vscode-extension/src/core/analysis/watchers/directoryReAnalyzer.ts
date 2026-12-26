/**
 * Directory Re-Analyzer
 * Re-analyzes only the directory entries that actually changed and updates data.json in place.
 */

import * as fs from 'fs';
import * as path from 'path';
import { UnifiedAnalysisSession } from '../session/analysisSession';
import { ExecutePython } from '../python/executePython';
import { SHA256Generator } from '../utils/sha256Generator';
import { awayOrChangedSince } from './directorySnapshot';
import { FileHashTracker } from './fileHashTracker';
import {
    AnalysisFileEntry,
    createEmptyFileEntry,
    hasMatchingLivePanelFile,
    hasMatchingXRFile,
    isXRDataFormat,
    LivePanelAnalysisData,
    recalculateLivePanelSummary,
    removeDeletedFiles,
    upsertLivePanelFiles,
    upsertXRFiles,
    withRootRelativePaths,
    XRAnalysisData,
} from './directoryReanalysisData';
import { publishAnalysisData } from '../refresh/publishAnalysisData';
import { fileExists } from '../utils/fileExists';
import { replaceFile } from '../../common/replaceFile';
import { getLogger } from '../../../platform/logging/sink';
import { getHost } from '../../host/hostRegistry';
import type { ExtensionContextPaths } from '../../host/hostPaths';

const logger = getLogger('DIRECTORY_REANALYZER');

/** A parsed data.json, in either layout; `xrFormat` says which one. */
type AnalysisData = XRAnalysisData | LivePanelAnalysisData;

interface IncrementalChangeSet {
    removedFiles?: string[];
    updatedResults?: AnalysisFileEntry[];
    addedFiles?: string[];
}

export class DirectoryReAnalyzer {
    private executePython: ExecutePython;

    constructor(context: ExtensionContextPaths) {
        this.executePython = new ExecutePython(context);
    }

    /** `rootPath`: the analysed folder, which each entry's `relativePath` is relative to (#577). */
    async reAnalyzeFiles(changedFiles: string[], rootPath?: string): Promise<AnalysisFileEntry[] | null> {
        try {
            logger.debug(() => `Re-analyzing ${changedFiles.length} changed files`);
            const result = await this.executePython.executeFileReanalysis(changedFiles);

            if (!result || !Array.isArray(result)) {
                logger.error('Invalid re-analysis result');
                return null;
            }

            return rootPath ? withRootRelativePaths(result, changedFiles, rootPath) : result;
        } catch (error) {
            logger.error('Error during re-analysis:', error);
            return null;
        }
    }

    /**
     * The new numbers of these files. `missed` are those that were away when
     * they were read, as during a rebase: they keep the numbers they had until
     * the next listing. When they come back as they were, it sees no change.
     */
    async analyseAgain(files: string[], rootPath: string): Promise<{ results: AnalysisFileEntry[]; missed: string[] }> {
        const startedAt = Date.now();
        const present: string[] = [];
        const missed: string[] = [];
        for (const filePath of files) {
            (fs.existsSync(filePath) ? present : missed).push(filePath);
        }
        const entries = present.length > 0
            ? await this.reAnalyzeFiles(present, rootPath)
            : [];
        if (entries === null) {
            const away = await Promise.all(present.map((filePath) => awayOrChangedSince(filePath, startedAt)));
            if (!away.includes(true)) {
                throw new Error('Normal incremental analysis failed.');
            }
            return { results: [], missed: files };
        }
        const results: AnalysisFileEntry[] = [];
        for (const [index, entry] of entries.entries()) {
            if (entry.status === 'error' && await awayOrChangedSince(present[index], startedAt)) {
                missed.push(present[index]);
            } else {
                results.push(entry);
            }
        }
        return { results, missed };
    }

    async applyIncrementalChanges(
        session: UnifiedAnalysisSession,
        changeSet: IncrementalChangeSet,
        hashTracker: FileHashTracker,
        options: { notifyClients?: boolean } = {},
    ): Promise<boolean> {
        try {
            return await this.mergeIncrementalChanges(session, changeSet, hashTracker, options);
        } catch (error) {
            logger.error('Error applying incremental changes:', error);
            return false;
        }
    }

    /** As applyIncrementalChanges, but rejects when data.json could not be read or written: false only means nothing changed. */
    async mergeIncrementalChanges(
        session: UnifiedAnalysisSession,
        changeSet: IncrementalChangeSet,
        hashTracker: FileHashTracker,
        options: { notifyClients?: boolean } = {},
    ): Promise<boolean> {
        if (!session.savedFilesPath) {
            throw new Error('No saved files path in session');
        }

        const dataJsonPath = path.join(session.savedFilesPath, 'data.json');
        if (!(await fileExists(dataJsonPath))) {
            throw new Error(`data.json not found at ${dataJsonPath}`);
        }

        const currentData = JSON.parse(await fs.promises.readFile(dataJsonPath, 'utf8'));
        const xrFormat = isXRDataFormat(currentData);
        const removedFiles = changeSet.removedFiles ?? [];
        const updatedResults = changeSet.updatedResults ?? [];
        const addedFiles = changeSet.addedFiles ?? [];

        // In this order; each non-empty step yields to the event loop after it runs.
        const steps: ReadonlyArray<readonly [number, () => boolean | Promise<boolean>]> = [
            [removedFiles.length, () => this.applyRemovedFiles(currentData, removedFiles, hashTracker)],
            [updatedResults.length, () => this.applyUpdatedResults(currentData, xrFormat, updatedResults)],
            [addedFiles.length, () => this.applyAddedFiles(currentData, xrFormat, session, addedFiles, hashTracker)],
        ];
        let hasChanges = false;
        for (const [count, applyStep] of steps) {
            if (count > 0) {
                hasChanges = await applyStep() || hasChanges;
                await this.yieldToEventLoop();
            }
        }

        if (!hasChanges) {
            return false;
        }

        const changedCount = removedFiles.length + updatedResults.length + addedFiles.length;
        await this.publishChanges(session, dataJsonPath, currentData, xrFormat, changedCount, options);
        return true;
    }

    /**
     * Persists a changed data.json and tells everyone: the LivePanel summary is
     * recomputed and stamped, the file is replaced atomically, the update event
     * fires, the clients are notified unless the caller opted out, and the
     * status bar shows the size of the change set.
     */
    private async publishChanges(
        session: UnifiedAnalysisSession,
        dataJsonPath: string,
        currentData: XRAnalysisData | LivePanelAnalysisData,
        xrFormat: boolean,
        changedCount: number,
        options: { notifyClients?: boolean },
    ): Promise<void> {
        if (!xrFormat) {
            const livePanelData = currentData as LivePanelAnalysisData;
            recalculateLivePanelSummary(livePanelData);
            if (!livePanelData.summary) {
                livePanelData.summary = {};
            }
            livePanelData.summary.analyzedAt = new Date().toISOString();
        }

        await this.writeJsonAtomically(dataJsonPath, currentData);
        publishAnalysisData(session, options);
        getHost().notifier.status(
            `$(check) Code-XR re-analysis updated ${changedCount} file(s)`,
            2000,
        );
    }

    private applyRemovedFiles(currentData: AnalysisData, removedFiles: string[], hashTracker: FileHashTracker): boolean {
        removedFiles.forEach((removedPath) => hashTracker.untrackFile(removedPath));
        return removeDeletedFiles(currentData, removedFiles);
    }

    private applyUpdatedResults(currentData: AnalysisData, xrFormat: boolean, updatedResults: AnalysisFileEntry[]): boolean {
        if (updatedResults.length === 0) {
            return false;
        }

        return xrFormat
            ? upsertXRFiles(currentData as XRAnalysisData, updatedResults)
            : upsertLivePanelFiles(currentData as LivePanelAnalysisData, updatedResults);
    }

    private async applyAddedFiles(
        currentData: AnalysisData,
        xrFormat: boolean,
        session: UnifiedAnalysisSession,
        addedFiles: string[],
        hashTracker: FileHashTracker,
    ): Promise<boolean> {
        const filesToAnalyze: string[] = [];

        for (const filePath of addedFiles) {
            const alreadyExists = xrFormat
                ? hasMatchingXRFile(currentData as XRAnalysisData, filePath)
                : hasMatchingLivePanelFile(currentData as LivePanelAnalysisData, filePath);

            if (!alreadyExists) {
                filesToAnalyze.push(filePath);
            }
        }

        if (filesToAnalyze.length === 0) {
            return false;
        }

        let reanalysisResults: AnalysisFileEntry[] = [];
        try {
            const results = await this.executePython.executeFileReanalysis(filesToAnalyze);
            reanalysisResults = withRootRelativePaths(Array.isArray(results) ? results : [results], filesToAnalyze, session.targetPath);
        } catch (error) {
            logger.error('Error analyzing new files:', error);
        }

        const resultsToUpsert: AnalysisFileEntry[] = [];
        for (const [index, filePath] of filesToAnalyze.entries()) {
            const result = reanalysisResults[index] && reanalysisResults[index].success !== false
                ? reanalysisResults[index]
                : createEmptyFileEntry(filePath, session.targetPath);
            resultsToUpsert.push(result);

            try {
                const hash = await SHA256Generator.generateFileHash(filePath);
                await hashTracker.trackNewFile(filePath, hash);
            } catch (hashError) {
                logger.error(`Error hashing added file ${filePath}:`, hashError);
                await hashTracker.trackNewFile(filePath, '');
            }
        }

        if (xrFormat) {
            upsertXRFiles(currentData as XRAnalysisData, resultsToUpsert);
        } else {
            upsertLivePanelFiles(currentData as LivePanelAnalysisData, resultsToUpsert);
        }

        return true;
    }

    private async writeJsonAtomically(filePath: string, data: unknown): Promise<void> {
        await replaceFile(filePath, JSON.stringify(data, null, 2));
    }

    private async yieldToEventLoop(): Promise<void> {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}
