import * as vscode from 'vscode';
import type { ConnectorTone } from '../../../../../../packages/connectors/src/connectorStatus.js';
import { agentTooltip, type AgentConnector, type McpConnector } from '../services/connectorsStatus';
import { CHAT_SYNC_TOOLS, type ChatSyncToolId, type ToolChat } from '../../../core/chat-sync/chatSync';
import { AGENT_COMPANIES, agentConnectionView } from '../../../core/agent-connections/agentConnections';

/**
 * Rows of the AI AGENTS section. Agent Flow (epic #319) lives here: watch an
 * agent session of the workspace (Claude Code, Codex) as the fifth analysis
 * type in XR. Chatting with agents from the extension is still coming
 * (epic #189, stories #214-#216). No row makes a network call: the sessions
 * are read from the local agents' own history files.
 */
export type AiAgentsItemType = 'coming-soon' | 'agent-flow-open' | 'scene-commands' | 'agent-flow-watch' | 'agent-flow-next' | 'agent-flow-session' | 'agent-flow-empty' | 'claude-import' | 'claude-auto-remote' | 'ask-top-hotspot' | 'prompt-library'
    | 'connectors-group' | 'connector-agent' | 'connector-mcp' | 'connectors-refresh'
    | 'agent-chats-group' | 'agent-chats-sync' | 'agent-chats-clean' | 'agent-chat' | 'agent-chats-empty' | 'agent-chats-ide' | 'suggest-next-prompts';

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

/** #1218: the project in Agent Flow in one click, as `/code-xr` does. */
export function createOpenProjectItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Open project in Agent Flow',
        vscode.TreeItemCollapsibleState.None,
        'agent-flow-open',
        { command: 'codeXR.agentFlow.openProject', title: 'Open Project in Agent Flow' },
        new vscode.ThemeIcon('rocket'),
        'Analyse the whole project in XR and follow your newest live Claude Code or Codex chat in Agent Flow. When the scene is already running, open it again.',
        'Agent Flow',
        'codeXR.aiAgents.agentFlow.openProject',
    );
}

/** #1221: what can be done on the open scene. */
export function createSceneCommandsItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'On the open scene...',
        vscode.TreeItemCollapsibleState.None,
        'scene-commands',
        { command: 'codeXR.scene.commands', title: 'On the Open Scene' },
        new vscode.ThemeIcon('list-selection'),
        'Go to a file, replay the last turns, measure again, hotspots, the metrics of a file, and what your last prompt changed.',
        undefined,
        'codeXR.aiAgents.scene.commands',
    );
}

/** "Watch an agent in XR": pick which session. */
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

/** #1222: the old Claude Code chats of the project, all at once. */
export function createCleanChatsItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Delete old Claude Code chats...',
        vscode.TreeItemCollapsibleState.None,
        'agent-chats-clean',
        { command: 'codeXR.agentSessions.cleanChats', title: 'Delete Old Claude Code Chats of This Project' },
        new vscode.ThemeIcon('trash'),
        'Says how many there are in this project and asks before deleting them. A chat that is running is always kept.',
        undefined,
        'codeXR.aiAgents.agentChats.clean',
    );
}

interface AgentSessionRow {
    /** It finished since the person last looked at it (#942). */
    readonly unread?: boolean;
    /** It is the one on the table of the open scene (#1221). */
    readonly shown?: boolean;
}

/** One recent agent session of the workspace. */
export function createAgentSessionItem(session: { id: string; label: string; agent: string; live: boolean }, age: string, row: AgentSessionRow = {}): AiAgentsTreeItem {
    const state = session.live ? { icon: 'debug-start', note: ' (running)', when: 'live' }
        : row.unread ? { icon: 'circle-filled', note: ' (finished, not seen yet)', when: `${age} - new` }
            : { icon: 'history', note: '', when: age };
    return new AiAgentsTreeItem(
        session.label,
        vscode.TreeItemCollapsibleState.None,
        'agent-flow-session',
        { command: 'codeXR.agentFlow.watch', title: 'Watch in XR', arguments: [session.id] },
        new vscode.ThemeIcon(row.shown ? 'eye' : state.icon),
        `${session.agent} session, ${age}${state.note}. ${row.shown ? 'Agent Flow shows it in the open scene.' : 'Click to watch it in XR.'}`,
        `${session.agent} - ${state.when}${row.shown ? ' - in the scene' : ''}`,
        // #431: Claude Code rows also offer "Continue on claude.ai" and "Continue in terminal".
        session.id.startsWith('claude-code:') ? 'codeXR.aiAgents.agentFlow.session.claude' : 'codeXR.aiAgents.agentFlow.session',
    );
}

