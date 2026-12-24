/**
 * Active Analyses Commands
 * Handles command registration metadata and execution for active analysis operations.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { AnalysisOrchestrator } from '../../../../core/analysis/analysisOrchestrator';
import { UnifiedAnalysisSession } from '../../../../core/analysis/session/analysisSession';
import { isFailedSession, UnifiedSessionRegistry } from '../../../../core/analysis/session/sessionRegistry';
import { ServerWatcherIntegration } from '../../services/serverWatcherIntegration';
import { ActiveAnalysesDataService } from './activeAnalysesDataService';
import type { ExtensionCommandRegistration } from '../../../../platform/commands/commandRegistry';
import { askExportPlan } from './exportAnalysisPlan';
import { writeExportPackage } from './exportAnalysisWriter';
import { getLogger } from '../../../../platform/logging/sink';

const logger = getLogger('ACTIVE_ANALYSES_COMMANDS');

/** The id-bearing fields extractSessionId looks for on a command argument. */
interface SessionIdCarrier {
    session?: { id?: string };
    sessionId?: string;
    id?: string;
}

/**
 * What an Active Analyses command receives: a session id, the data item
 * (an ActiveAnalysisItem fits SessionIdCarrier), the TreeItem tagged with the
 * session fields, or a wrapper holding the data item as originalAnalysisItem.
 */
type ActiveAnalysisCommandArg =
    | string
    | (SessionIdCarrier & { originalAnalysisItem?: SessionIdCarrier });

export class ActiveAnalysesCommands {
    private static instance: ActiveAnalysesCommands;
    private commands: ExtensionCommandRegistration[];

    private constructor(
        private sessionRegistry: UnifiedSessionRegistry,
        private serverWatcher: ServerWatcherIntegration,
        private readonly extensionContext: vscode.ExtensionContext,
    ) {
        this.commands = [
            {
                id: 'codeXR.analysis.activeAnalyses.showActions',
                description: 'Show active analysis actions',
                module: 'ANALYSIS',
                errorMessage: 'Failed to show active analysis actions',
                handler: this.showActions.bind(this),
            },
            {
                id: 'codeXR.analysis.activeAnalyses.showDetails',
                description: 'Show analysis details',
                module: 'ANALYSIS',
                errorMessage: 'Failed to show analysis details',
                handler: this.showDetails.bind(this),
            },
            {
                id: 'codeXR.analysis.activeAnalyses.retry',
                description: 'Try a failed analysis again',
                module: 'ANALYSIS',
                errorMessage: 'Failed to try the analysis again',
                handler: this.retryAnalysis.bind(this),
            },
            {
                id: 'codeXR.analysis.activeAnalyses.close',
                description: 'Close analysis',
                module: 'ANALYSIS',
                errorMessage: 'Failed to close analysis',
                handler: this.closeAnalysis.bind(this),
            },
            {
                id: 'codeXR.analysis.activeAnalyses.viewInBrowser',
                description: 'Open analysis in browser',
                module: 'ANALYSIS',
                errorMessage: 'Failed to open analysis in browser',
                handler: this.viewInBrowser.bind(this),
            },
            {
                id: 'codeXR.analysis.activeAnalyses.exportFolder',
                description: 'Export analysis folder',
                module: 'ANALYSIS',
                errorMessage: 'Failed to export analysis folder',
                handler: this.exportFolder.bind(this),
            },
            {
                id: 'codeXR.analysis.activeAnalyses.refresh',
                description: 'Refresh active analyses',
                module: 'ANALYSIS',
                errorMessage: 'Failed to refresh active analyses',
                handler: this.refreshAnalyses.bind(this),
            },
        ];
    }

    public static getInstance(
        sessionRegistry?: UnifiedSessionRegistry,
        serverWatcher?: ServerWatcherIntegration,
        extensionContext?: vscode.ExtensionContext,
    ): ActiveAnalysesCommands {
        if (!ActiveAnalysesCommands.instance) {
            if (!sessionRegistry || !serverWatcher || !extensionContext) {
                throw new Error(
                    'SessionRegistry, ServerWatcher, and ExtensionContext are required for first initialization',
                );
            }
            ActiveAnalysesCommands.instance = new ActiveAnalysesCommands(
                sessionRegistry, serverWatcher, extensionContext,
            );
        }
        return ActiveAnalysesCommands.instance;
    }

    public getCommandRegistrations(): ExtensionCommandRegistration[] {
        return [...this.commands];
    }

