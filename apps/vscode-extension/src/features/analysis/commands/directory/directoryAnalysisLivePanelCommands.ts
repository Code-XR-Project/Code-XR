/**
 * Directory Analysis LivePanel Commands
 * Commands for analyzing directories in LivePanel mode.
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { AnalysisOrchestrator } from '../../../../core/analysis/analysisOrchestrator';
import type { ExtensionCommandRegistration } from '../../../../platform/commands/commandRegistry';
import { getLogger } from '../../../../platform/logging/sink';

const logger = getLogger('DIRECTORY_ANALYSIS_LIVEPANEL_COMMANDS');

export class DirectoryAnalysisLivePanelCommands {
    constructor(private context: vscode.ExtensionContext) {}

    static getCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
        const commands = new DirectoryAnalysisLivePanelCommands(context);
        return [
            {
                id: 'codeXR.analysis.analyzeDirectory',
                handler: (uri?: vscode.Uri) => commands.analyzeDirectoryLivePanel(uri),
                description: 'Analyze directory in LivePanel mode',
                module: 'ANALYSIS',
                errorMessage: 'Failed to analyze directory in LivePanel mode'
            },
            {
                id: 'codeXR.analysis.analyzeDirectoryDeep',
                handler: (uri?: vscode.Uri) => commands.analyzeDirectoryLivePanelDeep(uri),
                description: 'Analyze directory in LivePanel deep mode',
                module: 'ANALYSIS',
                errorMessage: 'Failed to analyze directory in LivePanel deep mode'
            }
        ];
    }

    private async analyzeDirectoryLivePanel(uri?: vscode.Uri): Promise<void> {
        try {
            let directoryPath: string;

            if (uri) {
                if (uri.scheme !== 'file') {
                    void vscode.window.showWarningMessage('Code-XR: Invalid URI for directory analysis');
                    return;
                }

                const stat = await vscode.workspace.fs.stat(uri);
                if (stat.type === vscode.FileType.Directory) {
                    directoryPath = uri.fsPath;
                } else {
                    directoryPath = path.dirname(uri.fsPath);
                }
            } else if (vscode.workspace.workspaceFolders?.length) {
                const picked = await this.pickWorkspaceFolder();
                if (!picked) {
                    return;
                }
                directoryPath = picked;
            } else {
                const activeEditor = vscode.window.activeTextEditor;
                if (!activeEditor) {
                    void vscode.window.showWarningMessage('Code-XR: No directory selected for LivePanel analysis');
                    return;
                }
                directoryPath = path.dirname(activeEditor.document.fileName);
            }

            await AnalysisOrchestrator.orchestrateAnalysis(directoryPath, 'LivePanel', 'directory', this.context, false);
        } catch (error) {
            logger.error('Error in LivePanel analyze directory command:', error);
            void vscode.window.showErrorMessage(`Code-XR: Directory LivePanel analysis failed - ${error}`);
        }
    }

    private async analyzeDirectoryLivePanelDeep(uri?: vscode.Uri): Promise<void> {
        try {
            let directoryPath: string;

            if (uri) {
                if (uri.scheme !== 'file') {
                    void vscode.window.showErrorMessage('Code-XR: Invalid directory URI for LivePanel Deep analysis');
                    return;
                }

                const stat = await vscode.workspace.fs.stat(uri);
                directoryPath = stat.type === vscode.FileType.Directory
                    ? uri.fsPath
                    : path.dirname(uri.fsPath);
            } else if (vscode.workspace.workspaceFolders?.length) {
                const picked = await this.pickWorkspaceFolder();
                if (!picked) {
                    return;
                }
                directoryPath = picked;
            } else {
                const activeEditor = vscode.window.activeTextEditor;
                if (!activeEditor) {
                    void vscode.window.showWarningMessage('Code-XR: No directory selected for LivePanel Deep analysis');
                    return;
                }
                directoryPath = path.dirname(activeEditor.document.fileName);
            }

            await AnalysisOrchestrator.orchestrateAnalysis(directoryPath, 'LivePanel', 'directory', this.context, true);
        } catch (error) {
            logger.error('Error in LivePanel Deep analyze directory command:', error);
            void vscode.window.showErrorMessage(`Code-XR: Directory LivePanel Deep analysis failed - ${error}`);
        }
    }

    /** The open folder, or the one the person chooses among several. */
    private async pickWorkspaceFolder(): Promise<string | undefined> {
        const folders = vscode.workspace.workspaceFolders ?? [];
        const folder = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick();
        return folder?.uri.fsPath;
    }
}