/** #431: brings a claude.ai/code session into the workspace (claude --teleport). */
export function createImportFromWebItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Import a chat from claude.ai',
        vscode.TreeItemCollapsibleState.None,
        'claude-import',
        { command: 'codeXR.claudeSessions.importFromWeb', title: 'Import a chat from claude.ai' },
        new vscode.ThemeIcon('cloud-download'),
        'Bring a Claude Code on the web session (claude.ai/code) into this folder with its branch, to continue it here and watch it in XR. Runs claude --teleport in a terminal after you confirm.',
        'Claude Code',
        'codeXR.aiAgents.claude.import',
    );
}

/** #456: whether every Claude Code session continues on claude.ai on its own; a click toggles it. */
export function createAutoRemoteControlItem(enabled: boolean): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        enabled ? 'Sessions continue on claude.ai' : 'Continue sessions on claude.ai automatically',
        vscode.TreeItemCollapsibleState.None,
        'claude-auto-remote',
        { command: 'codeXR.claudeSessions.toggleAutoRemoteControl', title: 'Continue sessions on claude.ai automatically' },
        new vscode.ThemeIcon(enabled ? 'broadcast' : 'circle-slash'),
        enabled
            ? 'Every Claude Code session starts with Remote Control (Claude Code\'s own remoteControlAtStartup), so you can open it from claude.ai/code or the Claude mobile app. Click to turn it off.'
            : 'Turn on Claude Code\'s Remote Control at startup, so every Claude Code session can be opened from claude.ai/code or the Claude mobile app without any action. Asks first.',
        enabled ? 'On' : 'Off',
        'codeXR.aiAgents.claude.autoRemote',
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

// ---- #782: Connectors (parity with the IDE's Connectors page) ---------------

/** The codicon of a shared status tone: a filled dot when connected, an outline otherwise. */
const TONE_ICONS: Readonly<Record<ConnectorTone, [string, string]>> = {
    ok: ['pass-filled', 'testing.iconPassed'],
    warn: ['warning', 'list.warningForeground'],
    crit: ['error', 'list.errorForeground'],
    idle: ['circle-large-outline', 'disabledForeground'],
    busy: ['loading~spin', 'foreground'],
};

function toneIcon(tone: ConnectorTone): vscode.ThemeIcon {
    const [id, color] = TONE_ICONS[tone];
    return new vscode.ThemeIcon(id, new vscode.ThemeColor(color));
}

/** "Connectors": the CLI agents and the Code-XR MCP server, read-only. */
export function createConnectorsGroupItem(summary: string | undefined): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Connectors',
        vscode.TreeItemCollapsibleState.Collapsed,
        'connectors-group',
        undefined,
        new vscode.ThemeIcon('plug'),
        'Whether Claude Code, Codex and Gemini CLI are installed and signed in on this machine, and whether VS Code chat can use the Code-XR MCP server. Checked locally: no network call, no key read or stored.',
        summary,
        'codeXR.aiAgents.connectors',
    );
}

/**
 * One CLI agent: its company and connection state in the words of the IDE's
 * Agents home (#1097, `core/agent-connections`), chat sync when it can sync,
 * and the vendor's install or sign-in command on click.
 */
export function createConnectorAgentItem(agent: AgentConnector, syncOn?: boolean): AiAgentsTreeItem {
    const { spec, step } = agent;
    const view = agentConnectionView({ preset: spec.id, kind: 'tool', availability: agent.detection.availability, syncOn });
    const company = AGENT_COMPANIES[view.company].label;
    const sync = view.state === 'not-installed' || syncOn === undefined ? '' : syncOn ? ' · chats synced' : ' · chat sync off';
    return new AiAgentsTreeItem(
        spec.name,
        vscode.TreeItemCollapsibleState.None,
        'connector-agent',
        step
            ? { command: 'codeXR.connectors.setUpAgent', title: step.kind === 'install' ? `Install ${spec.name}` : `Sign in to ${spec.name}`, arguments: [spec.id] }
            : undefined,
        toneIcon(agent.status.tone),
        `${company}: ${view.label}. ${agentTooltip(agent)}`,
        `${company} · ${view.label}${sync}`,
        step ? `codeXR.aiAgents.connector.${step.kind}` : 'codeXR.aiAgents.connector.ready',
    );
}

/** The Code-XR MCP server: whether this VS Code can offer it to its chat. */
export function createConnectorMcpItem(mcp: McpConnector): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Code-XR MCP server',
        vscode.TreeItemCollapsibleState.None,
        'connector-mcp',
        undefined,
        toneIcon(mcp.available ? 'ok' : 'idle'),
        mcp.available
            ? 'Code-XR publishes its MCP server to VS Code: agent mode in VS Code chat can read the analyses and drive the scenes. Turn it on or off in the chat\'s tools picker.'
            : 'VS Code 1.101 or later lets extensions offer MCP servers to its chat. Update VS Code to use the Code-XR MCP server there.',
        mcp.word,
        'codeXR.aiAgents.connector.mcp',
    );
}

