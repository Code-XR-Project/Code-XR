import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { claudeConfigDir } from '../../../core/agent-flow/sessionStores';
import {
    AUTO_REMOTE_CONTROL_CONSENT,
    AUTO_REMOTE_CONTROL_QUESTION,
    OPEN_ON_CLAUDE_AI_DETAIL,
    OPEN_ON_CLAUDE_AI_QUESTION,
    remoteControlAtStartupIn,
    withRemoteControlAtStartup,
    TELEPORT_HINT,
    commandLine,
    isLocalSessionId,
    parseCloudSessionRef,
    resumeArgs,
    teleportArgs,
} from '../../../core/claude-sessions/claudeSessionContinuity';
import { agentFlowWorkspaceRoot, describeAge, listWorkspaceAgentSessions } from './agentFlowCommands';

/**
 * #431: one Claude Code session everywhere, in the VS Code extension. The
 * extension does not host chats itself, so it hands a Claude Code session of
 * the workspace to the Claude CLI in an integrated terminal: from claude.ai
 * into the folder (teleport), and from the folder to claude.ai and the Claude
 * mobile app (resume with Remote Control). The rules are the shared core's;
 * this is only the VS Code adapter. Nothing runs without the person's
 * confirmation, and the CLI is the person's own `claude`.
 */
export const IMPORT_FROM_WEB_COMMAND = 'codeXR.claudeSessions.importFromWeb';
export const CONTINUE_ON_CLAUDE_AI_COMMAND = 'codeXR.claudeSessions.continueOnClaudeAi';
export const CONTINUE_IN_TERMINAL_COMMAND = 'codeXR.claudeSessions.continueInTerminal';
export const TOGGLE_AUTO_REMOTE_CONTROL_COMMAND = 'codeXR.claudeSessions.toggleAutoRemoteControl';

/**
 * #456: Claude Code's user settings file. Its `remoteControlAtStartup` is the
 * single source of truth for "every Claude Code session continues on
 * claude.ai": the extension does not host chats, so it turns Claude Code's own
 * switch on or off rather than keeping a setting of its own.
 */
export function claudeSettingsFile(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
    return path.join(claudeConfigDir({ env, home }), 'settings.json');
}

function readClaudeSettings(file: string): string | null {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return null;
    }
}

/** Whether every Claude Code session starts with Remote Control (Claude Code's own setting). */
export function autoRemoteControlEnabled(file = claudeSettingsFile()): boolean {
    return remoteControlAtStartupIn(readClaudeSettings(file));
}

/** Writes Claude Code's `remoteControlAtStartup` (on or removed), keeping every other setting. */
function writeAutoRemoteControl(on: boolean, file = claudeSettingsFile()): void {
    const next = withRemoteControlAtStartup(readClaudeSettings(file), on);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next, 'utf8');
    void vscode.commands.executeCommand('codeXR.modularTree.refresh');
}

/** Turns Claude Code's `remoteControlAtStartup` on (after consent) or off, keeping every other setting. */
export async function toggleAutoRemoteControl(file = claudeSettingsFile()): Promise<void> {
    const on = !autoRemoteControlEnabled(file);
    if (on) {
        const go = await vscode.window.showWarningMessage(
            AUTO_REMOTE_CONTROL_QUESTION,
            { modal: true, detail: `${AUTO_REMOTE_CONTROL_CONSENT}\n\nCode-XR turns on Claude Code's own "remoteControlAtStartup" in ${file}, so it applies to every Claude Code session: in this editor, the terminal, Claude Desktop and the Code-XR IDE.` },
            'Turn on',
        );
        if (go !== 'Turn on') {
            return;
        }
    }
    writeAutoRemoteControl(on, file);
    void vscode.window.showInformationMessage(on
        ? 'Claude Code sessions now start with Remote Control: open them from claude.ai/code or the Claude mobile app. Sessions already running pick it up when they start again.'
        : 'Claude Code sessions no longer start with Remote Control.');
}

const CLAUDE_SOURCE_PREFIX = 'claude-code:';

/** The local session id of an Agent Flow source id (`claude-code:<uuid>`), or null. */
export function claudeSessionIdOf(sourceId: string): string | null {
    if (!sourceId.startsWith(CLAUDE_SOURCE_PREFIX)) {
        return null;
    }
    const id = sourceId.slice(CLAUDE_SOURCE_PREFIX.length);
    return isLocalSessionId(id) ? id : null;
}

function runInTerminal(name: string, cwd: string, args: readonly string[]): void {
    const terminal = vscode.window.createTerminal({ name, cwd });
    terminal.show();
    terminal.sendText(commandLine(args));
}

/** The workspace's Claude Code sessions, newest first, as `{ id, label, age }`. */
function workspaceClaudeSessions(): { id: string; label: string; age: string }[] {
    const now = Date.now();
    return listWorkspaceAgentSessions()
        .map((session) => ({ session, id: claudeSessionIdOf(session.id) }))
        .filter((entry): entry is { session: typeof entry.session; id: string } => entry.id !== null)
        .map(({ session, id }) => ({ id, label: session.label, age: describeAge(session.updatedAt, now) }));
}

async function pickClaudeSession(title: string): Promise<string | undefined> {
    const sessions = workspaceClaudeSessions();
    if (sessions.length === 0) {
        void vscode.window.showInformationMessage('This workspace has no Claude Code session yet. Run Claude Code in this folder first.');
        return undefined;
    }
    const picked = await vscode.window.showQuickPick(
        sessions.map((session) => ({ label: session.label, description: session.age, id: session.id })),
        { title, placeHolder: 'Pick the Claude Code session' },
    );
    return picked?.id;
}

