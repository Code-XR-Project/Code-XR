/**
 * Directory Watcher Orchestrator
 * Monitors directory sessions and performs incremental re-analysis after debounce.
 */

import * as fs from 'fs';
import * as path from 'path';
import { UnifiedAnalysisSession } from '../session/analysisSession';
import { UnifiedSessionRegistry } from '../session/sessionRegistry';
import { DebounceManager } from './debounceManager';
import { AnalysisConfigurationStorage } from '../configuration/analysisConfigurationStorage';
import { loadAutoAnalysisDelay } from './configurationConverter';
import { FileHashTracker } from './fileHashTracker';
import { DirectoryReAnalyzer } from './directoryReAnalyzer';
import { ReAnalysisManager } from './reAnalysisManager';
import { isRelevantDirectoryEvent, shouldIgnoreDirectoryName } from './analysisFilePolicy';
import { changedSince, FileStatSnapshot, scanDirectoryScope } from './directorySnapshot';
import { AnalysisSourceChangeBatch, analysisRefreshCoordinator } from '../refresh/analysisRefreshCoordinator';
import { getLogger } from '../../../platform/logging/sink';
import type { CoreContext } from '../../host/hostPaths';

const logger = getLogger('DIRECTORY_WATCHER_ORCHESTRATOR');

export class DirectoryWatcherOrchestrator {
    private watchers: Map<string, fs.FSWatcher> = new Map();
    private debounceManager: DebounceManager | null = null;
    private watcherId: string | null = null;
    private isWatching = false;

    private configurationStorage: AnalysisConfigurationStorage;
    private sourceHashTracker: FileHashTracker;
    private normalHashTracker: FileHashTracker;
    private reAnalyzer: DirectoryReAnalyzer;
    private fullReAnalysisManager: ReAnalysisManager;
    private refreshDisposables: Array<() => void> = [];

    constructor(
        private session: UnifiedAnalysisSession,
        private context: CoreContext,
    ) {
        this.configurationStorage = AnalysisConfigurationStorage.getInstance(context);
        this.sourceHashTracker = new FileHashTracker(session.filesToHash);
        this.normalHashTracker = new FileHashTracker(session.filesToHash);
        this.reAnalyzer = new DirectoryReAnalyzer(context);
        this.fullReAnalysisManager = new ReAnalysisManager(context);
        const runNormalRefresh = this.applyNormalRefresh.bind(this);
        this.refreshDisposables.push(
            analysisRefreshCoordinator.registerHandler(session.id, 'single', runNormalRefresh),
            analysisRefreshCoordinator.registerHandler(session.id, 'historical-compare', runNormalRefresh),
        );
    }

    public async startWatching(): Promise<string | null> {
        try {
            const debounceDelayMs = await loadAutoAnalysisDelay(this.configurationStorage);
            if (debounceDelayMs === -1) {
                return null;
            }

            this.debounceManager = new DebounceManager(
                debounceDelayMs,
                this.handleDebounceCallback.bind(this),
                `Project (${path.basename(this.session.targetPath)})`,
            );
            this.watcherId = `directory_watcher_${this.session.id}_${Date.now()}`;

            const snapshot = await scanDirectoryScope(this.session.targetPath, this.session.isDeep);
            this.leaveOutUnanalysedFiles(snapshot.files);
            await this.syncDirectoryWatchers(snapshot.watchedDirectories);

            this.isWatching = this.watchers.size > 0;
            logger.debug(() => `Started with ${this.watchers.size} watched directories`);
            if (this.isWatching) {
                // What was saved while the analysis ran, before anything watched.
                void this.reconcileSource(true);
            }
            return this.isWatching ? this.watcherId : null;
        } catch (error) {
            logger.error(`WATCHER: Error starting watcher`, error);
            this.cleanup();
            return null;
        }
    }

