/**
 * New Code Analysis Commands
 * Command metadata collector for the new analysis module.
 */

import * as vscode from 'vscode';
import { getAnalysisSettingsCommandRegistrations } from '../sections/settings/analysisSettings';
import { ActiveAnalysesCommandRegistrations } from '../sections/active-analyses/activeAnalysesCommandRegistrations';
import { ProjectByLanguageCommands } from '../sections/project-by-language/projectByLanguageCommands';
import { FilesByLanguageCommands } from '../sections/files-by-language/filesByLanguageCommands';
import { FileAnalysisCommands } from './file/fileAnalysisCommands';
import { DirectoryAnalysisCommands } from './directory/directoryAnalysisCommands';
import { ProjectAnalysisCommands } from './directory/projectAnalysisCommands';
import { DOMVisualizationCommands } from './dom/domVisualizationCommands';
import type { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('ANALYSIS');

export class CodeAnalysisCommands {
    static getCommandRegistrations(
        context: vscode.ExtensionContext,
        refreshCallback?: () => void,
    ): ExtensionCommandRegistration[] {
        logger.debug('Collecting all command registrations');

        const defaultRefreshCallback = refreshCallback ?? (() => {
            logger.debug('Default refresh callback executed');
        });

        const registrations: ExtensionCommandRegistration[] = [];
        registrations.push(...getAnalysisSettingsCommandRegistrations(context, defaultRefreshCallback));
        registrations.push(...ActiveAnalysesCommandRegistrations.getCommandRegistrations(context, defaultRefreshCallback));
        registrations.push(...ProjectByLanguageCommands.getCommandRegistrations(context, defaultRefreshCallback));
        registrations.push(...FilesByLanguageCommands.getCommandRegistrations(context));
        registrations.push(...FileAnalysisCommands.getCommandRegistrations(context));
        registrations.push(...DirectoryAnalysisCommands.getCommandRegistrations(context));
        registrations.push(...ProjectAnalysisCommands.getCommandRegistrations(context));
        registrations.push(...DOMVisualizationCommands.getCommandRegistrations(context, defaultRefreshCallback));

        return registrations;
    }
}

