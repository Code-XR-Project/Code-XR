import type * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { briefingPanelHost, showProjectBriefing } from '../services/briefingPanel';
import { deliverDraft } from './askAgentCommands';

/**
 * #646: "Code-XR: Project Briefing": the morning list that merges the Code
 * Forecast, its Knowledge layer, the architecture smells and the evolution
 * anomalies (core/briefing), in a panel (services/briefingPanel.ts).
 */

export const SHOW_PROJECT_BRIEFING_COMMAND = 'codeXR.agents.showProjectBriefing';

export function getBriefingCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    return [{
        id: SHOW_PROJECT_BRIEFING_COMMAND,
        module: 'AI_AGENTS',
        description: 'Show the Code-XR project briefing: what to look at today, merged from every analysis',
        handler: () => showProjectBriefing(briefingPanelHost(context, deliverDraft)),
        errorMessage: 'The project briefing could not be shown',
    }];
}
