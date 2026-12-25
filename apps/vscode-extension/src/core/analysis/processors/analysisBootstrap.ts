import * as path from 'path';
import { UnifiedAnalysisSession } from '../session/analysisSession';
import { buildFileSummary, FILE_SUMMARY_FILE } from '../utils/fileSummary';
import { ExecutePython } from '../python/executePython';
import { LivePanelParser } from '../parsers/livePanelParser';
import { VisualizeDOMParser } from '../parsers/visualizeDOMParser';
import { buildXRSceneFiles } from '../parsers/xrSceneParser';
import { SHA256Generator } from '../utils/sha256Generator';
import { changedSince, getFileStatSnapshot } from '../watchers/directorySnapshot';
import { resolveTrackedSystemPath } from '../watchers/directoryReanalysisData';
import { getLogger } from '../../../platform/logging/sink';
import type { CoreContext } from '../../host/hostPaths';

const logger = getLogger('ANALYSIS_BOOTSTRAP');

/** The page of an analysis: file name (or path in its folder) -> text. */
export interface ProcessedRequirements {
    loadedFiles: Map<string, string>;
}

interface VisualizeDOMAnalysisResult {
    htmlContent?: string;
    originalFile?: string;
    preparedForVisualization?: boolean;
    error?: string;
}

export class AnalysisBootstrap {
    private executePython: ExecutePython;
    private livePanelParser: LivePanelParser;
    private visualizeDOMParser: VisualizeDOMParser;

    constructor(private readonly context: CoreContext) {
        this.executePython = new ExecutePython(context);
        this.livePanelParser = new LivePanelParser(context);
        this.visualizeDOMParser = new VisualizeDOMParser(context);
    }

    public async bootstrap(session: UnifiedAnalysisSession, theme?: string): Promise<ProcessedRequirements> {
        switch (session.analysisMode) {
            case 'LivePanel':
                return this.bootstrapLivePanel(session, theme);
            case 'XR':
                return this.bootstrapXR(session);
            case 'VisualizeDOM':
                return this.bootstrapVisualizeDOM(session, theme);
            default:
                throw new Error(`Unknown analysis mode: ${session.analysisMode}`);
        }
    }

    private async bootstrapLivePanel(session: UnifiedAnalysisSession, theme?: string): Promise<ProcessedRequirements> {
        const payload = await this.runAnalysis(session);
        const loadedFiles = await this.livePanelParser.loadTemplateFiles(session.targetType, session.analysisMode, theme);
        loadedFiles.set('data.json', JSON.stringify(payload, null, 2));
        const fileSummary = await buildFileSummary(session, payload, this.executePython);
        if (fileSummary) {
            loadedFiles.set(FILE_SUMMARY_FILE, fileSummary);
        }
        this.assignMainHtmlFileName(session, loadedFiles);
        return { loadedFiles };
    }

    private async bootstrapXR(session: UnifiedAnalysisSession): Promise<ProcessedRequirements> {
        const loadedFiles = await buildXRSceneFiles(session, this.context, await this.runAnalysis(session));
        this.assignMainHtmlFileName(session, loadedFiles, 'index.html');
        return { loadedFiles };
    }

    private async bootstrapVisualizeDOM(
        session: UnifiedAnalysisSession,
        theme?: string,
    ): Promise<ProcessedRequirements> {
        if (session.targetType !== 'file') {
            throw new Error(`VisualizeDOM analysis only supports files, not ${session.targetType}`);
        }

        const analysisResult = await this.executePython.executeAnalysis(session) as VisualizeDOMAnalysisResult;
        if (analysisResult?.error) {
            throw new Error(analysisResult.error);
        }

        const htmlContent = typeof analysisResult?.htmlContent === 'string'
            ? analysisResult.htmlContent.trim()
            : '';

        if (!htmlContent) {
            throw new Error(`No HTML content found in file: ${session.targetName}`);
        }

        session.metadata.domHtmlContent = htmlContent;
        session.metadata.domOriginalFile = analysisResult?.originalFile;
        session.metadata.preparedForVisualization = analysisResult?.preparedForVisualization === true;

        const loadedFiles = await this.visualizeDOMParser.processHTMLTemplates({
            htmlContent,
            fileName: session.targetName,
            filePath: session.targetPath,
            title: `DOM Visualization - ${session.targetName}`,
        }, theme, session.id);

        this.ensureBootstrapFiles(session, loadedFiles, ['index.html', 'main.js', 'virtualScreenRuntime.js']);
        this.assignMainHtmlFileName(session, loadedFiles, 'index.html');
        return { loadedFiles };
    }

