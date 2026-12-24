import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { UnifiedSessionRegistry } from '../../../core/analysis/session/sessionRegistry';
import { writeLiveState } from '../../../core/agent-context/analysisState';
import { CODEXR_MCP_VERSION } from '../../../core/agent-context/codexrMcpServer';
import { pickAnalysisState, type SessionSummary } from '../../../core/agent-context/sessionStatePicker';
import { getLogger } from '../../../platform/logging/sink';
import { AGENT_DATA_KINDS, AGENT_DATA_VARIABLE, agentDataToolsPaused, agentDataVariable, type AgentDataKind } from '../../../core/agent-context/agentDataTools';

/**
 * Code-XR context for AI agents in VS Code (#632): registers the Code-XR MCP
 * server (dist/codexr-mcp.js, core/agent-context/) with VS Code, so Copilot's
 * agent mode and any other MCP-aware chat in the window see the "Code-XR"
 * tools, and keeps one live state file per workspace folder current with
 * the folder's open analysis (the IDE's O22 design): the server reads it on
 * every call, so a chat started before the analysis sees it once it exists.
 *
 * Feature-detected: `vscode.lm.registerMcpServerDefinitionProvider` arrived
 * in VS Code 1.101, after this extension's `engines.vscode` floor (1.98) and
 * the @types/vscode it compiles against, so it is reached through a local
 * type and an older VS Code simply gets nothing.
 */

const logger = getLogger('AGENT_CONTEXT');

export const CODEXR_MCP_PROVIDER_ID = 'codeXR.mcpServers';
export const CODEXR_MCP_BUNDLE = path.join('dist', 'codexr-mcp.js');

interface StdioDefinitionConstructor {
    new (label: string, command: string, args?: string[], env?: Record<string, string | number | null>, version?: string): unknown;
}

interface McpProvider {
    readonly onDidChangeMcpServerDefinitions?: vscode.Event<void>;
    provideMcpServerDefinitions(token: vscode.CancellationToken): unknown[];
}

interface McpApi {
    readonly register: (id: string, provider: McpProvider) => vscode.Disposable;
    readonly StdioDefinition: StdioDefinitionConstructor;
}

/** The MCP API of this VS Code, or null when it predates it. */
export function mcpApiOf(api: unknown): McpApi | null {
    const root = api as { lm?: { registerMcpServerDefinitionProvider?: unknown }; McpStdioServerDefinition?: unknown } | undefined;
    const register = root?.lm?.registerMcpServerDefinitionProvider;
    const StdioDefinition = root?.McpStdioServerDefinition;
    if (typeof register !== 'function' || typeof StdioDefinition !== 'function') {
        return null;
    }
    return {
        register: (id, provider) => (register as (id: string, provider: McpProvider) => vscode.Disposable).call(root?.lm, id, provider),
        StdioDefinition: StdioDefinition as StdioDefinitionConstructor,
    };
}

function stateFileFor(storage: string, folder: vscode.WorkspaceFolder): string {
    return path.join(storage, 'agent-context', `folder-${folder.index}-${path.basename(folder.uri.fsPath).replace(/[^\w.-]/g, '_')}.json`);
}

export function sessionSummaries(registry: UnifiedSessionRegistry): SessionSummary[] {
    return registry.getAllSessions().map((session) => ({
        targetPath: session.targetPath,
        targetType: session.targetType,
        status: session.status,
        staticDir: session.savedFilesPath,
        startedAt: session.startTime instanceof Date ? session.startTime.getTime() : 0,
    }));
}

/** The command line VS Code runs for one folder's server. */
export function serverArguments(extensionPath: string, folder: string, stateFile: string): string[] {
    return [path.join(extensionPath, CODEXR_MCP_BUNDLE), '--root', folder, '--state', stateFile];
}

/** #1215: whether `codeXR.agentData.<kind>` lets the agents ask for that data (on by default). */
export function agentDataEnabled(kind: AgentDataKind, configuration: Pick<vscode.WorkspaceConfiguration, 'get'> = vscode.workspace.getConfiguration('codeXR')): boolean {
    return configuration.get<boolean>(`agentData.${kind}`, true) !== false;
}

/**
 * Whether the server is offered: always, unless the agents' data tools are paused (#1120) and the person turned
 * every kind of data #1215 lifts off. The launcher tools need an analysis of the extension's own, so in VS Code the
 * server is only worth offering for its data.
 */
export function codexrMcpOffered(enabled: (kind: AgentDataKind) => boolean = agentDataEnabled): boolean {
    return !agentDataToolsPaused() || AGENT_DATA_KINDS.some((kind) => enabled(kind));
}

export function registerCodexrMcpProvider(context: vscode.ExtensionContext, api: unknown = vscode): void {
    const mcp = mcpApiOf(api);
    if (!mcp) {
        logger.debug('This VS Code has no MCP server definition API; the Code-XR MCP server is not offered.');
        return;
    }
    const storage = (context.storageUri ?? context.globalStorageUri).fsPath;
    const registry = UnifiedSessionRegistry.getInstance(context);
    const changed = new vscode.EventEmitter<void>();
    let revision = 0;
    let writing: Promise<void> = Promise.resolve();

    const folders = (): readonly vscode.WorkspaceFolder[] => vscode.workspace.workspaceFolders ?? [];
    const syncStates = (): void => {
        revision += 1;
        const current = revision;
        const sessions = sessionSummaries(registry);
        writing = writing.then(async () => {
            for (const folder of folders()) {
                const state = pickAnalysisState(folder.uri.fsPath, sessions, (dir) => fs.existsSync(path.join(dir, 'data.json')), current);
                await writeLiveState(stateFileFor(storage, folder), state).catch((error: unknown) => {
                    logger.warn('Could not write the Code-XR MCP state file:', error);
                });
            }
        });
    };

    const provider: McpProvider = {
        onDidChangeMcpServerDefinitions: changed.event,
        provideMcpServerDefinitions: () => (codexrMcpOffered() ? folders() : []).map((folder) => new mcp.StdioDefinition(
            folders().length > 1 ? `Code-XR (${folder.name})` : 'Code-XR',
            process.execPath,
            serverArguments(context.extensionPath, folder.uri.fsPath, stateFileFor(storage, folder)),
            // VS Code's own runtime runs the server as plain Node: no system Node needed.
            // #1215: the kinds of data the person lets the agents ask for (codeXR.agentData.*).
            { ELECTRON_RUN_AS_NODE: '1', [AGENT_DATA_VARIABLE]: agentDataVariable((kind) => agentDataEnabled(kind)) },
            CODEXR_MCP_VERSION,
        )),
    };

    let registration: vscode.Disposable;
    try {
        registration = mcp.register(CODEXR_MCP_PROVIDER_ID, provider);
    } catch (error) {
        // An agent feature must never cost the extension its activation.
        logger.warn('VS Code refused the Code-XR MCP server definition provider:', error);
        changed.dispose();
        return;
    }
    syncStates();
    context.subscriptions.push(
        changed,
        registration,
        registry.onSessionChanged(() => syncStates()),
        vscode.workspace.onDidChangeWorkspaceFolders(() => {
            syncStates();
            changed.fire();
        }),
        // #1215: a kind of data turned on or off: the server is offered again with its new tools.
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('codeXR.agentData')) {
                changed.fire();
            }
        }),
    );
    logger.debug(`Code-XR MCP server offered to agents for ${folders().length} workspace folder(s).`);
}
