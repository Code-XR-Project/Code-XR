import * as vscode from 'vscode';
import { registerAllCommands } from './app/commands/registerAllCommands';
import { registerMetricsInEditor } from './features/metrics-in-editor/metricsInEditor';
import { registerCommitAutomations } from './features/automations/commitAutomations';
import { registerCodexrMcpProvider } from './features/ai-agents/services/codexrMcpProvider';
import { registerTerminalChats } from './features/ai-agents/services/terminalChatsService';
import { registerPointingTool } from './features/ai-agents/services/pointingTool';
import { registerRiskLens } from './features/ai-agents/services/riskLens';
import { isFeaturePaused, PAUSABLE_FEATURES } from './core/analysis/launch/pausedFeatures';
import { registerFirstView } from './features/analysis/services/firstViewSync';
import { registerExcludedFolders } from './features/analysis/services/excludedFoldersSync';
import { registerScenePreferences } from './features/visualization-settings/scenePreferencesSync';
import { initializePythonEnvOnStartup } from './features/python-env/commands/pythonEnvCommandRegistrations';
import { XRFieldSchemaService } from './core/analysis/python/xrFieldSchemaService';
import { ModularTreeDataProvider } from './app/sidebar/ModularTreeDataProvider';
import { CommonCommands } from './app/sidebar/commonCommands';
import { serveNetworkByLink } from './core/server/lanLinks';
import { ServerSettingsManager } from './core/server/serverSettingsManager';
import { GeneratedHttpsCertificateManager } from './core/server/generatedHttpsCertificateManager';
import { getActiveServerRegistry } from './core/server/registry/activeServerRegistry';
import { ServerControl } from './core/server/serverControl';
import { liveChannelHub } from './core/server/live/liveChannelHub';
import { fileToServerMap } from './core/server/fileToServerMap';
import { ServerWatcherIntegration } from './features/analysis/services/serverWatcherIntegration';
import { CleanAnalysisCommands } from './features/analysis/commands/cleanAnalysisCommands';
import { AnalysisConfigurationStorage } from './core/analysis/configuration/analysisConfigurationStorage';
import { handleError, ErrorDomain, ErrorSeverity } from './platform/ui/errorHandler';
import { initializeExtensionContext } from './platform/extensionContext';
import { initializeHost } from './core/host/hostRegistry';
import { createVSCodeHost } from './app/host/vscodeHost';
import { setLaunchNotifier } from './core/server/launchNotifier';
import { showFollowedChat } from './core/server/analysis/followedChat';
import * as launchNotifications from './features/active-servers/views/launchNotifications';
import { setServerPanelCloser } from './core/server/serverPanels';
import { getPanelManager } from './platform/webview/panelManager';
import { CodeXRLogger } from './platform/logging/logger';
import { StartupCoordinator } from './app/startup/startupCoordinator';
import { CollaborationProfileManager } from './core/collaboration/collaborationProfileManager';
import { RemoteAccessManager } from './core/remote-access/remoteAccessManager';

const startupLogger = CodeXRLogger.getLogger('STARTUP');

let globalModularTreeDataProvider: ModularTreeDataProvider | null = null;

/** What AI agents can call in this VS Code (feature-detected: an older one gets nothing). */
function registerAgentTools(context: vscode.ExtensionContext): void {
    // #1224: the scene's panel shows the conversation of the session Agent Flow follows.
    showFollowedChat(true);
    // And its microphone talks to the Claude Code of a terminal here.
    registerTerminalChats(context);
    // #632: the Code-XR MCP server.
    registerCodexrMcpProvider(context);
    // #1223: VS Code's own AI chat points at the building of the file it talks about.
    registerPointingTool(context);
}

/** #1220: a server answers on this computer, and on the network only to who has its link. */
function serveWithLinks(context: vscode.ExtensionContext): ServerSettingsManager {
    const settings = ServerSettingsManager.getInstance(context);
    serveNetworkByLink(() => settings.getServerSettings().localNetwork);
    return settings;
}

