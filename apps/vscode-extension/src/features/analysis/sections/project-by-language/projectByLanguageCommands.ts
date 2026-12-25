/**
 * Project Structure Commands
 * Commands for analyzing files and directories from project structure
 */

import * as vscode from 'vscode';
import * as path from 'path';
import type { ExtensionCommandRegistration } from '../../../../platform/commands/commandRegistry';
import type { AnalysisFileMode } from '../../../../core/analysis/configuration/analysisConfiguration';
import { AnalysisConfigurationStorage } from '../../../../core/analysis/configuration/analysisConfigurationStorage';
import { AnalysisOrchestrator } from '../../../../core/analysis/analysisOrchestrator';
import { getLanguageByExtension } from '../../../../core/analysis/languages/supportedLanguages';
import { getLogger } from '../../../../platform/logging/sink';

const logger = getLogger('PROJECT_STRUCTURE_COMMANDS');

export class ProjectByLanguageCommands {
    
    constructor(private context: vscode.ExtensionContext) {}

    /**
     * Get project structure command registrations (nested dolls pattern)
     */
    static getCommandRegistrations(
        context: vscode.ExtensionContext, 
        refreshCallback: () => void
    ): ExtensionCommandRegistration[] {
        logger.debug('ANALYSIS: Collecting Project Structure command registrations');
        const commands = new ProjectByLanguageCommands(context);
        
        const commandRegistrations: ExtensionCommandRegistration[] = [
            {
                id: 'codeXR.analysis.projectStructure.analyzeFile',
                module: 'ANALYSIS',
                handler: async (filePath: string) => {
                    logger.debug(() => `Analyze file command TRIGGERED for: ${filePath}`);
                    logger.debug(() => `Callback argument type: ${typeof filePath}`);
                    logger.debug(() => `Callback argument value: "${filePath}"`);
                    await commands.analyzeFile(filePath);
                    refreshCallback();
                },
                description: 'Analyze a file using the configured analysis mode from Project Structure'
            },
            {
                id: 'codeXR.analysis.projectStructure.analyzeDirectory',
                module: 'ANALYSIS',
                handler: async (directoryPath: string) => {
                    logger.debug(() => `Analyze directory command TRIGGERED for: ${directoryPath}`);
                    logger.debug(() => `Callback argument type: ${typeof directoryPath}`);
                    logger.debug(() => `Callback argument value: "${directoryPath}"`);
                    await commands.analyzeDirectory(directoryPath);
                    refreshCallback();
                },
                description: 'Analyze a directory using the configured analysis mode from Project Structure'
            }
        ];

        logger.debug(() => `ANALYSIS: Collected ${commandRegistrations.length} Project Structure command registrations`);
        return commandRegistrations;
    }

    /** HTML files always use the DOM visualization; the rest, the configured mode. */
    private async modeForFile(filePath: string): Promise<'VisualizeDOM' | AnalysisFileMode> {
        if (getLanguageByExtension(path.extname(filePath).toLowerCase())?.name === 'HTML') {
            return 'VisualizeDOM';
        }
        const mode = await AnalysisConfigurationStorage.getInstance(this.context).getAnalysisFileMode();
        if (mode !== 'XR' && mode !== 'LivePanel') {
            throw new Error(`Unknown analysis mode: ${String(mode)}`);
        }
        return mode;
    }

    /**
     * Analyze a file using the configured file analysis mode
     */
    private async analyzeFile(filePath: string): Promise<void> {
        logger.debug(() => `Analyzing file: ${filePath}`);
        logger.debug(() => `FilePath type: ${typeof filePath}`);
        logger.debug(() => `FilePath value: "${filePath}"`);
        
        try {
            // Validate input
            if (!filePath || typeof filePath !== 'string') {
                logger.error('Invalid filePath received:', filePath);
                void vscode.window.showErrorMessage('Invalid file path received');
                return;
            }

            const analysisMode = await this.modeForFile(filePath);
            const started = await AnalysisOrchestrator.orchestrateAnalysis(
                filePath,
                analysisMode,
                'file',
                this.context,
                false
            );
            if (started) {
                const what = analysisMode === 'VisualizeDOM' ? 'DOM visualization' : `${analysisMode} analysis`;
                void vscode.window.showInformationMessage(`Started ${what} for file: ${path.basename(filePath)}`);
            }

        } catch (error) {
            logger.error('Error analyzing file:', error);
            void vscode.window.showErrorMessage(`Failed to analyze file: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Analyze a directory using the configured directory analysis mode
     */
    private async analyzeDirectory(directoryPath: string): Promise<void> {
        logger.debug(() => `Analyzing directory: ${directoryPath}`);
        logger.debug(() => `DirectoryPath type: ${typeof directoryPath}`);
        logger.debug(() => `DirectoryPath value: "${directoryPath}"`);
        
        try {
            // Validate input
            if (!directoryPath || typeof directoryPath !== 'string') {
                logger.error('Invalid directoryPath received:', directoryPath);
                void vscode.window.showErrorMessage('Invalid directory path received');
                return;
            }

            const storage = AnalysisConfigurationStorage.getInstance(this.context);
            const directoryAnalysisMode = await storage.getAnalysisDirectoryMode();
            
            logger.debug(() => `Using directory analysis mode: ${directoryAnalysisMode}`);
            
            // Map directory analysis mode to AnalysisOrchestrator parameters
            let analysisMode: 'XR' | 'LivePanel';
            let isDeep: boolean;
            
            switch (directoryAnalysisMode) {
                case 'XR':
                    analysisMode = 'XR';
                    isDeep = false;
                    break;
                case 'XRDeep':
                    analysisMode = 'XR';
                    isDeep = true;
                    break;
                case 'LivePanel':
                    analysisMode = 'LivePanel';
                    isDeep = false;
                    break;
                case 'LivePanelDeep':
                    analysisMode = 'LivePanel';
                    isDeep = true;
                    break;
                default:
                    void vscode.window.showWarningMessage(`Unknown directory analysis mode: ${directoryAnalysisMode}`);
                    return;
            }
            
            logger.debug(() => `Running ${analysisMode} Directory Analysis (Deep: ${isDeep}) using NEW ENGINE`);
            const started = await AnalysisOrchestrator.orchestrateAnalysis(
                directoryPath,
                analysisMode,
                'directory',
                this.context,
                isDeep
            );
            
            if (started) {
                void vscode.window.showInformationMessage(`Started ${directoryAnalysisMode} analysis for directory: ${path.basename(directoryPath)}`);
            }
            
        } catch (error) {
            logger.error('Error analyzing directory:', error);
            void vscode.window.showErrorMessage(`Failed to analyze directory: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}