    /**
     * A file older than the analysis that is not in its results was left out
     * by the backend, not created since. Counting it as new filled the scene
     * with style sheets, or with every file over the limit, on the first save.
     */
    private leaveOutUnanalysedFiles(files: FileStatSnapshot[]): void {
        const { readingStartedAt } = this.session;
        if (readingStartedAt === undefined) {
            return;
        }
        const tracked = this.sourceHashTracker.getTrackedPaths();
        this.sourceHashTracker.leaveOut(
            files.filter((file) => !tracked.has(file.filePath) && !changedSince(file, readingStartedAt)),
        );
    }

    public async stopWatching(): Promise<void> {
        this.cleanup();
    }

    public async updateDebounceConfiguration(): Promise<void> {
        try {
            const newDelayMs = await loadAutoAnalysisDelay(this.configurationStorage);
            if (newDelayMs === -1) {
                this.debounceManager?.cancel();
                return;
            }

            this.debounceManager?.updateDelay(newDelayMs);
        } catch (error) {
            logger.error(`WATCHER: Error updating debounce`, error);
        }
    }

    private async handleDirectoryChange(dirPath: string, eventType: string, filename?: string): Promise<void> {
        const registry = UnifiedSessionRegistry.getInstance(this.context);
        if (!registry.getSession(this.session.id)) {
            await this.stopWatching();
            return;
        }

        try {
            const autoEnabled = await this.configurationStorage.getAutoAnalysisEnabled();
            if (!autoEnabled) {
                this.debounceManager?.cancel();
                return;
            }
        } catch {
            return;
        }

        if (!filename) {
            this.scheduleDebouncedReanalysis('generic-change');
            return;
        }

        const entryName = filename.toString();
        const fullPath = path.join(dirPath, entryName);
        if (this.sourceHashTracker.shouldSkipEvent(entryName) || shouldIgnoreDirectoryName(entryName)) {
            return;
        }

        if (eventType === 'rename') {
            this.scheduleDebouncedReanalysis(`rename-${entryName}`);
            return;
        }

        if (fs.existsSync(fullPath)) {
            try {
                const stats = fs.statSync(fullPath);
                if (stats.isDirectory()) {
                    if (this.session.isDeep) {
                        this.scheduleDebouncedReanalysis(`directory-${eventType}`);
                    }
                    return;
                }
            } catch {
                // Ignore and let the generic path below decide.
            }
        }

        if (!isRelevantDirectoryEvent(fullPath, this.sourceHashTracker.getTrackedPaths())) {
            return;
        }

        this.scheduleDebouncedReanalysis(`file-${eventType}`);
    }

    private scheduleDebouncedReanalysis(reason: string): void {
        if (!this.debounceManager) {
            return;
        }

        logger.debug(() => `Debounce restarted (${reason}) for ${this.session.targetPath}`);
        this.debounceManager.start();
    }

    public async reconcileNow(): Promise<boolean> {
        return this.reconcileSource(false);
    }

    private async handleDebounceCallback(): Promise<void> {
        try {
            const autoEnabled = await this.configurationStorage.getAutoAnalysisEnabled();
            if (!autoEnabled) {
                return;
            }
            await this.reconcileSource(true);
        } catch (error) {
            logger.error(`WATCHER: Error in debounce callback`, error);
        }
    }