    private async showActions(arg?: ActiveAnalysisCommandArg): Promise<void> {
        const selected = this.resolveSelectedSession(arg);
        if (!selected) {
            return;
        }
        const { sessionId, session } = selected;
        if (isFailedSession(session)) {
            return this.showFailedActions(session);
        }

        const exportSourcePath = this.resolveExportSourcePath(session);
        const quickPickItems: Array<vscode.QuickPickItem & {
            action: 'details' | 'browser' | 'export' | 'close';
        }> = [
            {
                label: 'View Details',
                description: 'Open the analysis session details in a markdown document',
                action: 'details',
            },
        ];

        if (session.serverUrl || session.assignedPort) {
            quickPickItems.push({
                label: 'Open in Browser',
                description: 'Open the active analysis in your default browser',
                action: 'browser',
            });
        }

        if (exportSourcePath) {
            quickPickItems.push({
                label: 'Export Analysis Folder',
                description: 'Copy the generated analysis files to a folder you choose',
                action: 'export',
            });
        }

        if (session.status !== 'closed') {
            quickPickItems.push({
                label: 'Close Analysis',
                description: 'Stop the analysis server and remove the session',
                action: 'close',
            });
        }

        const targetLabel = path.basename(session.targetPath || session.targetName || 'Unknown');
        const selectedAction = await vscode.window.showQuickPick(quickPickItems, {
            placeHolder: `Choose an action for ${targetLabel}`,
            title: `Active Analysis Actions - ${targetLabel}`,
        });

        if (!selectedAction) {
            return;
        }

        switch (selectedAction.action) {
            case 'details':
                await this.showDetails(sessionId);
                return;
            case 'browser':
                await this.viewInBrowser(sessionId);
                return;
            case 'export':
                await this.exportFolder(sessionId);
                return;
            case 'close':
                await this.closeAnalysis(sessionId);
                return;
        }
    }

    private async showDetails(arg?: ActiveAnalysisCommandArg): Promise<void> {
        const selected = this.resolveSelectedSession(arg);
        if (!selected) {
            return;
        }
        const { session } = selected;

        const detailsContent = this.generateDetailsContent(session);
        const doc = await vscode.workspace.openTextDocument({
            content: detailsContent,
            language: 'markdown',
        });
        await vscode.window.showTextDocument(doc);
    }

    /** #1231: an analysis that failed has a reason and can be tried again; it has no page and nothing to export. */
    private async showFailedActions(session: UnifiedAnalysisSession): Promise<void> {
        const choice = await vscode.window.showQuickPick([
            { label: 'View Details', description: session.error?.split('\n')[0] ?? 'Why it failed', run: () => this.showDetails(session.id) },
            { label: 'Try Again', description: 'Launch the same analysis again', run: () => this.retryAnalysis(session.id) },
            { label: 'Remove', description: 'Take it out of the list', run: () => this.removeFailed(session) },
        ], { title: `Failed Analysis - ${session.targetName}`, placeHolder: 'It did not open. Choose what to do' });
        await choice?.run();
    }

    private async removeFailed(session: UnifiedAnalysisSession): Promise<void> {
        await this.serverWatcher.triggerManualCleanup(session.id);
        this.sessionRegistry.removeSession(session.id);
        await vscode.commands.executeCommand('codeXR.analysis.activeAnalyses.refresh');
    }

    /** The same analysis again; its new session takes the failed one's place in the list. */
    private async retryAnalysis(arg?: ActiveAnalysisCommandArg): Promise<void> {
        const selected = this.resolveSelectedSession(arg);
        if (selected) {
            const { targetPath, analysisMode, targetType, isDeep } = selected.session;
            await AnalysisOrchestrator.orchestrateAnalysis(targetPath, analysisMode, targetType, this.extensionContext, isDeep);
        }
    }

    private async closeAnalysis(arg?: ActiveAnalysisCommandArg): Promise<void> {
        const selected = this.resolveSelectedSession(arg);
        if (!selected) {
            return;
        }
        const { sessionId, session } = selected;

        if (isFailedSession(session)) {
            return this.removeFailed(session);
        }

        const targetLabel = path.basename(session.targetPath || session.targetName || 'Unknown');
        const choice = await vscode.window.showWarningMessage(
            `Close analysis for "${targetLabel}"?`,
            {
                modal: true,
                detail: `This will stop the analysis server, stop any active watchers, and remove the session from Active Analyses.\n\nTarget: ${session.targetPath || session.targetName || 'Unknown'}\nType: ${session.targetType || 'Unknown'}\nMode: ${session.analysisMode || 'Unknown'}\nStatus: ${session.status || 'Unknown'}\nOutput: ${session.savedFilesPath || session.outputPath || 'Not available'}\n\nExport the analysis folder first if you want to keep the generated artifacts for debugging.`,
            },
            'Close Analysis',
            'Cancel',
        );

        if (choice !== 'Close Analysis') {
            return;
        }

        const cleanupSuccess = await this.serverWatcher.triggerManualCleanup(sessionId);
        const removed = this.sessionRegistry.removeSession(sessionId);
        await vscode.commands.executeCommand('codeXR.analysis.activeAnalyses.refresh');

        if (cleanupSuccess && removed) {
            void vscode.window.showInformationMessage('Analysis closed successfully');
            return;
        }

        if (!cleanupSuccess && removed) {
            void vscode.window.showWarningMessage(
                'Analysis was removed from Active Analyses, but server or watcher cleanup may not have completed fully.',
            );
            return;
        }

        if (cleanupSuccess && !removed) {
            void vscode.window.showWarningMessage(
                'Analysis resources were cleaned up, but the session entry could not be removed from Active Analyses.',
            );
            return;
        }

        void vscode.window.showErrorMessage('Failed to close the analysis session cleanly');
    }

