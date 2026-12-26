/**
 * Live Panel Analysis Launcher
 * Handles the launch and orchestration of Live Panel analysis for both files and directories.
 *
 * Delegates the common 4-step pipeline to {@link executeLaunchPipeline},
 * providing only LivePanel-specific configuration (theme, folder name, watcher type).
 */

import { UnifiedAnalysisSession } from '../session/analysisSession';
import { UnifiedSessionRegistry } from '../session/sessionRegistry';
import type { ProcessedRequirements } from '../processors/analysisBootstrap';
import { FileRequirementProcessor } from '../processors/FileRequirementProcessor';
import { SessionWatcherManager } from '../watchers/sessionWatcherManager';
import { AnalysisConfigurationStorage } from '../configuration/analysisConfigurationStorage';
import { executeLaunchPipeline } from './launchPipeline';
import { ANALYSIS_STORAGE_FOLDERS } from '../launch/storageFolders';
import { getLogger } from '../../../platform/logging/sink';
import type { CoreContext } from '../../host/hostPaths';

const logger = getLogger('LAUNCHER_LIVE_PANEL');

const LOG_PREFIX = 'NEW_LAUNCHER_LIVEPANEL_ANALYSIS';

/** Step 1 of both LivePanel launches: process the requirements with the configured view theme. */
async function processThemedRequirements(
    session: UnifiedAnalysisSession,
    context: CoreContext,
    configStorage: AnalysisConfigurationStorage,
): Promise<ProcessedRequirements> {
    const currentTheme = await configStorage.getViewTheme();
    logger.debug(() => `${LOG_PREFIX}: Using theme: ${currentTheme}`);
    const processor = new FileRequirementProcessor(context);
    return processor.processRequirements(session, currentTheme);
}

/** The watcher step of both LivePanel launches; a failure rejects (the pipeline reports it). */
async function startSessionWatcher(
    session: UnifiedAnalysisSession,
    context: CoreContext,
): Promise<string | undefined | null> {
    const watcher = new SessionWatcherManager(context);
    return watcher.startWatchingSession(session);
}

export class LauncherLivePanel {

    /**
     * Launch Live Panel analysis for a file using session
     */
    static async launchFileLivePanelAnalysis(
        session: UnifiedAnalysisSession,
        context: CoreContext,
    ): Promise<void> {
        const registry = UnifiedSessionRegistry.getInstance(context);
        const configStorage = AnalysisConfigurationStorage.getInstance(context);

        await executeLaunchPipeline(session, context, {
            logPrefix: LOG_PREFIX,
            folderName: ANALYSIS_STORAGE_FOLDERS.file,
            progress: { process: 20, save: 40, watcherOrServer: 60, serverOrWatcher: 80, done: 100 },

            preValidation: async () => {
                if (!session.hash256) {
                    logger.error(`${LOG_PREFIX}: File hash not found in session ${session.id}`);
                    registry.updateSessionStatus(session.id, 'error', 100);
                    throw new Error('File hash not found');
                }
                logger.debug(() => `${LOG_PREFIX}: File hash from session: ${session.hash256.substring(0, 12)}...`);
            },

            processRequirements: () => processThemedRequirements(session, context, configStorage),
            startWatcher: () => startSessionWatcher(session, context),
        });
    }

    /**
     * Launch Live Panel analysis for a directory using session
     */
    static async launchDirectoryLivePanelAnalysis(
        session: UnifiedAnalysisSession,
        context: CoreContext,
    ): Promise<void> {
        const configStorage = AnalysisConfigurationStorage.getInstance(context);

        await executeLaunchPipeline(session, context, {
            logPrefix: LOG_PREFIX,
            folderName: ANALYSIS_STORAGE_FOLDERS.directory,
            progress: { process: 20, save: 40, watcherOrServer: 60, serverOrWatcher: 80, done: 100 },

            preValidation: async () => {
                const files = session.filesToHash ?? [];
                logger.debug(() => `${LOG_PREFIX}: Directory session target path: ${session.targetPath}`);
                logger.debug(() => `${LOG_PREFIX}: Directory session deep mode: ${session.isDeep ? 'enabled' : 'disabled'}`);
                logger.debug(() => `${LOG_PREFIX}: Session currently tracks ${files.length} hashed files`);
                logger.debug(() => `${LOG_PREFIX}: Directory targets will be resolved by the Python coordinator during the initial analysis`);

                if (files.length === 0) {
                    logger.debug(() => `${LOG_PREFIX}: filesToHash will be populated after the initial directory analysis completes`);
                }
            },

            processRequirements: () => processThemedRequirements(session, context, configStorage),
            startWatcher: () => startSessionWatcher(session, context),
        });
    }
}