    private async reconcileSource(stopWhenSessionMissing: boolean): Promise<boolean> {
        try {
            const registry = UnifiedSessionRegistry.getInstance(this.context);
            if (!registry.getSession(this.session.id)) {
                if (stopWhenSessionMissing) {
                    await this.stopWatching();
                }
                return false;
            }

            const snapshot = await scanDirectoryScope(this.session.targetPath, this.session.isDeep);
            await this.syncDirectoryWatchers(snapshot.watchedDirectories);

            const currentByPath = new Map(snapshot.files.map((entry) => [entry.filePath, entry]));
            const diff = this.sourceHashTracker.diffAgainst(snapshot.files);
            const actuallyChanged = await this.sourceHashTracker.resolveActuallyChanged(diff.suspectedChanged, currentByPath);
            // A new file has nothing to compare with: this only starts tracking it.
            await this.sourceHashTracker.resolveActuallyChanged(diff.added, currentByPath);
            for (const filePath of diff.removed) {
                this.sourceHashTracker.untrackFile(filePath);
            }
            this.session.filesToHash = this.sourceHashTracker.getTrackedFiles();

            if (actuallyChanged.length === 0 && diff.added.length === 0 && diff.removed.length === 0) {
                logger.debug(() => `No actual changes detected for ${this.session.targetPath}`);
                return false;
            }

            const sourceRevision = analysisRefreshCoordinator.publishChanges(this.session.id, {
                changedFiles: actuallyChanged,
                addedFiles: diff.added,
                removedFiles: diff.removed,
            });
            logger.debug(() => `Source revision ${sourceRevision} queued `
                + `(${actuallyChanged.length} changed, ${diff.added.length} added, ${diff.removed.length} removed)`);
            return true;
        } catch (error) {
            logger.error(`WATCHER: Error reconciling directory source`, error);
            return false;
        }
    }

    private async applyNormalRefresh(batch: AnalysisSourceChangeBatch): Promise<void> {
        if (
            batch.forceRefresh
            && batch.changedFiles.length === 0
            && batch.addedFiles.length === 0
            && batch.removedFiles.length === 0
        ) {
            const success = await this.fullReAnalysisManager.executeDataJsonRegeneration(
                this.session,
                { notifyClients: this.session.analysisMode !== 'XR', silent: true },
            );
            if (!success) {
                throw new Error('Normal full analysis refresh failed.');
            }
            this.normalHashTracker.replaceAll(this.sourceHashTracker.getTrackedFiles());
            return;
        }
        // Changed and new files in one run. When it fails nothing is written and
        // the batch waits for the next refresh, instead of new files staying at zero.
        const filesToAnalyze = [...batch.changedFiles, ...batch.addedFiles].filter((filePath) => fs.existsSync(filePath));
        const reanalysisResult = filesToAnalyze.length > 0
            ? await this.reAnalyzer.reAnalyzeFiles(filesToAnalyze, this.session.targetPath)
            : [];
        if (reanalysisResult === null) {
            throw new Error('Normal incremental analysis failed.');
        }
        await this.reAnalyzer.mergeIncrementalChanges(
            this.session,
            { removedFiles: batch.removedFiles, updatedResults: reanalysisResult },
            this.normalHashTracker,
            { notifyClients: this.session.analysisMode !== 'XR' },
        );
        this.normalHashTracker.replaceAll(this.sourceHashTracker.getTrackedFiles());
    }

    private async syncDirectoryWatchers(nextDirectories: Iterable<string>): Promise<void> {
        const targetDirectories = new Set(nextDirectories);

        for (const currentDir of Array.from(this.watchers.keys())) {
            if (targetDirectories.has(currentDir)) {
                continue;
            }

            try {
                this.watchers.get(currentDir)?.close();
            } catch {
                // Ignore watcher close errors during resync.
            }
            this.watchers.delete(currentDir);
        }

        for (const dirPath of targetDirectories) {
            if (this.watchers.has(dirPath)) {
                continue;
            }

            try {
                const watcher = fs.watch(dirPath, (eventType, filename) => {
                    void this.handleDirectoryChange(dirPath, eventType, filename?.toString());
                });
                this.watchers.set(dirPath, watcher);
            } catch (watchError) {
                logger.error(`WATCHER: Failed to watch ${dirPath}`, watchError);
            }
        }

        this.isWatching = this.watchers.size > 0;
    }

    private cleanup(): void {
        for (const watcher of this.watchers.values()) {
            try {
                watcher.close();
            } catch {
                // Ignore cleanup errors.
            }
        }
        this.watchers.clear();

        this.debounceManager?.dispose();
        this.debounceManager = null;
        for (const dispose of this.refreshDisposables.splice(0)) {
            dispose();
        }
        this.isWatching = false;
        this.watcherId = null;
    }
}
