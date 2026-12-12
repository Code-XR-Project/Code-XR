import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import {
    CHAT_SYNC_TOOLS,
    CHAT_SYNC_TOOL_IDS,
    canSync,
    chatSyncSettingKey,
    continueCommand,
    isChatSyncTool,
    listToolChats,
    type ChatSyncToolId,
    type ToolChat,
} from '../../../core/chat-sync/chatSync';
import { cachedLinkApps } from '../../../core/chat-sync/openInEnvironment';
import { openTargets, usableOpenTargets, type OpenTarget, type OpenTargetEnvironment } from '../../../core/chat-sync/openTargets';
import { findOnPath } from '../../../core/voice/claudeCodeInterpreter';
import { agentFlowWorkspaceRoot } from './agentFlowCommands';
import { CONTINUE_ON_CLAUDE_AI_COMMAND } from './claudeSessionCommands';

/**
 * #953: the extension's "Agent chats": the chats of the workspace in the
 * agents' own tools (Claude Code, Codex), for the tools the person synced
 * (`codeXR.agents.chatSync.<tool>`, the IDE's setting names, on by default
 * since #985).
 * The extension hosts no agent, so it reads the list with the Agent Flow
 * readers (the cwd, the first prompt, the timestamps) and never writes into
 * the tools' files; each row opens in an official app of its agent (Open in),
 * opens the folder in the
 * Code-XR IDE (which, with sync on there, lists the same chat), or shows the
 * session in Agent Flow. The rules are the shared core's.
 */
export const TOGGLE_CHAT_SYNC_COMMAND = 'codeXR.agentChats.toggleSync';
export const OPEN_IN_COMMAND = 'codeXR.agentChats.openIn';
export const OPEN_IN_IDE_COMMAND = 'codeXR.agentChats.openInIde';
export const SHOW_IN_AGENT_FLOW_COMMAND = 'codeXR.agentChats.showInAgentFlow';

const SECTION = 'codeXR';

/** Whether the tool's chats sync with Code-XR (#985: on unless the person turned it off). */
export function chatSyncEnabled(tool: ChatSyncToolId): boolean {
    return canSync(tool) && vscode.workspace.getConfiguration(SECTION).get<boolean>(chatSyncSettingKey(tool)) !== false;
}

/** The tools whose chats the Agent chats group lists. */
export function syncedTools(): ChatSyncToolId[] {
    return CHAT_SYNC_TOOL_IDS.filter((tool) => chatSyncEnabled(tool));
}

/** The workspace's chats in the synced tools, newest first (none without a folder). */
export function workspaceToolChats(): ToolChat[] {
    const root = agentFlowWorkspaceRoot();
    const tools = syncedTools();
    if (!root || tools.length === 0) {
        return [];
    }
    try {
        return listToolChats(root, tools);
    } catch {
        return [];
    }
}

/** Turns sync with a tool on or off (#985: local and reversible, so nothing is asked). */
export async function toggleChatSync(arg?: unknown): Promise<void> {
    const tool = isChatSyncTool(arg) ? arg : undefined;
    if (!tool || !canSync(tool)) {
        if (tool) {
            void vscode.window.showInformationMessage(CHAT_SYNC_TOOLS[tool].why);
        }
        return;
    }
    const on = !chatSyncEnabled(tool);
    await vscode.workspace.getConfiguration(SECTION).update(chatSyncSettingKey(tool), on, vscode.ConfigurationTarget.Global);
    void vscode.commands.executeCommand('codeXR.modularTree.refresh');
}

/** The chat a tree row passes (its `ToolChat`), checked. */
function chatOf(arg: unknown): ToolChat | null {
    const value = arg && typeof arg === 'object' && 'chat' in arg ? (arg as { chat?: unknown }).chat : arg;
    if (!value || typeof value !== 'object') {
        return null;
    }
    const chat = value as Partial<ToolChat>;
    return isChatSyncTool(chat.tool) && typeof chat.sessionId === 'string' && typeof chat.sourceId === 'string' ? (chat as ToolChat) : null;
}

async function pickChat(title: string): Promise<ToolChat | undefined> {
    const chats = workspaceToolChats();
    if (chats.length === 0) {
        void vscode.window.showInformationMessage('This folder has no Claude Code or Codex chats yet (or their sync is off under AI AGENTS > Agent chats).');
        return undefined;
    }
    const picked = await vscode.window.showQuickPick(chats.map((chat) => ({ label: chat.title, description: chat.toolName, chat })), { title });
    return picked?.chat;
}

/** #984: Claude Code for VS Code and the Codex app, looked for at most every 30 seconds. */
const linkApps = cachedLinkApps({ home: os.homedir(), platform: process.platform });

/** #984: what Open in depends on here: the tool's CLI on PATH, the apps, and claude.ai (through Claude Code's CLI). */
async function openInEnvironment(chat: ToolChat): Promise<OpenTargetEnvironment> {
    const bin = continueCommand(chat.tool, chat.sessionId)?.bin;
    const cli = !!bin && findOnPath(bin) !== null;
    const apps = await linkApps();
    return {
        cli: { [chat.tool]: cli },
        apps: { ...apps, 'claude-vscode': !!vscode.extensions.getExtension('anthropic.claude-code') },
        // The extension continues a chat on claude.ai with `claude --resume --remote-control` in a terminal.
        ...(chat.tool === 'claude' ? { claudeAi: cli ? 'ready' as const : 'off' as const } : {}),
    };
}

/**
 * "Open in" (12-dic): the official apps of the chat's agent, from the shared
 * core (`openTargets`), the same list as the IDE's chat header. #984: only
 * the ones that can open it on this computer (`usableOpenTargets`).
 */