    /** Runs the backend, and gives the session what its watcher compares with later. */
    private async runAnalysis(session: UnifiedAnalysisSession): Promise<any[]> {
        // What is on disk before the backend reads it: a save during the run is then a change, not the starting point.
        session.readingStartedAt = Date.now();
        if (session.targetType === 'file') {
            session.hash256 = await SHA256Generator.generateFileHash(session.targetPath);
        }
        const analysisResult = await this.executePython.executeAnalysis(session);
        const payload = Array.isArray(analysisResult) ? analysisResult : [];
        if (session.targetType === 'directory') {
            session.filesToHash = await this.buildTrackedFiles(session, payload);
        }
        return payload;
    }

    private async buildTrackedFiles(
        session: UnifiedAnalysisSession,
        payload: any[],
    ): Promise<{ filePath: string; hash: string; size?: number; mtimeMs?: number }[]> {
        const trackedFiles: { filePath: string; hash: string; size?: number; mtimeMs?: number }[] = [];

        for (const entry of payload) {
            const trackedPath = resolveTrackedSystemPath(session.targetPath, entry);
            if (!trackedPath) {
                logger.warn(`Could not resolve tracked path for ${entry?.fileName || entry?.relativePath || 'unknown entry'}`);
                continue;
            }

            try {
                const stat = await getFileStatSnapshot(trackedPath);
                if (!stat || changedSince(stat, session.readingStartedAt)) {
                    // Without a hash the watcher analyses it again.
                    trackedFiles.push({ filePath: trackedPath, hash: '' });
                    continue;
                }
                const hash = await SHA256Generator.generateFileHash(trackedPath);
                trackedFiles.push({ filePath: trackedPath, hash, size: stat.size, mtimeMs: stat.mtimeMs });
            } catch (error) {
                logger.error(`Error generating hash for ${trackedPath}:`, error);
                trackedFiles.push({ filePath: trackedPath, hash: '' });
            }
        }

        return trackedFiles;
    }

    private assignMainHtmlFileName(
        session: UnifiedAnalysisSession,
        loadedFiles: Map<string, string>,
        preferredFileName?: string,
    ): void {
        const htmlFileName = preferredFileName && loadedFiles.has(preferredFileName)
            ? preferredFileName
            : this.resolveMainHtmlFileName(loadedFiles);

        if (htmlFileName) {
            session.metadata.mainHtmlFileName = htmlFileName;
        }
    }

    private resolveMainHtmlFileName(loadedFiles: Map<string, string>): string | undefined {
        const preferredNames = ['fileAnalysis.html', 'directoryAnalysis.html', 'main.html', 'index.html'];

        for (const preferredName of preferredNames) {
            if (loadedFiles.has(preferredName)) {
                return preferredName;
            }
        }

        for (const fileName of loadedFiles.keys()) {
            if (fileName.toLowerCase().endsWith('.html')) {
                return path.basename(fileName);
            }
        }

        return undefined;
    }

    private ensureBootstrapFiles(
        session: UnifiedAnalysisSession,
        loadedFiles: Map<string, string>,
        requiredFiles: string[],
    ): void {
        const missingFiles = requiredFiles.filter((fileName) => {
            const content = loadedFiles.get(fileName);
            return !content?.trim();
        });

        if (missingFiles.length > 0) {
            throw new Error(
                `${session.analysisMode} bootstrap failed: missing generated files (${missingFiles.join(', ')})`,
            );
        }
    }
}