function requireRoot(): string | undefined {
    const root = agentFlowWorkspaceRoot();
    if (!root) {
        void vscode.window.showWarningMessage('Open a folder first: Claude Code sessions belong to a folder.');
    }
    return root;
}

/** Brings a claude.ai/code session into the workspace folder with `claude --teleport`. */
export async function importFromWeb(input?: string): Promise<void> {
    const root = requireRoot();
    if (!root) {
        return;
    }
    const value = input ?? await vscode.window.showInputBox({
        title: 'Import a Claude Code chat from claude.ai',
        prompt: 'Paste the claude.ai/code session link or its id (session_...).',
        placeHolder: 'https://claude.ai/code/session_...',
        ignoreFocusOut: true,
        validateInput: (text) => (text.trim() === '' || parseCloudSessionRef(text) ? undefined : 'That is not a claude.ai/code session link or id.'),
    });
    if (!value) {
        return;
    }
    const cloudId = parseCloudSessionRef(value);
    if (!cloudId) {
        void vscode.window.showWarningMessage('That is not a claude.ai/code session link or id.');
        return;
    }
    const go = await vscode.window.showInformationMessage(
        'Import this chat from claude.ai?',
        { modal: true, detail: `${TELEPORT_HINT}\n\nCode-XR will run in a terminal: ${commandLine(teleportArgs(cloudId))}` },
        'Import',
    );
    if (go !== 'Import') {
        return;
    }
    runInTerminal('Claude Code: import from claude.ai', root, teleportArgs(cloudId));
}

/** Continues a local session in a terminal with Remote Control, so claude.ai and the mobile app reach it. */
export async function continueOnClaudeAi(arg?: unknown): Promise<void> {
    const root = requireRoot();
    if (!root) {
        return;
    }
    const id = sessionIdFromArgument(arg) ?? await pickClaudeSession('Continue a Claude Code chat on claude.ai');
    if (!id) {
        return;
    }
    // #986: one question, the first time; "Every chat" turns on Claude Code's own remoteControlAtStartup.
    if (!autoRemoteControlEnabled()) {
        const go = await vscode.window.showWarningMessage(
            OPEN_ON_CLAUDE_AI_QUESTION,
            { modal: true, detail: `${OPEN_ON_CLAUDE_AI_DETAIL}\n\nA terminal runs: ${commandLine(resumeArgs(id, { remoteControl: true }))}. Close the chat anywhere else first, so only one process writes it.` },
            'This chat',
            'Every chat',
        );
        if (go !== 'This chat' && go !== 'Every chat') {
            return;
        }
        if (go === 'Every chat') {
            writeAutoRemoteControl(true);
        }
    }
    runInTerminal('Claude Code: shared on claude.ai', root, resumeArgs(id, { remoteControl: true }));
}

/** Continues a local session in a terminal (`claude --resume`). */
export async function continueInTerminal(arg?: unknown): Promise<void> {
    const root = requireRoot();
    if (!root) {
        return;
    }
    const id = sessionIdFromArgument(arg) ?? await pickClaudeSession('Continue a Claude Code chat in the terminal');
    if (!id) {
        return;
    }
    runInTerminal('Claude Code', root, resumeArgs(id));
}

/** The session id a tree row passes (the row itself, or an Agent Flow source id). */
function sessionIdFromArgument(arg: unknown): string | null {
    if (typeof arg === 'string') {
        return claudeSessionIdOf(arg) ?? (isLocalSessionId(arg) ? arg : null);
    }
    const sourceId = arg && typeof arg === 'object' ? (arg as { command?: { arguments?: unknown[] } }).command?.arguments?.[0] : undefined;
    return typeof sourceId === 'string' ? claudeSessionIdOf(sourceId) : null;
}

export function getClaudeSessionCommandRegistrations(): ExtensionCommandRegistration[] {
    return [
        {
            id: IMPORT_FROM_WEB_COMMAND,
            module: 'AI_AGENTS',
            description: 'Bring a claude.ai/code session into the workspace folder (claude --teleport)',
            handler: (input?: unknown) => importFromWeb(typeof input === 'string' ? input : undefined),
            errorMessage: 'The chat could not be imported from claude.ai',
        },
        {
            id: CONTINUE_ON_CLAUDE_AI_COMMAND,
            module: 'AI_AGENTS',
            description: 'Continue a Claude Code session of the workspace from claude.ai and the mobile app (Remote Control)',
            handler: (arg?: unknown) => continueOnClaudeAi(arg),
            errorMessage: 'The chat could not be shared with claude.ai',
        },
        {
            id: TOGGLE_AUTO_REMOTE_CONTROL_COMMAND,
            module: 'AI_AGENTS',
            description: 'Turn Claude Code\'s Remote Control at startup on or off, so every session continues on claude.ai automatically',
            handler: () => toggleAutoRemoteControl(),
            errorMessage: 'Remote Control at startup could not be changed',
        },
        {
            id: CONTINUE_IN_TERMINAL_COMMAND,
            module: 'AI_AGENTS',
            description: 'Continue a Claude Code session of the workspace in a terminal (claude --resume)',
            handler: (arg?: unknown) => continueInTerminal(arg),
            errorMessage: 'The chat could not be continued in the terminal',
        },
    ];
}
