/**
 * Directory Analysis Commands
 * Commands for analyzing directories.
 */

import * as vscode from 'vscode';
import { DirectoryAnalysisLivePanelCommands } from './directoryAnalysisLivePanelCommands';
import { DirectoryAnalysisXRCommands } from './directoryAnalysisXRCommands';
import type { ExtensionCommandRegistration } from '../../../../platform/commands/commandRegistry';

export class DirectoryAnalysisCommands {
    static getCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
        return [
            ...DirectoryAnalysisLivePanelCommands.getCommandRegistrations(context),
            ...DirectoryAnalysisXRCommands.getCommandRegistrations(context),
        ];
    }
}
