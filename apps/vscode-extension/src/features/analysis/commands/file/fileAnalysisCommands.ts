/**
 * File Analysis Commands
 * Main coordinator for all file analysis commands.
 */

import * as vscode from 'vscode';
import { FileAnalysisLivePanelCommands } from './fileAnalysisLivePanelCommands';
import { FileAnalysisXRCommands } from './fileAnalysisXRCommands';
import type { ExtensionCommandRegistration } from '../../../../platform/commands/commandRegistry';

export class FileAnalysisCommands {
    static getCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
        return [
            ...FileAnalysisLivePanelCommands.getCommandRegistrations(context),
            ...FileAnalysisXRCommands.getCommandRegistrations(context),
        ];
    }
}
