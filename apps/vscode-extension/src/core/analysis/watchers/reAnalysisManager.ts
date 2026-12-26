/**
 * Re-Analysis Manager
 * Handles incremental refresh of analysis artifacts after watcher-triggered changes.
 */

import * as path from 'path';
import * as fs from 'fs/promises';
import { UnifiedAnalysisSession } from '../session/analysisSession';
import { ExecutePython } from '../python/executePython';
import { liveChannelHub } from '../../server/live/liveChannelHub';
import { FileRequirementProcessor } from '../processors/FileRequirementProcessor';
import { buildFileSummary, FILE_SUMMARY_FILE } from '../utils/fileSummary';
import { fileExists } from '../utils/fileExists';
import { replaceFile } from '../../common/replaceFile';
import { SaveFiles } from '../utils/saveFiles';
import { filesOfData } from './directoryReanalysisData';
import { getFileStatSnapshot, isStillAsItWas } from './directorySnapshot';
import { analysisRefreshCoordinator } from '../refresh/analysisRefreshCoordinator';
import { publishAnalysisData } from '../refresh/publishAnalysisData';
import { ANALYSIS_STORAGE_FOLDERS } from '../launch/storageFolders';
import { getLogger } from '../../../platform/logging/sink';
import type { CoreContext } from '../../host/hostPaths';

const logger = getLogger('RE_ANALYSIS_MANAGER');

export class ReAnalysisManager {
    private executePython: ExecutePython;

    constructor(private context: CoreContext) {
        this.executePython = new ExecutePython(context);
    }

    async executeDataJsonRegeneration(
        session: UnifiedAnalysisSession,
        options: { notifyClients?: boolean; silent?: boolean } = {},
    ): Promise<boolean> {
        try {
            if (!session.savedFilesPath) {
                throw new Error(`Session ${session.id} does not have saved files path`);
            }

            if (!(await fileExists(session.targetPath))) {
                throw new Error(`Target file does not exist: ${session.targetPath}`);
            }

            const before = await getFileStatSnapshot(session.targetPath);
            const analysisData = await this.executePython.executeAnalysis(session, { silent: options.silent === true });
            if (session.targetType === 'file' && analysisData?.length === 0 && !await isStillAsItWas(session.targetPath, before)) {
                throw new Error(`The file was away while it was read: ${session.targetPath}`);
            }
            const newDataJsonContent = JSON.stringify(analysisData, null, 2);
            const dataJsonPath = path.join(session.savedFilesPath, 'data.json');

            // Before data.json: the page reads it when that one has no rows.
            const fileSummary = await buildFileSummary(session, analysisData, this.executePython);
            if (fileSummary) {
                await replaceFile(path.join(session.savedFilesPath, FILE_SUMMARY_FILE), fileSummary);
            }

            // Whole or not at all: an open page reads this file while it is written.
            await replaceFile(dataJsonPath, newDataJsonContent);
            publishAnalysisData(session, options);
            if (session.targetType === 'directory') {
                analysisRefreshCoordinator.noteFullRead(session.id, filesOfData(analysisData, session.targetPath));
            }

            return true;
        } catch (error) {
            logger.error('Error in data.json regeneration:', error);
            return false;
        }
    }

    async executeVisualizeDOMRegeneration(session: UnifiedAnalysisSession): Promise<boolean> {
        try {
            if (!(await fileExists(session.targetPath))) {
                throw new Error(`Target HTML file does not exist: ${session.targetPath}`);
            }

            const processor = new FileRequirementProcessor(this.context);
            const processedFiles = await processor.processRequirements(session);
            if (processedFiles.loadedFiles.size === 0) {
                throw new Error('No processed VisualizeDOM files were generated');
            }

            const saveFiles = new SaveFiles();
            const savedPath = await saveFiles.saveFilesToStorage(
                processedFiles.loadedFiles,
                ANALYSIS_STORAGE_FOLDERS.visualizeDOM,
                session.outputDirectory,
                this.context,
            );

            session.savedFilesPath = savedPath;
            await this.removeLegacyDomDataJson(savedPath);

            const htmlContent = this.extractVisualizeDOMHtmlContent(session, processedFiles.loadedFiles);
            liveChannelHub.publish(session.id, 'htmlUpdated', {
                htmlContent,
                action: 'reload-html',
                message: 'HTML DOM content has been updated',
            });

            return true;
        } catch (error) {
            logger.error('Error in VisualizeDOM regeneration:', error);
            return false;
        }
    }

    private extractVisualizeDOMHtmlContent(session: UnifiedAnalysisSession, loadedFiles: Map<string, string>): string {
        if (typeof session.metadata.domHtmlContent === 'string' && session.metadata.domHtmlContent.length > 0) {
            return session.metadata.domHtmlContent;
        }

        const indexHtml = loadedFiles.get('index.html');
        if (!indexHtml) {
            return '';
        }

        const payloadMatch = indexHtml.match(/window\.__CODEXR_DOM_HTML_PAYLOAD__\s*=\s*("(?:\\.|[^"\\])*");/);
        if (!payloadMatch) {
            return '';
        }

        try {
            return JSON.parse(payloadMatch[1]);
        } catch {
            return '';
        }
    }

    private async removeLegacyDomDataJson(savedPath: string): Promise<void> {
        const legacyDataJsonPath = path.join(savedPath, 'data.json');
        try {
            await fs.unlink(legacyDataJsonPath);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException)?.code;
            if (code !== 'ENOENT') {
                logger.warn('Failed to remove legacy DOM data.json:', error);
            }
        }
    }
}
