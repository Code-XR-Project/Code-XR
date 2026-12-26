/**
 * File Watcher Orchestrator
 * Handles file-based re-analysis for XR, LivePanel and VisualizeDOM sessions.
 */

import * as fs from 'fs';
import * as path from 'path';
import { UnifiedAnalysisSession } from '../session/analysisSession';
import { UnifiedSessionRegistry } from '../session/sessionRegistry';
import { ReAnalysisManager } from './reAnalysisManager';
import { DebounceManager } from './debounceManager';
import { AnalysisConfigurationStorage } from '../configuration/analysisConfigurationStorage';
import { loadAutoAnalysisDelay } from './configurationConverter';
import { FileStatSnapshot, getFileStatSnapshot, isStillAsItWas, isUntouched, MISSING_TARGET_RETRY_MS, PAUSED_RETRY_MS } from './directorySnapshot';
import { SHA256Generator } from '../utils/sha256Generator';
import { AnalysisSourceChangeBatch, analysisRefreshCoordinator } from '../refresh/analysisRefreshCoordinator';
import { getLogger } from '../../../platform/logging/sink';
import { getHost } from '../../host/hostRegistry';
import { SerialQueue } from '../../common/serialTasks';
import type { CoreContext } from '../../host/hostPaths';

const logger = getLogger('FILE_WATCHER_ORCHESTRATOR');

export class FileWatcherOrchestrator {
    private watcher: fs.FSWatcher | null = null;
    private debounceManager: DebounceManager | null = null;
    private reAnalysisManager: ReAnalysisManager;
    private watcherId: string | null = null;
    private isWatching = false;
    private configurationStorage: AnalysisConfigurationStorage;
    private lastKnown: FileStatSnapshot | null = null;
    /** When the watcher last looked at the file, for the refresh coordinator. */
    private lookedAt = 0;
    private lastDetectedHash: string;
    private refreshDisposables: Array<() => void> = [];
    /** The session is over: a refresh that was running must not touch it again. */
    private stopped = false;
    /** Auto-analysis was switched off: what is saved until it is on again has nobody to look at it. */
    private paused = false;
    private pauseTimer: NodeJS.Timeout | undefined;
    /** The folder of the file was moved, or went away: the file is the same when it is back, and a run may have missed it. */
    private folderMoved = false;
    private parentTimer: NodeJS.Timeout | undefined;
    /** Refreshes of the views that share data.json, one after another. */
    private readonly refreshes = new SerialQueue();

    constructor(
        private session: UnifiedAnalysisSession,
        private context: CoreContext,
    ) {
        this.reAnalysisManager = new ReAnalysisManager(context);
        this.configurationStorage = AnalysisConfigurationStorage.getInstance(context);
        this.lastDetectedHash = session.hash256;
        const refresh = (batch: AnalysisSourceChangeBatch) => this.refreshes.run(() => this.applyRefresh(batch));
        this.refreshDisposables.push(
            analysisRefreshCoordinator.registerHandler(session.id, 'single', refresh),
            analysisRefreshCoordinator.registerHandler(session.id, 'historical-compare', refresh),
        );
    }

    async startWatching(): Promise<string | null> {
        if (this.isWatching) {
            return this.watcherId;
        }

        const targetPath = this.session.targetPath;
        if (!fs.existsSync(targetPath)) {
            logger.error(`Target file does not exist: ${targetPath}`);
            return null;
        }

        try {
            this.watchParentFolder();
            this.isWatching = true;
            this.watcherId = `watcher_${this.session.id}_${Date.now()}`;
        } catch (error) {
            logger.error('Error starting file watcher:', error);
            this.isWatching = false;
            return null;
        }

        const initialSnapshot = await getFileStatSnapshot(targetPath);
        const currentHash = await SHA256Generator.generateFileHash(targetPath).catch(() => undefined);
        if (currentHash !== this.lastDetectedHash) {
            // Saved while the analysis ran, before anything watched it.
            void this.onFileChanged('changed-during-analysis');
        } else if (initialSnapshot) {
            this.lastKnown = initialSnapshot;
        }
        return this.watcherId;
    }

    private watchParentFolder(): void {
        const parentDirectory = path.dirname(this.session.targetPath);
        const targetName = path.basename(this.session.targetPath);
        const watcher = fs.watch(parentDirectory, (eventType, filename) => {
            if (!filename || filename === targetName) {
                void this.onFileChanged(eventType);
            } else if (eventType === 'rename' && filename === path.basename(parentDirectory)) {
                this.followParentFolder();
            }
        });
        // Windows reports a deleted folder as an error, and an error nobody
        // listens to is an uncaught exception.
        watcher.on('error', (error) => {
            logger.warn(`Lost the watcher of ${parentDirectory}`, error);
            this.followParentFolder();
        });
        this.watcher = watcher;
    }

    /**
     * The folder of the file was deleted or moved, as by a checkout of a
     * branch without it: a watcher follows the old folder, so this opens
     * another on the path, now or once there is a folder there again.
     */
    private followParentFolder(): void {
        this.folderMoved = true;
        this.watcher?.close();
        this.watcher = null;
        clearTimeout(this.parentTimer);
        if (this.stopped) {
            return;
        }
        try {
            this.watchParentFolder();
            void this.onFileChanged('folder-is-back');
        } catch {
            this.parentTimer = setTimeout(() => this.followParentFolder(), MISSING_TARGET_RETRY_MS);
            this.parentTimer.unref?.();
        }
    }

