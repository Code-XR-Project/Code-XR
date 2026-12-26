import * as vscode from 'vscode';
import { getServerCommandRegistrations } from '../../features/servers/commands/serverCommandRegistrations';
import { getActiveServersCommandRegistrations } from '../../features/active-servers/commands/activeServersCommandRegistrations';
import { getBabiaExamplesCommandRegistrations } from '../../features/examples/commands/babiaExamplesCommandRegistrations';
import { getVisualizeDataCommandRegistrations } from '../../features/visualize-data/commands/visualizeDataCommandRegistrations';
import { getAnalysisCommandRegistrations } from '../../features/analysis/commands/analysisCommandRegistrations';
import { getPythonEnvCommandRegistrations } from '../../features/python-env/commands/pythonEnvCommandRegistrations';
import { getVisualizationSettingsCommandRegistrations } from '../../features/visualization-settings/commands/visualizationSettingsCommandRegistrations';
import { getLearnMoreCommandRegistrations } from '../../features/learn-more/commands/learnMoreCommandRegistrations';
import { getAgentFlowCommandRegistrations } from '../../features/ai-agents/commands/agentFlowCommands';
import { getClaudeSessionCommandRegistrations } from '../../features/ai-agents/commands/claudeSessionCommands';
import { getAgentChatsCommandRegistrations } from '../../features/ai-agents/commands/agentChatsCommands';
import { getAskAgentCommandRegistrations } from '../../features/ai-agents/commands/askAgentCommands';
import { getReviewGuidelinesCommandRegistrations } from '../../features/ai-agents/commands/reviewGuidelinesCommand';
import { getAgentInstructionsCommandRegistrations } from '../../features/ai-agents/commands/agentInstructionsCommands';
import { getUnsavedImpactCommandRegistrations } from '../../features/metrics-in-editor/unsavedImpactCommand';
import { getRiskLensCommandRegistrations } from '../../features/ai-agents/commands/riskLensCommands';
import { getAskFileCommandRegistrations } from '../../features/ai-agents/commands/askFileCommands';
import { getCleanChatsCommandRegistrations } from '../../features/ai-agents/commands/cleanChatsCommand';
import { getSceneCommandRegistrations } from '../../features/ai-agents/commands/sceneCommands';
import { getBriefingCommandRegistrations } from '../../features/ai-agents/commands/briefingCommands';
import { getConnectorsCommandRegistrations } from '../../features/ai-agents/commands/connectorsCommands';
import { getDictatePromptCommandRegistrations } from '../../features/ai-agents/commands/dictatePromptCommand';
import { getSceneNotesCommandRegistrations } from '../../features/ai-agents/commands/sceneNotesCommands';
import { getSceneRefactorCommandRegistrations } from '../../features/ai-agents/commands/sceneRefactorCommands';
import { getLocalPreviewCommandRegistrations } from '../../features/ai-agents/commands/localPreviewCommands';
import { currentFunctionMetrics } from '../../features/metrics-in-editor/metricsInEditor';
import { getMcpCatalogCommandRegistrations } from '../../features/mcp-catalog/commands/mcpCatalogCommands';
import { getCompareBranchCommandRegistrations } from '../../features/metrics-in-editor/compareBranchMetricsCommand';
import { getFuturesCommandRegistrations } from '../../features/futures/futuresCommands';
import { getGeneralCommandRegistrations } from './generalCommands';
import { getExperimentCommandRegistrations } from '../../features/experiment/experimentMode';
import { getCollaborationCommandRegistrations } from '../../features/collaboration/commands/collaborationCommands';
import { ExtensionCommandRegistration, assertUniqueCommandIds } from '../../platform/commands/commandRegistry';
import { CommandBuilder } from '../../platform/commands/commandBuilder';
import { BabiaExamplesSectionProvider } from '../../features/examples/views/BabiaExamplesSectionProvider';
import { CodeXRLogger } from '../../platform/logging/logger';
interface RefreshableTreeProvider {
    refresh(): void;
    refreshSection?(sectionName: string): void;
    getSectionProvider?(sectionName: string): unknown;
}
const logger = CodeXRLogger.getLogger('COMMAND_REGISTRATION');
export function registerAllCommands(
    context: vscode.ExtensionContext,
    treeDataProvider?: RefreshableTreeProvider,
): void {
    const analysisRefreshCallback = () => {
        if (!treeDataProvider) {
            return;
        }
        if ('getSectionProvider' in treeDataProvider) {
            const sectionProvider = (treeDataProvider as any).getSectionProvider('analysis');
            if (sectionProvider && typeof sectionProvider.refresh === 'function') {
                logger.debug('Refreshing ANALYSIS through its section provider.');
                sectionProvider.refresh();
                return;
            }
        }
        logger.debug('Refreshing the modular tree through the shared tree provider.');
        treeDataProvider.refresh();
    };
    const rescanBabiaExamples = async () => {
        const section = treeDataProvider?.getSectionProvider?.('babiaExamples');
        if (!(section instanceof BabiaExamplesSectionProvider)) {
            return false;
        }
        await section.rescan();
        return true;
    };

    const registrations: ExtensionCommandRegistration[] = [
        ...getGeneralCommandRegistrations(),
        ...getServerCommandRegistrations(context),
        ...getActiveServersCommandRegistrations(treeDataProvider),
        ...getBabiaExamplesCommandRegistrations(context, rescanBabiaExamples),
        ...getVisualizeDataCommandRegistrations(context),
        ...getAnalysisCommandRegistrations(context, analysisRefreshCallback),
        ...getPythonEnvCommandRegistrations(context),
        ...getVisualizationSettingsCommandRegistrations(context),
        ...getCollaborationCommandRegistrations(context, treeDataProvider),
        ...getLearnMoreCommandRegistrations(context),
        ...getAgentFlowCommandRegistrations(context),
        ...getSceneCommandRegistrations(context),
        ...getCleanChatsCommandRegistrations(() => treeDataProvider?.refresh()),
        ...getClaudeSessionCommandRegistrations(),
        ...getAgentChatsCommandRegistrations(),
        // #536: "Ask agent" and the prompt library read the metric checks' measured functions.
        ...getAskAgentCommandRegistrations(currentFunctionMetrics),
        // #590: the REVIEW.md files that apply to the Git working tree changes.
        ...getReviewGuidelinesCommandRegistrations(),
        ...getAgentInstructionsCommandRegistrations(context),
        // #637: the risk lens on line 1 of an analysed file, and its actions.
        ...getRiskLensCommandRegistrations(),
        // #1005: ask a file about itself (talk to the buildings), answered from its metrics and Git history.
        ...getAskFileCommandRegistrations(context),
        // #948: the metric impact of the active editor's unsaved changes (shared with the IDE's permission card).
        ...getUnsavedImpactCommandRegistrations(context),
        // #646: the project briefing panel.
        ...getBriefingCommandRegistrations(context),
        // #782: the Connectors group of the AI AGENTS view.
        ...getConnectorsCommandRegistrations(),
        // #709: well-known MCP servers into the user's mcp.json, for review before saving.
        ...getMcpCatalogCommandRegistrations(),
        // #951: dictate a prompt with the local speech model.
        ...getDictatePromptCommandRegistrations(context),
        // #591: notes on scene nodes, copied as a prompt (no agent chat in the extension yet, #216).
        ...getSceneNotesCommandRegistrations(context),
        ...getSceneRefactorCommandRegistrations(context),
        // #946: the per-file metric delta of the branch against a base.
        ...getCompareBranchCommandRegistrations(context),
        ...getFuturesCommandRegistrations(context),
        ...getLocalPreviewCommandRegistrations(context),
        ...getExperimentCommandRegistrations(context),
    ];
    assertUniqueCommandIds(registrations);
    CommandBuilder.registerAll(context, registrations);
}

