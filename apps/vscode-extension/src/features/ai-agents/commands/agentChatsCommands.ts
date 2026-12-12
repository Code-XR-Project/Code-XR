import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import {
    CHAT_SYNC_TOOLS,
    CHAT_SYNC_TOOL_IDS,
    canSync,
    chatSyncConsent,
    chatSyncSettingKey,
    continueCommand,
    isChatSyncTool,
    listToolChats,
    type ChatSyncToolId,
    type ToolChat,
} from '../../../core/chat-sync/chatSync';
import { agentFlowWorkspaceRoot } from './agentFlowCommands';

/**
 * #953: the extension's "Agent chats": the chats of the workspace in the
 * agents' own tools (Claude Code, Codex), for the tools the person synced
 * (`codeXR.agents.chatSync.<tool>`, the IDE's setting names, off by default).
 * The extension hosts no agent, so it reads the list with the Agent Flow
 * readers (the cwd, the first prompt, the timestamps) and never writes into
 * the tools' files; each row continues in the tool, opens the folder in the
 * Code-XR IDE (which, with sync on there, lists the same chat), or shows the
 * session in Agent Flow. The rules are the shared core's.
 */
export const TOGGLE_CHAT_SYNC_COMMAND = 'codeXR.agentChats.toggleSync';
export const CONTINUE_IN_TOOL_COMMAND = 'codeXR.agentChats.continueInTool';
export const OPEN_IN_IDE_COMMAND = 'codeXR.agentChats.openInIde';
export const SHOW_IN_AGENT_FLOW_COMMAND = 'codeXR.agentChats.showInAgentFlow';

const SECTION = 'codeXR';

/** Whether the person synced the tool's chats with Code-XR. */
export function chatSyncEnabled(tool: ChatSyncToolId): boolean {
    return canSync(tool) && vscode.workspace.getConfiguration(SECTION).get<boolean>(chatSyncSettingKey(tool)) === true;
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

/** Turns sync with a tool on (after the person confirms what it does) or off. */
export async function toggleChatSync(arg?: unknown): Promise<void> {
    const tool = isChatSyncTool(arg) ? arg : undefined;
    if (!tool || !canSync(tool)) {
        if (tool) {
            void vscode.window.showInformationMessage(CHAT_SYNC_TOOLS[tool].why);
        }
        return;
    }
    const on = !chatSyncEnabled(tool);
    const name = CHAT_SYNC_TOOLS[tool].name;
    if (on) {
        const go = await vscode.window.showInformationMessage(`Sync the chats of this folder with ${name}?`, { modal: true, detail: chatSyncConsent(tool) }, 'Turn on sync');
        if (go !== 'Turn on sync') {
            return;
        }
    }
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
        void vscode.window.showInformationMessage('No synced chats in this folder. Turn on Sync chats with Claude Code or Codex under AI AGENTS > Agent chats.');
        return undefined;
    }
    const picked = await vscode.window.showQuickPick(chats.map((chat) => ({ label: chat.title, description: chat.toolName, chat })), { title });
    return picked?.chat;
}

/** Continues the chat in its tool, in an integrated terminal (`claude --resume <id>`, `codex resume <id>`). */
export async function continueInTool(arg?: unknown): Promise<void> {
    const root = agentFlowWorkspaceRoot();
    const chat = chatOf(arg) ?? await pickChat('Continue a chat in its tool');
    if (!chat || !root) {
        return;
    }
    const command = continueCommand(chat.tool, chat.sessionId);
    if (!command) {
        void vscode.window.showInformationMessage(`${chat.toolName} cannot continue a session from the command line.`);
        return;
    }
    const terminal = vscode.window.createTerminal({ name: `${chat.toolName}: ${chat.title}`, cwd: root });
    terminal.show();
    terminal.sendText(command.line);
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
            id: CONTINUE_IN_TOOL_COMMAND,
            module: 'AI_AGENTS',
            description: 'Continue a synced chat in its own tool (claude --resume, codex resume)',
            handler: (arg?: unknown) => continueInTool(arg),
            errorMessage: 'The chat could not be continued in its tool',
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
