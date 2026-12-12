import * as vscode from 'vscode';

/**
 * Rows of the AI AGENTS section. Agent Flow (epic #319) lives here: watch an
 * agent session of the workspace (Claude Code, Codex) as the fifth analysis
 * type in XR. Chatting with agents from the extension is still coming
 * (epic #189, stories #214-#216). No row makes a network call: the sessions
 * are read from the local agents' own history files.
 */
export type AiAgentsItemType = 'coming-soon' | 'agent-flow-watch' | 'agent-flow-next' | 'agent-flow-session' | 'agent-flow-empty' | 'ask-top-hotspot' | 'prompt-library' | 'suggest-next-prompts';

/** The positional arguments ModularTreeDataProvider's section adapter passes. */
type AiAgentsItemArgs = [
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    aiAgentsItemType: AiAgentsItemType,
    command?: vscode.Command,
    iconPath?: vscode.ThemeIcon | vscode.Uri,
    tooltip?: string,
    description?: string,
    contextValue?: string,
];

export class AiAgentsTreeItem extends vscode.TreeItem {
    public readonly aiAgentsItemType: AiAgentsItemType;

    constructor(...[label, collapsibleState, aiAgentsItemType, command, iconPath, tooltip, description, contextValue]: AiAgentsItemArgs) {
        super(label, collapsibleState);
        this.aiAgentsItemType = aiAgentsItemType;
        this.command = command;
        this.iconPath = iconPath;
        this.tooltip = tooltip ?? label;
        this.description = description;
        this.contextValue = contextValue;
    }
}

export const AI_AGENTS_TOOLTIP = 'Watch your AI coding agents (Claude Code, Codex) work on the XR analysis table with Agent Flow. Chatting with agents from the extension is coming soon.';

const CHAT_COMING_SOON_TOOLTIP = 'Chat with AI agents about your code and its Code-XR analyses, with your own provider keys. Coming soon.';

/** "Watch an agent in XR": the Agent Flow entry point. */
export function createWatchAgentFlowItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Watch an agent in XR',
        vscode.TreeItemCollapsibleState.None,
        'agent-flow-watch',
        { command: 'codeXR.agentFlow.watch', title: 'Watch an agent in XR' },
        new vscode.ThemeIcon('pulse'),
        'Agent Flow: pick a Claude Code or Codex session of this workspace and watch it on the XR analysis table, live while it runs.',
        'Agent Flow',
        'codeXR.aiAgents.agentFlow.watch',
    );
}

/** #942 (M1): "Next session needing input", with how many there are. */
export function createNextAgentSessionItem(count: number): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Next session needing input',
        vscode.TreeItemCollapsibleState.None,
        'agent-flow-next',
        { command: 'codeXR.agentSessions.nextNeedingInput', title: 'Go to Next Agent Session Needing Input' },
        new vscode.ThemeIcon('arrow-right'),
        'Open the next agent session that finished since you last looked at it, in the same order as the Code-XR IDE.',
        count === 0 ? 'none' : count === 1 ? '1 session' : `${count} sessions`,
        'codeXR.aiAgents.agentFlow.next',
    );
}

/** One recent agent session of the workspace; `unread`: it finished since the person last looked at it (#942). */
export function createAgentSessionItem(session: { id: string; label: string; agent: string; live: boolean }, age: string, unread = false): AiAgentsTreeItem {
    const state = session.live ? ' (running)' : unread ? ' (finished, not seen yet)' : '';
    return new AiAgentsTreeItem(
        session.label,
        vscode.TreeItemCollapsibleState.None,
        'agent-flow-session',
        { command: 'codeXR.agentFlow.watch', title: 'Watch in XR', arguments: [session.id] },
        new vscode.ThemeIcon(session.live ? 'debug-start' : unread ? 'circle-filled' : 'history'),
        `${session.agent} session, ${age}${state}. Click to watch it in XR.`,
        session.live ? `${session.agent} - live` : `${session.agent} - ${age}${unread ? ' - new' : ''}`,
        'codeXR.aiAgents.agentFlow.session',
    );
}

/** Shown when the workspace has no agent session yet. */
export function createNoAgentSessionsItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'No agent sessions in this workspace yet',
        vscode.TreeItemCollapsibleState.None,
        'agent-flow-empty',
        undefined,
        new vscode.ThemeIcon('info'),
        'Run Claude Code or Codex in this folder: its sessions appear here and can be watched in XR.',
        undefined,
        'codeXR.aiAgents.agentFlow.empty',
    );
}

/** #536: draft a prompt about the most complex measured function (#514). */
export function createAskTopHotspotItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Ask agent about the top hotspot',
        vscode.TreeItemCollapsibleState.None,
        'ask-top-hotspot',
        { command: 'codeXR.agents.askAboutTopHotspot', title: 'Ask agent about the top hotspot' },
        new vscode.ThemeIcon('flame'),
        'Draft a prompt asking an AI agent to refactor, explain or test the most complex function Code-XR measured. It opens in a new editor and is copied to the clipboard; nothing is sent.',
        'Ask agent',
        'codeXR.aiAgents.askTopHotspot',
    );
}

/** #536: pick a prompt of the prompt library (#528). */
export function createPromptLibraryItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Prompt library',
        vscode.TreeItemCollapsibleState.None,
        'prompt-library',
        { command: 'codeXR.agents.insertLibraryPrompt', title: 'Prompt library' },
        new vscode.ThemeIcon('library'),
        'Pick a built-in prompt or one of the project\'s .codexr/prompts/*.md, filled with the hotspots, selection, problems or diff. It opens in a new editor and is copied to the clipboard; nothing is sent.',
        'Ask agent',
        'codeXR.aiAgents.promptLibrary',
    );
}

/** #586: suggest next prompts from the measured hotspots (the IDE's chips, as a QuickPick). */
export function createSuggestNextPromptsItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Suggest next prompts',
        vscode.TreeItemCollapsibleState.None,
        'suggest-next-prompts',
        { command: 'codeXR.agents.suggestNextPrompts', title: 'Suggest next prompts' },
        new vscode.ThemeIcon('lightbulb'),
        'Suggest prompts to simplify or test the most complex functions Code-XR measured, in this file first. The one you pick opens in a new editor and is copied to the clipboard; nothing is sent.',
        'Ask agent',
        'codeXR.aiAgents.suggestNextPrompts',
    );
}

/** Chatting with agents from the extension is still to come. */
export function createComingSoonItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Chat with AI agents: coming soon',
        vscode.TreeItemCollapsibleState.None,
        'coming-soon',
        undefined,
        new vscode.ThemeIcon('sparkle'),
        CHAT_COMING_SOON_TOOLTIP,
        undefined,
        'codeXR.aiAgents.comingSoon',
    );
}
