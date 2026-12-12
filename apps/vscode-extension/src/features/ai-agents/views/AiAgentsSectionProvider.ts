import * as vscode from 'vscode';
import { BaseSectionProvider } from '../../../platform/tree/baseInterfaces';
import {
    AI_AGENTS_TOOLTIP,
    AiAgentsTreeItem,
    createAgentSessionItem,
    createComingSoonItem,
    createAutoRemoteControlItem,
    createImportFromWebItem,
    createNextAgentSessionItem,
    createNoAgentSessionsItem,
    createAskTopHotspotItem,
    createPromptLibraryItem,
    createWatchAgentFlowItem,
    createConnectorsGroupItem,
    createConnectorAgentItem,
    createConnectorMcpItem,
    createConnectorsRefreshItem,
} from './aiAgentsItems';
import { detectConnectors, onDidChangeConnectors, type ConnectorsReport } from '../services/connectorsStatus';
import { describeAge, listWorkspaceAgentSessions, workspaceInbox } from '../commands/agentFlowCommands';
import { needingInput } from '../../../core/agent-board/sessionInbox';
import { autoRemoteControlEnabled } from '../commands/claudeSessionCommands';

/** Recent sessions listed under the entry point; the quick pick offers all of them. */
const RECENT_SESSIONS = 5;

/** The AI AGENTS section: Agent Flow (watch an agent in XR), the connectors (#782) and the coming chat. */
export class AiAgentsSectionProvider extends BaseSectionProvider<AiAgentsTreeItem> {
    /** #782: the last detection, so the group's summary and its rows agree. */
    private connectors: Promise<ConnectorsReport> | undefined;

    constructor(context: vscode.ExtensionContext, private readonly detect: () => Promise<ConnectorsReport> = detectConnectors) {
        super(context);
        context.subscriptions.push(
            onDidChangeConnectors(() => this.recheckConnectors()),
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

    getSectionName(): string {
        return 'aiAgents';
    }

    getSectionItem(): AiAgentsTreeItem {
        return new AiAgentsTreeItem(
            'AI AGENTS',
            vscode.TreeItemCollapsibleState.Collapsed,
            'coming-soon',
            undefined,
            new vscode.ThemeIcon('sparkle'),
            AI_AGENTS_TOOLTIP,
            'Agent Flow',
            'aiAgentsSection',
        );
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
                ...report.agents.map((agent) => createConnectorAgentItem(agent)),
                createConnectorMcpItem(report.mcp),
                createConnectorsRefreshItem(),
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
        return [
            createWatchAgentFlowItem(),
            createConnectorsGroupItem(await this.connectorsSummary()),
            ...(sessions.length > 0
                ? [
                    createNextAgentSessionItem(needingInput(inbox).length),
                    ...sessions.slice(0, RECENT_SESSIONS).map((session) => createAgentSessionItem(session, describeAge(session.updatedAt, now), unread.has(session.id))),
                ]
                : [createNoAgentSessionsItem()]),
            createImportFromWebItem(),
            createAutoRemoteControlItem(autoRemoteControlEnabled()),
            createAskTopHotspotItem(),
            createPromptLibraryItem(),
            createComingSoonItem(),
        ];
    }
}
