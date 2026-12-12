import * as vscode from 'vscode';
import { BaseSectionProvider } from '../../../platform/tree/baseInterfaces';
import {
    AI_AGENTS_TOOLTIP,
    AiAgentsTreeItem,
    createAgentSessionItem,
    createComingSoonItem,
    createNextAgentSessionItem,
    createNoAgentSessionsItem,
    createAskTopHotspotItem,
    createPromptLibraryItem,
    createSuggestNextPromptsItem,
    createWatchAgentFlowItem,
} from './aiAgentsItems';
import { describeAge, listWorkspaceAgentSessions, workspaceInbox } from '../commands/agentFlowCommands';
import { needingInput } from '../../../core/agent-board/sessionInbox';

/** Recent sessions listed under the entry point; the quick pick offers all of them. */
const RECENT_SESSIONS = 5;

/** The AI AGENTS section: Agent Flow (watch an agent in XR) and the coming chat. */
export class AiAgentsSectionProvider extends BaseSectionProvider<AiAgentsTreeItem> {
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

    async getChildren(element?: AiAgentsTreeItem): Promise<AiAgentsTreeItem[]> {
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
            ...(sessions.length > 0
                ? [
                    createNextAgentSessionItem(needingInput(inbox).length),
                    ...sessions.slice(0, RECENT_SESSIONS).map((session) => createAgentSessionItem(session, describeAge(session.updatedAt, now), unread.has(session.id))),
                ]
                : [createNoAgentSessionsItem()]),
            createAskTopHotspotItem(),
            createPromptLibraryItem(),
            createSuggestNextPromptsItem(),
            createComingSoonItem(),
        ];
    }
}
