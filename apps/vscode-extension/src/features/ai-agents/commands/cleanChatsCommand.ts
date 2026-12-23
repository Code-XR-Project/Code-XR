import * as path from 'path';
import * as vscode from 'vscode';
import { forgetAgentSessionsInScenes } from '../../../core/agent-flow/agentFlowScenes';
import { chatsOf, deleteClaudeCodeChats, failedClause, failures, keptClause } from '../../../core/agent-flow/claudeCodeChats';
import type { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { agentFlowWorkspaceRoot } from './agentFlowCommands';

/**
 * #1222: "Delete Old Claude Code Chats of This Project", what `/code-xr
 * clean-chats` does in Claude Code. It counts first and asks; a chat that is
 * still running is always kept. The scene's picker deletes one at a time.
 */

export const CLEAN_CHATS_COMMAND = 'codeXR.agentSessions.cleanChats';
const DELETE = 'Delete them';

export async function cleanChats(refresh: () => void): Promise<void> {
    const root = agentFlowWorkspaceRoot();
    if (!root) {
        void vscode.window.showWarningMessage('Open a folder first: Code-XR deletes the Claude Code chats of the workspace folder.');
        return;
    }
    const project = path.basename(root);
    const found = deleteClaudeCodeChats({ root, sessionIds: 'all', dryRun: true });
    if (found.deleted.length === 0) {
        void vscode.window.showInformationMessage(`There is no old Claude Code chat of ${project} to delete.${keptClause(found)}`);
        return;
    }
    const answer = await vscode.window.showWarningMessage(`Delete ${chatsOf(found.deleted.length)} of ${project}?`, {
        modal: true,
        detail: `Claude Code cannot continue them and Agent Flow cannot show them any more. This cannot be undone.${keptClause(found)}`,
    }, DELETE);
    if (answer !== DELETE) {
        return;
    }
    // Only the ones that were counted: a chat that ended while the question was open stays.
    const done = deleteClaudeCodeChats({ root, sessionIds: found.deleted.map((chat) => chat.sessionId) });
    forgetAgentSessionsInScenes(root, done.deleted.map((chat) => `claude-code:${chat.sessionId}`));
    refresh();
    const show = failures(done).length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    void show(`Deleted ${chatsOf(done.deleted.length)} of ${project}.${keptClause(done)}${failedClause(done)}`);
}

export function getCleanChatsCommandRegistrations(refresh: () => void): ExtensionCommandRegistration[] {
    return [{
        id: CLEAN_CHATS_COMMAND,
        module: 'AI_AGENTS',
        description: 'Delete the old Claude Code chats of the workspace folder, asking first',
        handler: () => cleanChats(refresh),
        errorMessage: 'The Claude Code chats could not be deleted',
    }];
}
