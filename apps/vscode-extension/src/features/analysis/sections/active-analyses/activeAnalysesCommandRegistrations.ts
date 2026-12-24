/**
 * Active Analyses Commands
 * Commands specific to the Active Analyses subsection.
 */

import * as vscode from 'vscode';
import type { ExtensionCommandRegistration } from '../../../../platform/commands/commandRegistry';
import { UnifiedSessionRegistry } from '../../../../core/analysis/session/sessionRegistry';
import { ServerWatcherIntegration } from '../../services/serverWatcherIntegration';
import { ActiveAnalysesCommands as ActiveAnalysesViewCommands } from './activeAnalysesCommands';

export class ActiveAnalysesCommandRegistrations {
    constructor(_context: vscode.ExtensionContext) {}

    static getCommandRegistrations(
        context: vscode.ExtensionContext,
        _refreshCallback: () => void,
    ): ExtensionCommandRegistration[] {
        const sessionRegistry = UnifiedSessionRegistry.getInstance(context);
        const serverWatcher = ServerWatcherIntegration.getInstance(context);
        // This is the canonical command-registration path and therefore the
        // first caller in normal extension activation. Pass the context here,
        // rather than hoping the tree provider initializes the singleton
        // later: the current AnalysisSectionProvider reads Active Analyses
        // directly and does not construct that legacy subsection provider.
        const viewCommands = ActiveAnalysesViewCommands.getInstance(
            sessionRegistry,
            serverWatcher,
            context,
        );
        return viewCommands.getCommandRegistrations();
    }
}
