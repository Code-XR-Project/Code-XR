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
import { changedSince, DirectoryScopeSnapshot, FileStatSnapshot, MISSING_TARGET_RETRY_MS, PAUSED_RETRY_MS, scanDirectoryScope } from './directorySnapshot';
import { AnalysisSourceChangeBatch, analysisRefreshCoordinator, type MayHaveMisread } from '../refresh/analysisRefreshCoordinator';
import { getLogger } from '../../../platform/logging/sink';
import { SerialQueue } from '../../common/serialTasks';
import { getHost } from '../../host/hostRegistry';
import type { CoreContext } from '../../host/hostPaths';

const logger = getLogger('DIRECTORY_WATCHER_ORCHESTRATOR');

export class DirectoryWatcherOrchestrator {
    private watchers: Map<string, fs.FSWatcher> = new Map();
    private debounceManager: DebounceManager | null = null;
    private watcherId: string | null = null;
    private isWatching = false;
    /** The session is over: nothing that was waiting may start a watcher or publish again. */
    private stopped = false;
    /** Auto-analysis was switched off: what is saved until it is on again has nobody to look at it. */
    private paused = false;
    private pauseTimer: NodeJS.Timeout | undefined;
    private targetTimer: NodeJS.Timeout | undefined;
    private reconciling: Promise<boolean> | null = null;
    private nextReconcile: Promise<boolean> | null = null;
    /** When the last listing of the folder began, for the refresh coordinator. */
    private listedAt = 0;
    /** What was renamed, came or went since the last listing: the files of a folder that is moved and moved back look untouched. */
    private moved = new Set<string>();
    /** Refreshes of the views that share data.json, one after another. */
    private readonly refreshes = new SerialQueue();
    /** The change whose failed refresh the person was told of. */
    private toldRevision: number | undefined;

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
        const runNormalRefresh = (batch: AnalysisSourceChangeBatch) => this.refreshes.run(() => this.refreshOrTell(batch));
        this.refreshDisposables.push(
            analysisRefreshCoordinator.registerHandler(session.id, 'single', runNormalRefresh),
            analysisRefreshCoordinator.registerHandler(session.id, 'historical-compare', runNormalRefresh),
            analysisRefreshCoordinator.onFullRead(session.id, () => void (this.isWatching && !this.paused && this.reconcileSource(true))),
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
            if (this.stopped) {
                return null;
            }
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
            if (this.stopped) {
                return;
            }
            if (newDelayMs === -1) {
                this.pause();
                return;
            }

            this.debounceManager?.updateDelay(newDelayMs);
            if (this.paused) {
                this.paused = false;
                void this.reconcileSource(true);
            }
        } catch (error) {
            logger.error(`WATCHER: Error updating debounce`, error);
        }
    }

    /**
     * Auto-analysis is off. Another window may switch it on, and only its own
     * analyses are told, so this one looks at the setting until then.
     */
    private pause(): void {
        this.debounceManager?.cancel();
        this.paused = true;
        clearTimeout(this.pauseTimer);
        this.pauseTimer = setTimeout(() => void this.updateDebounceConfiguration(), PAUSED_RETRY_MS);
        this.pauseTimer.unref?.();
    }

    private async handleDirectoryChange(dirPath: string, eventType: string, filename?: string): Promise<void> {
        if (this.stopped) {
            return;
        }
        const registry = UnifiedSessionRegistry.getInstance(this.context);
        if (!registry.getSession(this.session.id)) {
            await this.stopWatching();
            return;
        }

        try {
            const autoEnabled = await this.configurationStorage.getAutoAnalysisEnabled();
            if (!autoEnabled) {
                if (!this.stopped) {
                    this.pause();
                }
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
        if (eventType === 'rename') {
            this.handleRename(dirPath, entryName, fullPath);
            return;
        }
        if (this.sourceHashTracker.shouldSkipEvent(entryName) || shouldIgnoreDirectoryName(entryName)) {
            return;
        }

        if (this.isFolder(fullPath)) {
            if (this.session.isDeep) {
                this.scheduleDebouncedReanalysis(`directory-${eventType}`);
            }
            return;
        }

        if (isRelevantDirectoryEvent(fullPath, this.sourceHashTracker.getTrackedPaths())) {
            this.scheduleDebouncedReanalysis(`file-${eventType}`);
        }
    }

    /** Something appeared, went away or was replaced in a watched folder, or the folder itself did. */
    private handleRename(dirPath: string, entryName: string, fullPath: string): void {
        const itself = entryName === path.basename(dirPath);
        const skipped = shouldIgnoreDirectoryName(entryName)
            || (this.sourceHashTracker.shouldSkipEvent(entryName) && !this.isFolder(fullPath));
        if (skipped && !itself) {
            return;
        }
        this.moved.add(itself ? dirPath : fullPath);
        this.forgetWatchersUnder(itself ? dirPath : fullPath);
        this.scheduleDebouncedReanalysis(`rename-${entryName}`);
    }

    /** A folder may have a name that is skipped for a file, such as Company.lib; one that was deleted is known by its watcher. */
    private isFolder(fullPath: string): boolean {
        try {
            return this.watchers.has(fullPath) || fs.statSync(fullPath).isDirectory();
        } catch {
            return false;
        }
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
                if (!this.stopped) {
                    this.pause();
                }
                return;
            }
            await this.reconcileSource(true);
        } catch (error) {
            logger.error(`WATCHER: Error in debounce callback`, error);
        }
    }

    /**
     * One comparison with the disk at a time: with two, the older listing
     * could take a file the newer one had just found for deleted. Requests
     * that arrive meanwhile share the next one.
     */
    private reconcileSource(stopWhenSessionMissing: boolean): Promise<boolean> {
        if (this.reconciling) {
            this.nextReconcile ??= this.reconciling.then(() => {
                this.nextReconcile = null;
                return this.reconcileSource(stopWhenSessionMissing);
            });
            return this.nextReconcile;
        }
        this.reconciling = this.compareWithDisk(stopWhenSessionMissing).finally(() => {
            this.reconciling = null;
        });
        return this.reconciling;
    }

    /**
     * The analysed folder is gone, as after a checkout of a branch without it.
     * The analysis stays as it was, and follows the folder again once it is back.
     */
    private waitForTarget(): void {
        this.forgetWatchersUnder(this.session.targetPath);
        this.lookLater();
    }

    /** For what no event may tell: the target came back, or the system dropped a watcher. */
    private lookLater(): void {
        clearTimeout(this.targetTimer);
        this.targetTimer = setTimeout(() => void this.reconcileSource(true), MISSING_TARGET_RETRY_MS);
        this.targetTimer.unref?.();
    }

    /** What is in the analysed folder now; null when there is nothing to compare with. */
    private async listTarget(): Promise<DirectoryScopeSnapshot | null> {
        const snapshot = await scanDirectoryScope(this.session.targetPath, this.session.isDeep);
        if (this.stopped) {
            return null;
        }
        if (!fs.existsSync(this.session.targetPath)) {
            this.waitForTarget();
            return null;
        }
        return snapshot;
    }

    private async compareWithDisk(stopWhenSessionMissing: boolean): Promise<boolean> {
        try {
            const registry = UnifiedSessionRegistry.getInstance(this.context);
            if (!registry.getSession(this.session.id)) {
                if (stopWhenSessionMissing) {
                    await this.stopWatching();
                }
                return false;
            }

            const startedAt = analysisRefreshCoordinator.now();
            const moved = this.moved;
            this.moved = new Set();
            const snapshot = await this.listTarget();
            if (!snapshot) {
                moved.forEach((filePath) => this.moved.add(filePath));
                return false;
            }
            const mayHaveMisread = await analysisRefreshCoordinator.filesReadSince(this.session.id, this.listedAt);
            this.listedAt = startedAt;
            if (await this.syncDirectoryWatchers(snapshot.watchedDirectories) > 0) {
                // Something may have been saved there between the listing and its watcher.
                this.scheduleDebouncedReanalysis('new-folders');
            }

            const { changed, added, removed } = await this.trackChanges(snapshot, mayHaveMisread, moved);
            if (this.stopped) {
                return false;
            }
            this.session.filesToHash = this.sourceHashTracker.getTrackedFiles();
            removed.push(...analysisRefreshCoordinator.takeGoneUnseen(this.session.id, [...removed, ...snapshot.files.map(({ filePath }) => filePath)]));

            if (changed.length === 0 && added.length === 0 && removed.length === 0) {
                logger.debug(() => `No actual changes detected for ${this.session.targetPath}`);
                return false;
            }

            const sourceRevision = analysisRefreshCoordinator.publishChanges(this.session.id, {
                changedFiles: changed,
                addedFiles: added,
                removedFiles: removed,
            });
            logger.debug(() => `Source revision ${sourceRevision} queued `
                + `(${changed.length} changed, ${added.length} added, ${removed.length} removed)`);
            return true;
        } catch (error) {
            logger.error(`WATCHER: Error reconciling directory source`, error);
            return false;
        }
    }

    /** What differs from the tracked files, which from here on are these. */
    private async trackChanges(snapshot: DirectoryScopeSnapshot, mayHaveMisread: MayHaveMisread, moved: ReadonlySet<string>): Promise<{ changed: string[]; added: string[]; removed: string[] }> {
        const currentByPath = new Map(snapshot.files.map((entry) => [entry.filePath, entry]));
        this.sourceHashTracker.noteMoved(moved);
        const diff = this.sourceHashTracker.diffAgainst(snapshot.files, mayHaveMisread);
        const changed = await this.sourceHashTracker.resolveActuallyChanged(diff.suspectedChanged, currentByPath, mayHaveMisread);
        // A new file has nothing to compare with: this only starts tracking it.
        await this.sourceHashTracker.resolveActuallyChanged(diff.added, currentByPath);
        diff.removed.forEach((filePath) => this.sourceHashTracker.untrackFile(filePath));
        return { changed, added: diff.added, removed: diff.removed };
    }

    /** As for a single file (fileWatcherOrchestrator.ts): the page keeps old numbers, so the person is told. */
    private async refreshOrTell(batch: AnalysisSourceChangeBatch): Promise<void> {
        try {
            await this.applyNormalRefresh(batch);
        } catch (error) {
            // Once for both modes that share data.json.
            if (!this.stopped && this.toldRevision !== batch.sourceRevision) {
                this.toldRevision = batch.sourceRevision;
                void getHost().notifier.notify('error', `Failed to update analysis for ${path.basename(this.session.targetPath)}`);
            }
            throw error;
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
        const results = await this.reAnalyzer.analyseAgain([...batch.changedFiles, ...batch.addedFiles], this.session.targetPath);
        if (this.stopped) {
            return;
        }
        await this.reAnalyzer.mergeIncrementalChanges(
            this.session,
            { removedFiles: batch.removedFiles, updatedResults: results },
            this.normalHashTracker,
            { notifyClients: this.session.analysisMode !== 'XR' },
        );
        this.normalHashTracker.replaceAll(this.sourceHashTracker.getTrackedFiles());
    }

    /** Closes the watchers of a folder that was deleted, moved or replaced: they follow the old one, even when another takes its name. */
    private forgetWatchersUnder(folder: string): void {
        if (!this.watchers.has(folder)) {
            return;
        }
        for (const [dirPath, watcher] of this.watchers) {
            if (dirPath === folder || dirPath.startsWith(folder + path.sep)) {
                this.watchers.delete(dirPath);
                watcher.close();
            }
        }
    }

    /** Watches exactly these folders, and returns how many of them were not watched yet. */
    private async syncDirectoryWatchers(nextDirectories: Iterable<string>): Promise<number> {
        const targetDirectories = new Set(nextDirectories);
        let opened = 0;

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
                // Windows reports a deleted folder as an error, and an error nobody
                // listens to is an uncaught exception. The next listing watches it again.
                watcher.on('error', (error) => {
                    logger.warn(`WATCHER: Lost the watcher of ${dirPath}`, error);
                    watcher.close();
                    if (this.watchers.get(dirPath) === watcher) {
                        this.watchers.delete(dirPath);
                        this.lookLater();
                    }
                });
                this.watchers.set(dirPath, watcher);
                opened += 1;
            } catch (watchError) {
                logger.error(`WATCHER: Failed to watch ${dirPath}`, watchError);
            }
        }

        this.isWatching = this.watchers.size > 0;
        return opened;
    }

    private cleanup(): void {
        this.stopped = true;
        clearTimeout(this.targetTimer);
        clearTimeout(this.pauseTimer);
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