export async function openIn(arg?: unknown): Promise<void> {
    const root = agentFlowWorkspaceRoot();
    const chat = chatOf(arg) ?? await pickChat('Open a chat in an official app');
    if (!chat || !root) {
        return;
    }
    const targets = usableOpenTargets(openTargets(chat.tool, chat.sessionId, { uriScheme: vscode.env.uriScheme }), await openInEnvironment(chat));
    if (targets.length === 0) {
        void vscode.window.showInformationMessage(`No app can open this ${chat.toolName} chat on this computer: install ${chat.toolName}'s command line to continue it in a terminal.`);
        return;
    }
    const picked = await vscode.window.showQuickPick(
        targets.map((target) => ({ label: target.label, detail: target.why, target })),
        { title: `Open "${chat.title}" in` },
    );
    if (picked) {
        await openInTarget(picked.target, chat, root);
    }
}

/** Opens an app's link (#1053: a link nobody opens is said in words, not dropped silently). */
async function openAppLink(target: OpenTarget): Promise<void> {
    if (!target.link) {
        return;
    }
    if (await vscode.env.openExternal(vscode.Uri.parse(target.link, true))) {
        void vscode.window.showInformationMessage(`Opened in ${target.label}. Close the chat in its other app first, so only one writes it.`);
        return;
    }
    void vscode.window.showWarningMessage(`${target.label} did not open the chat. Is it installed and up to date? The chat can still continue in a terminal from Open in.`);
}

async function openInTarget(target: OpenTarget, chat: ToolChat, root: string): Promise<void> {
    switch (target.kind) {
        case 'terminal': {
            if (!target.command) {
                return;
            }
            const terminal = vscode.window.createTerminal({ name: `${chat.toolName}: ${chat.title}`, cwd: root });
            terminal.show();
            terminal.sendText(target.command.line);
            return;
        }
        case 'link':
            await openAppLink(target);
            return;
        case 'share':
            // #431: Claude Code's Remote Control (#986: asks only the first time, unless every chat is shared).
            await vscode.commands.executeCommand(CONTINUE_ON_CLAUDE_AI_COMMAND, chat.sessionId);
            return;
        default:
            void vscode.window.showInformationMessage(target.why);
    }
}

/** Shows the chat's session on the XR analysis table (Agent Flow). */
export async function showInAgentFlow(arg?: unknown): Promise<void> {
    const chat = chatOf(arg) ?? await pickChat('Show a chat in Agent Flow');
    if (chat) {
        await vscode.commands.executeCommand('codeXR.agentFlow.watch', chat.sourceId);
    }
}

/** The Code-XR IDE's program: the `codeXR.ide.path` setting, else on PATH. */
export function findIdeProgram(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
    const configured = vscode.workspace.getConfiguration(SECTION).get<string>('ide.path')?.trim();
    if (configured && fs.existsSync(configured)) {
        return configured;
    }
    const names = platform === 'win32' ? ['code-xr-ide.exe', 'codexr-ide.exe'] : ['code-xr-ide', 'codexr-ide'];
    for (const dir of (env['PATH'] ?? '').split(path.delimiter).filter(Boolean)) {
        for (const name of names) {
            const file = path.join(dir, name);
            if (fs.existsSync(file)) {
                return file;
            }
        }
    }
    return null;
}

/** Opens the workspace folder in the Code-XR IDE; with sync on there, the chat is in its chats list. */
export async function openInIde(): Promise<void> {
    const root = agentFlowWorkspaceRoot();
    if (!root) {
        void vscode.window.showWarningMessage('Open a folder first.');
        return;
    }
    const program = findIdeProgram();
    const run = (command: string, args: string[]): void => {
        const child = spawn(command, args, { detached: true, stdio: 'ignore' });
        child.on('error', () => void vscode.window.showWarningMessage('The Code-XR IDE could not be started. Set its program in the codeXR.ide.path setting.'));
        child.unref();
    };
    if (program) {
        run(program, [root]);
    } else if (process.platform === 'darwin') {
        run('open', ['-a', 'Code-XR IDE', root]);
    } else {
        void vscode.window.showWarningMessage('The Code-XR IDE was not found on PATH. Set its program in the codeXR.ide.path setting.');
        return;
    }
    void vscode.window.showInformationMessage('The folder opens in the Code-XR IDE. With Sync chats on there (agent setup or Settings > Agents), the same chats are in its chats list.');
}

export function getAgentChatsCommandRegistrations(): ExtensionCommandRegistration[] {
    return [
        {
            id: TOGGLE_CHAT_SYNC_COMMAND,
            module: 'AI_AGENTS',
            description: 'Turn chat sync with an agent\'s own tool (Claude Code, Codex) on or off',
            handler: (tool?: unknown) => toggleChatSync(tool),
            errorMessage: 'Chat sync could not be changed',
        },
        {
            id: OPEN_IN_COMMAND,
            module: 'AI_AGENTS',
            description: 'Open a synced chat in an official app of its agent (terminal CLI, Claude Code for VS Code, claude.ai, Codex app)',
            handler: (arg?: unknown) => openIn(arg),
            errorMessage: 'The chat could not be opened in that app',
        },
        {
            id: OPEN_IN_IDE_COMMAND,
            module: 'AI_AGENTS',
            description: 'Open the workspace folder in the Code-XR IDE, where synced chats are listed',
            handler: () => openInIde(),
            errorMessage: 'The Code-XR IDE could not be opened',
        },
        {
            id: SHOW_IN_AGENT_FLOW_COMMAND,
            module: 'AI_AGENTS',
            description: 'Show a synced chat in Agent Flow (XR)',
            handler: (arg?: unknown) => showInAgentFlow(arg),
            errorMessage: 'The chat could not be shown in Agent Flow',
        },
    ];
}