/** Detect again: after installing or signing in outside the terminals Code-XR opened. */
export function createConnectorsRefreshItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Check again',
        vscode.TreeItemCollapsibleState.None,
        'connectors-refresh',
        { command: 'codeXR.connectors.refresh', title: 'Check again' },
        new vscode.ThemeIcon('refresh'),
        'Look for the agents on PATH and for their sign-in again. Local only.',
        undefined,
        'codeXR.aiAgents.connectors.refresh',
    );
}

// ---- #953: Agent chats (sync with the agents' own tools) --------------------

/** "Agent chats": the workspace's chats in the tools the person synced. */
export function createAgentChatsGroupItem(summary: string): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Agent chats',
        vscode.TreeItemCollapsibleState.Collapsed,
        'agent-chats-group',
        undefined,
        new vscode.ThemeIcon('comment-discussion'),
        'The chats of this folder in Claude Code and Codex, for the tools you sync (on by default; nothing leaves this computer). The tools stay the source of truth: Code-XR reads their session list and never writes into their files.',
        summary,
        'codeXR.aiAgents.agentChats',
    );
}

/** "Sync chats with <tool>": On or Off; a click toggles it (#985: nothing is asked). */
export function createChatSyncToggleItem(tool: ChatSyncToolId, enabled: boolean): AiAgentsTreeItem {
    const info = CHAT_SYNC_TOOLS[tool];
    const twoWay = info.verdict === 'two-way';
    return new AiAgentsTreeItem(
        `Sync chats with ${info.name}`,
        vscode.TreeItemCollapsibleState.None,
        'agent-chats-sync',
        twoWay ? { command: 'codeXR.agentChats.toggleSync', title: `Sync chats with ${info.name}`, arguments: [tool] } : undefined,
        new vscode.ThemeIcon(enabled ? 'sync' : 'sync-ignored'),
        twoWay ? `${info.why} Click to turn it ${enabled ? 'off' : 'on'}.` : info.why,
        twoWay ? (enabled ? 'On' : 'Off') : 'Not available',
        'codeXR.aiAgents.agentChats.sync',
    );
}

/** One chat of a synced tool: a click shows it in Agent Flow; the menu continues it in the tool or opens the IDE. */
export function createAgentChatItem(chat: ToolChat, age: string): AiAgentsTreeItem {
    const item = new AiAgentsTreeItem(
        chat.title,
        vscode.TreeItemCollapsibleState.None,
        'agent-chat',
        { command: 'codeXR.agentChats.showInAgentFlow', title: 'Show in Agent Flow', arguments: [{ chat }] },
        new vscode.ThemeIcon(chat.live ? 'circle-filled' : 'comment'),
        `${chat.title}\n${chat.toolName} session ${chat.sessionId}${chat.live ? ' (running)' : ''}. Right-click to open it in an official app of ${chat.toolName} or open the folder in the Code-XR IDE.`,
        `${chat.toolName} · ${age}`,
        'codeXR.aiAgents.agentChat',
    );
    (item as AiAgentsTreeItem & { chat: ToolChat }).chat = chat;
    return item;
}

export function createNoAgentChatsItem(anySynced: boolean): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        anySynced ? 'No chats in this folder yet' : 'Turn on sync to list the chats here',
        vscode.TreeItemCollapsibleState.None,
        'agent-chats-empty',
        undefined,
        new vscode.ThemeIcon('info'),
        anySynced ? 'Start Claude Code or Codex in this folder: its chats appear here.' : 'Sync is off for every tool: the chats stay in the tools only.',
        undefined,
        'codeXR.aiAgents.agentChats.empty',
    );
}

/** "Open in Code-XR IDE": the folder, where the IDE (with sync on) lists the same chats. */
export function createOpenInIdeItem(): AiAgentsTreeItem {
    return new AiAgentsTreeItem(
        'Open in Code-XR IDE',
        vscode.TreeItemCollapsibleState.None,
        'agent-chats-ide',
        { command: 'codeXR.agentChats.openInIde', title: 'Open in Code-XR IDE' },
        new vscode.ThemeIcon('link-external'),
        'Open this folder in the Code-XR IDE, to run the chats there while you watch the analysis. With Sync chats on in the IDE, the same chats are in its list.',
        undefined,
        'codeXR.aiAgents.agentChats.ide',
    );
}
