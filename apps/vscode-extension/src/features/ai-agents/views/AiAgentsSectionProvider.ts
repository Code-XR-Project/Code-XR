import * as vscode from 'vscode';
import { BaseSectionProvider } from '../../../platform/tree/baseInterfaces';
import {
    AiAgentsTreeItem,
    createAgentSessionItem,
    createComingSoonItem,
    createAutoRemoteControlItem,
    createImportFromWebItem,
    createNextAgentSessionItem,
    createNoAgentSessionsItem,
    createAskTopHotspotItem,
    createPromptLibraryItem,
    createSuggestNextPromptsItem,
    createOpenProjectItem,
    createSceneCommandsItem,
    createCleanChatsItem,
    createWatchAgentFlowItem,
    createConnectorsGroupItem,
    createConnectorAgentItem,
    createConnectorMcpItem,
    createConnectorsRefreshItem,
    createAgentChatsGroupItem,
    createChatSyncToggleItem,
    createAgentChatItem,
    createNoAgentChatsItem,
    createOpenInIdeItem,
} from './aiAgentsItems';
import { CHAT_SYNC_TOOL_IDS, CHAT_SYNC_TOOLS, isChatSyncTool } from '../../../core/chat-sync/chatSync';
import { chatSyncEnabled, syncedTools, workspaceToolChats } from '../commands/agentChatsCommands';
import { detectConnectors, onDidChangeConnectors, type ConnectorsReport } from '../services/connectorsStatus';
import { followedAgentSessions, onFollowedAgentChanged } from '../../../core/agent-flow/agentFlowScenes';
import { agentFlowWorkspaceRoot, describeAge, listWorkspaceAgentSessions, workspaceInbox } from '../commands/agentFlowCommands';
import { needingInput } from '../../../core/agent-board/sessionInbox';
import { autoRemoteControlEnabled } from '../commands/claudeSessionCommands';

/** Recent sessions listed under the entry point; the quick pick offers all of them. */
const RECENT_SESSIONS = 5;

/** The AI AGENTS section: Agent Flow (watch an agent in XR), the connectors (#782) and the coming chat. */
/** #1097: whether a CLI agent's chats sync with Code-XR (undefined: its tool cannot sync). */
function syncStateOf(id: string): boolean | undefined {
    return isChatSyncTool(id) && CHAT_SYNC_TOOLS[id].verdict !== 'not-possible' ? chatSyncEnabled(id) : undefined;
}

export class AiAgentsSectionProvider extends BaseSectionProvider<AiAgentsTreeItem> {
    /** #782: the last detection, so the group's summary and its rows agree. */
    private connectors: Promise<ConnectorsReport> | undefined;

    constructor(context: vscode.ExtensionContext, private readonly detect: () => Promise<ConnectorsReport> = detectConnectors) {
        super(context);
        context.subscriptions.push(
            onDidChangeConnectors(() => this.recheckConnectors()),
            // #1221: which session the open scene shows.
            { dispose: onFollowedAgentChanged(() => this.refresh()) },
            // #953: the sync settings (the same names as the IDE's) redraw the Agent chats group.
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (event.affectsConfiguration('codeXR.agents.chatSync')) {
                    this.refresh();
                }
            }),
            // A terminal Code-XR opened to install or sign in an agent has closed: look again.
            vscode.window.onDidCloseTerminal((terminal) => {
                if (terminal.name.startsWith('Code-XR: ')) {
                    this.recheckConnectors();
                }
            }),
        );
    }

    private recheckConnectors(): void {
        this.connectors = undefined;
        this.refresh();
    }

    private connectorsReport(): Promise<ConnectorsReport> {
        this.connectors ??= this.detect();
        return this.connectors;
    }

    private async connectorsSummary(): Promise<string | undefined> {
        try {
            return (await this.connectorsReport()).summary;
        } catch {
            this.connectors = undefined;
            return undefined;
        }
    }

    async getChildren(element?: AiAgentsTreeItem): Promise<AiAgentsTreeItem[]> {
        if (element?.aiAgentsItemType === 'connectors-group') {
            const report = await this.connectorsReport();
            return [
                // #1097: chat sync is shown only for the tools that can sync (two-way or one-way).
                ...report.agents.map((agent) => createConnectorAgentItem(agent, syncStateOf(agent.spec.id))),
                createConnectorMcpItem(report.mcp),
                createConnectorsRefreshItem(),
            ];
        }
        if (element?.aiAgentsItemType === 'agent-chats-group') {
            const chats = workspaceToolChats();
            const now = Date.now();
            return [
                ...CHAT_SYNC_TOOL_IDS.map((tool) => createChatSyncToggleItem(tool, chatSyncEnabled(tool))),
                ...(chats.length > 0 ? chats.slice(0, 25).map((chat) => createAgentChatItem(chat, describeAge(chat.updatedAt, now))) : [createNoAgentChatsItem(syncedTools().length > 0)]),
                createOpenInIdeItem(),
                createCleanChatsItem(),
            ];
        }
        if (element) {
            return [];
        }
        let sessions: ReturnType<typeof listWorkspaceAgentSessions> = [];
        try {
            sessions = listWorkspaceAgentSessions();
        } catch {
            sessions = [];
        }
        const now = Date.now();
        // #942 (M1): which sessions finished since the person last looked, in the IDE's next-chat order.
        const inbox = workspaceInbox(sessions);
        const unread = new Set(inbox.filter((session) => session.unread).map((session) => session.id));
        const root = agentFlowWorkspaceRoot();
        const shown = new Set(root ? followedAgentSessions(root) : []);
        return [
            createOpenProjectItem(),
            createWatchAgentFlowItem(),
            createSceneCommandsItem(),
            createConnectorsGroupItem(await this.connectorsSummary()),
            createAgentChatsGroupItem(syncedTools().map((tool) => CHAT_SYNC_TOOLS[tool].name).join(', ') || 'Sync off'),
            ...(sessions.length > 0
                ? [
                    createNextAgentSessionItem(needingInput(inbox).length),
                    ...sessions.slice(0, RECENT_SESSIONS).map((session) => createAgentSessionItem(session, describeAge(session.updatedAt, now), { unread: unread.has(session.id), shown: shown.has(session.id) })),
                ]
                : [createNoAgentSessionsItem()]),
            createImportFromWebItem(),
            createAutoRemoteControlItem(autoRemoteControlEnabled()),
            createAskTopHotspotItem(),
            createPromptLibraryItem(),
            createSuggestNextPromptsItem(),
            createComingSoonItem(),
        ];
    }
}