export async function activate(context: vscode.ExtensionContext) {
    const activationStartedAt = Date.now();

    initializeExtensionContext(context);
    initializeHost(createVSCodeHost(context));
    setLaunchNotifier(launchNotifications);
    setServerPanelCloser({ closeServerPanels: (serverIds) => getPanelManager().removePanelsForServers([...serverIds]) });
    CodeXRLogger.initialize(context);

    startupLogger.info('Activating CodeXR.');

    try {
        AnalysisConfigurationStorage.initialize(context);
        CollaborationProfileManager.initialize(context);
        RemoteAccessManager.initialize(context);

        const settingsManager = serveWithLinks(context);
        getActiveServerRegistry();
        ServerControl.initialize(context);

        const modularTreeDataProvider = new ModularTreeDataProvider(context);
        globalModularTreeDataProvider = modularTreeDataProvider;

        const modularTreeView = vscode.window.createTreeView('codexrTree', {
            treeDataProvider: modularTreeDataProvider,
            showCollapseAll: true,
            canSelectMany: false,
        });

        context.subscriptions.push(modularTreeView);
        CommonCommands.setModularTreeProvider(modularTreeDataProvider);
        registerAllCommands(context, modularTreeDataProvider, undefined);
        // #173/#178: the Code-XR IDE's metric checks and lenses, from the same core.
        registerMetricsInEditor(context);
        registerAgentTools(context);
        // #637: the same file-risk briefing as a CodeLens on line 1 of every analysed file (#1119: not while paused).
        if (!isFeaturePaused('fileRisk')) {
            registerRiskLens(context);
        }
        // #1119: the editor menus of a paused feature read `codeXR.paused.<id>`.
        for (const feature of PAUSABLE_FEATURES) {
            void vscode.commands.executeCommand('setContext', `codeXR.paused.${feature}`, isFeaturePaused(feature));
        }
        // #714, #1168: codeXR.voice.*, codeXR.agentFlow.* and codeXR.analysis.excludedFolders, handed to the core.
        registerScenePreferences(context);
        registerExcludedFolders(context);
        registerFirstView(context, () => modularTreeDataProvider.refreshSection('analysis'));
        // #950: metric-threshold automations after commits (a notification with the prompt; no agent chat here yet, #216).
        registerCommitAutomations(context);

        const startupCoordinator = new StartupCoordinator(
            CodeXRLogger.getLogger('STARTUP_DEFERRED'),
            undefined,
            { maxConcurrent: 3 },
        );
        
        context.subscriptions.push({ dispose: () => startupCoordinator.dispose() });
        const xrFieldSchemaService = XRFieldSchemaService.getInstance(context);

        startupCoordinator.schedule({
            id: 'restore-server-settings',
            run: async () => {
                await settingsManager.ensureInitialized();
                await new GeneratedHttpsCertificateManager(context).ensureDefaultCertificatePair();
                modularTreeDataProvider.refreshSection('SERVERS');
            },
        });

        startupCoordinator.schedule({
            id: 'initialize-server-watcher-integration',
            run: async () => {
                ServerWatcherIntegration.initialize(context);
            },
        });

        startupCoordinator.schedule({
            id: 'initialize-python-env',
            run: async () => {
                await initializePythonEnvOnStartup();
                await xrFieldSchemaService.prefetchAll();
                modularTreeDataProvider.refreshSection('pythonEnv');
                modularTreeDataProvider.refreshSection('analysis');
            },
        });

        startupCoordinator.schedule({
            id: 'cleanup-stale-analysis-artifacts',
            run: async () => {
                await CleanAnalysisCommands.executeStartupCleanup(context, activationStartedAt);
            },
        });

        startupCoordinator.start();
        startupLogger.info('Code-XR activation completed. Deferred startup tasks queued.');
    } catch (error) {
        startupLogger.error('Extension activation failed.', error);
        void vscode.window.showErrorMessage(`Code-XR activation failed: ${error}`);
    }
}

export async function deactivate() {
    startupLogger.info('Deactivating CodeXR.');

    try {
        await RemoteAccessManager.getInstance()?.stopAll();
    } catch (error) {
        handleError(ErrorDomain.ActiveServers, 'Remote access cleanup', error, ErrorSeverity.Warn);
    }

    try {
        const registry = getActiveServerRegistry();
        const cleanedCount = registry.cleanupInactiveServers();
        startupLogger.debug(() => `Active server registry cleanup removed ${cleanedCount} inactive servers.`);
    } catch (error) {
        handleError(ErrorDomain.ActiveServers, 'Registry cleanup', error, ErrorSeverity.Warn);
    }

    try {
        liveChannelHub.dispose();
        fileToServerMap.clearAll();
    } catch (error) {
        handleError(ErrorDomain.LiveChannel, 'Live channel and file mapping cleanup', error, ErrorSeverity.Warn);
    }

    try {
        if (globalModularTreeDataProvider) {
            globalModularTreeDataProvider.dispose();
            globalModularTreeDataProvider = null;
        }
    } catch (error) {
        handleError(ErrorDomain.UI, 'Modular tree cleanup', error, ErrorSeverity.Warn);
    }
}