    private async viewInBrowser(arg?: ActiveAnalysisCommandArg): Promise<void> {
        const selected = this.resolveSelectedSession(arg);
        if (!selected) {
            return;
        }
        if (isFailedSession(selected.session)) {
            return this.showFailedActions(selected.session);
        }
        const { session } = selected;

        if (!session.serverUrl && !session.assignedPort) {
            void vscode.window.showErrorMessage('No server URL available for this analysis');
            return;
        }

        const url = session.serverUrl || `http://localhost:${session.assignedPort}`;
        if (!url) {
            void vscode.window.showErrorMessage('Could not determine server URL for this analysis');
            return;
        }

        await vscode.env.openExternal(vscode.Uri.parse(url));
    }

    private async exportFolder(arg?: ActiveAnalysisCommandArg): Promise<void> {
        const selected = this.resolveSelectedSession(arg);
        if (!selected) {
            return;
        }
        if (isFailedSession(selected.session)) {
            return this.showFailedActions(selected.session);
        }
        const { session } = selected;

        const sourcePath = this.resolveExportSourcePath(session);
        if (!sourcePath) {
            void vscode.window.showErrorMessage('No analysis output folder is available to export');
            return;
        }
        const plan = await askExportPlan(this.extensionContext, session, sourcePath);
        if (plan) {
            await writeExportPackage(this.extensionContext, session, plan);
        }
    }

    private async refreshAnalyses(): Promise<void> {
        ActiveAnalysesDataService.getInstance().refresh();
        logger.debug('Refresh triggered via data service');
    }

    /**
     * The prelude every handler opens with: resolve the argument to a session
     * id, then to a live session, reporting the first step that fails.
     */
    private resolveSelectedSession(
        arg: ActiveAnalysisCommandArg | undefined,
    ): { sessionId: string; session: UnifiedAnalysisSession } | undefined {
        const sessionId = this.extractSessionId(arg);
        if (!sessionId) {
            void vscode.window.showErrorMessage('No analysis selected');
            return undefined;
        }

        const session = this.sessionRegistry.getSession(sessionId);
        if (!session) {
            void vscode.window.showErrorMessage('Analysis session not found');
            return undefined;
        }
        return { sessionId, session };
    }

    private extractSessionId(arg?: ActiveAnalysisCommandArg): string | undefined {
        if (typeof arg === 'string') {
            return arg;
        }
        if (arg?.session?.id) {
            return arg.session.id;
        }
        if (arg?.sessionId) {
            return arg.sessionId;
        }
        if (arg?.id) {
            return arg.id;
        }
        if (arg?.originalAnalysisItem?.sessionId) {
            return arg.originalAnalysisItem.sessionId;
        }
        if (arg?.originalAnalysisItem?.id) {
            return arg.originalAnalysisItem.id;
        }
        if (arg?.originalAnalysisItem?.session?.id) {
            return arg.originalAnalysisItem.session.id;
        }
        return undefined;
    }

    private resolveExportSourcePath(session: {
        savedFilesPath?: string;
        outputPath?: string;
    }): string | undefined {
        if (session.savedFilesPath && fs.existsSync(session.savedFilesPath)) {
            return session.savedFilesPath;
        }

        if (session.outputPath && fs.existsSync(session.outputPath)) {
            return session.outputPath;
        }

        return undefined;
    }

    private generateDetailsContent(session: UnifiedAnalysisSession): string {
        return `# Analysis Details

## Session Information
- **Session ID**: ${session.id}
- **Target Path**: ${session.targetPath}
- **Target Type**: ${session.targetType}
- **Analysis Mode**: ${session.analysisMode}
- **Start Time**: ${session.startTime || 'Unknown'}
- **Status**: ${session.status || 'Active'}

## Server Information
${session.assignedPort ? `- **Port**: ${session.assignedPort}` : ''}
${session.serverUrl ? `- **Server URL**: ${session.serverUrl}` : ''}
${session.serverId ? `- **Server ID**: ${session.serverId}` : ''}

## Configuration
- **Is Deep Analysis**: ${session.isDeep || false}
- **Output Directory**: ${session.outputDirectory || 'Not set'}

## Progress
${session.progress ? `- **Progress**: ${session.progress}%` : '- **Progress**: Not available'}
${session.error ? `- **Error**: ${session.error}` : ''}
`;
    }
}