    public async updateDebounceConfiguration(): Promise<void> {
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
            void this.executeReAnalysisIfNeeded();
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

    private async onFileChanged(eventType: string): Promise<void> {
        const sessionRegistry = UnifiedSessionRegistry.getInstance(this.context);
        const currentSession = sessionRegistry.getSession(this.session.id);
        if (!currentSession) {
            this.stopWatching();
            return;
        }

        const delayMs = await loadAutoAnalysisDelay(this.configurationStorage);
        if (this.stopped) {
            return;
        }

        if (delayMs === -1) {
            this.pause();
            return;
        }

        if (this.debounceManager) {
            this.debounceManager.dispose();
        }

        this.debounceManager = new DebounceManager(
            delayMs,
            async () => {
                await this.executeReAnalysisIfNeeded();
            },
            path.basename(this.session.targetPath),
        );
        this.debounceManager.start();
        logger.debug(() => `Debounce restarted after ${eventType} for ${this.session.targetPath}`);
    }

    public async reconcileNow(): Promise<boolean> {
        return this.executeReAnalysisIfNeeded();
    }

    private async executeReAnalysisIfNeeded(): Promise<boolean> {
        const sessionRegistry = UnifiedSessionRegistry.getInstance(this.context);
        const currentSession = sessionRegistry.getSession(this.session.id);
        if (!currentSession) {
            this.stopWatching();
            return false;
        }

        const startedAt = analysisRefreshCoordinator.now();
        const statSnapshot = await getFileStatSnapshot(this.session.targetPath);
        if (!statSnapshot) {
            logger.warn(`Target file is not accessible yet: ${this.session.targetPath}`);
            return false;
        }

        if (isUntouched(this.lastKnown, statSnapshot) && !this.folderMoved) {
            logger.debug(() => `Ignoring duplicate event for ${this.session.targetPath}`);
            return false;
        }

        let currentHash: string;
        try {
            currentHash = await SHA256Generator.generateFileHash(this.session.targetPath);
        } catch (error) {
            logger.error('Failed to calculate file hash:', error);
            return false;
        }

        // Touched while an analysis read it: that one may have found something else, or nothing.
        const mayHaveMisread = await analysisRefreshCoordinator.filesReadSince(this.session.id, this.lookedAt);
        const misread = mayHaveMisread(this.session.targetPath, this.lastKnown);
        this.lookedAt = startedAt;
        this.folderMoved = false;
        this.lastKnown = statSnapshot;
        if (currentHash === this.lastDetectedHash && !misread) {
            this.session.metadata.lastModified = new Date(statSnapshot.mtimeMs);
            this.session.metadata.targetSize = statSnapshot.size;
            logger.debug(() => `Skipping re-analysis because hash did not change for ${this.session.targetPath}`);
            return false;
        }

        this.lastDetectedHash = currentHash;
        this.session.metadata.lastModified = new Date(statSnapshot.mtimeMs);
        this.session.metadata.targetSize = statSnapshot.size;
        analysisRefreshCoordinator.publishChanges(this.session.id, {
            changedFiles: [this.session.targetPath],
            addedFiles: [],
            removedFiles: [],
        });
        return true;
    }

    private async applyRefresh(_batch: AnalysisSourceChangeBatch): Promise<void> {
        if (this.stopped) {
            return;
        }
        const before = await getFileStatSnapshot(this.session.targetPath);
        const sessionRegistry = UnifiedSessionRegistry.getInstance(this.context);
        sessionRegistry.updateSessionStatus(this.session.id, 'analyzing', 50);
        const success = this.session.analysisMode === 'VisualizeDOM'
            ? await this.reAnalysisManager.executeVisualizeDOMRegeneration(this.session)
            : await this.reAnalysisManager.executeDataJsonRegeneration(
                this.session,
                { notifyClients: this.session.analysisMode !== 'XR', silent: true },
            );
        if (this.stopped) {
            return; // closed meanwhile, which also stops Python: neither an error nor a session to reopen
        }
        if (!success && !await isStillAsItWas(this.session.targetPath, before)) {
            // Away for a moment, as during a rebase: it is analysed again once it is back.
            sessionRegistry.updateSessionStatus(this.session.id, 'monitoring', 100);
            return;
        }
        if (!success) {
            void getHost().notifier.notify('error', `Failed to update analysis for ${path.basename(this.session.targetPath)}`);
            sessionRegistry.updateSessionStatus(this.session.id, 'monitoring', 100);
            throw new Error('File re-analysis failed.');
        }

        this.session.hash256 = this.lastDetectedHash;
        sessionRegistry.updateSessionStatus(this.session.id, 'monitoring', 100);
        const targetName = path.basename(this.session.targetPath);
        const noun = this.session.analysisMode === 'VisualizeDOM' ? 'HTML visualization' : 'analysis';
        getHost().notifier.status(`$(check) Code-XR re-analysis updated ${noun} for ${targetName}`, 2000);
        logger.debug(() => `Re-analysis completed for ${targetName}`);
    }

    stopWatching(): void {
        this.stopped = true;
        clearTimeout(this.parentTimer);
        clearTimeout(this.pauseTimer);
        if (this.watcher) {
            this.watcher.close();
            this.watcher = null;
        }

        if (this.debounceManager) {
            this.debounceManager.dispose();
            this.debounceManager = null;
        }
        for (const dispose of this.refreshDisposables.splice(0)) {
            dispose();
        }

        this.isWatching = false;
        this.watcherId = null;
    }
}

export default FileWatcherOrchestrator;
