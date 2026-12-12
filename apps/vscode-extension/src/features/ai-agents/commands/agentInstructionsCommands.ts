import * as vscode from 'vscode';
import { readInstructionFiles } from '../../../core/agent-context/instructionFilesFs';
import { estimateText, oversizeReason, readersText, type InstructionFile, type InstructionFilesReport } from '../../../core/agent-context/instructionFiles';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';

/**
 * #944 (M3): "Code-XR: Show Agent Context Files". The instruction files a
 * coding agent started in the workspace folder loads on its own (CLAUDE.md,
 * AGENTS.md, GEMINI.md, `.claude/rules`, `.cursor/rules`, and the CLAUDE.md /
 * AGENTS.md of the folders above it up to the repository root), each with
 * its estimated size and a flag past 5,000 estimated tokens, in a quick pick
 * that opens the file. Discovery and the estimate are the shared core's
 * (core/agent-context/instructionFiles), the same the Code-XR IDE shows
 * behind a chat's context meter.
 */

export const SHOW_AGENT_CONTEXT_FILES_COMMAND = 'codeXR.agents.showContextFiles';

interface FilePickItem extends vscode.QuickPickItem {
    readonly file?: InstructionFile;
}

/** The folder to look from: the active editor's workspace folder, else the first one. */
function targetFolder(): vscode.WorkspaceFolder | undefined {
    const active = vscode.window.activeTextEditor?.document.uri;
    return (active ? vscode.workspace.getWorkspaceFolder(active) : undefined) ?? vscode.workspace.workspaceFolders?.[0];
}

/** The quick pick rows: the folder's files, then the ones above it; an oversize file says why. */
export function contextFilePickItems(report: InstructionFilesReport): FilePickItem[] {
    const row = (file: InstructionFile): FilePickItem => ({
        label: `${file.oversize ? '$(warning)' : '$(file)'} ${file.display}`,
        description: `${estimateText(file.tokens)} · read by ${readersText(file.readBy)}`,
        ...(file.oversize ? { detail: oversizeReason(report.threshold) } : {}),
        file,
    });
    const own = report.files.filter((file) => file.scope === 'folder');
    const above = report.files.filter((file) => file.scope === 'parent');
    return [
        ...(own.length ? [{ label: 'In the agent\'s folder', kind: vscode.QuickPickItemKind.Separator }, ...own.map(row)] : []),
        ...(above.length ? [{ label: 'In the folders above, up to the repository root', kind: vscode.QuickPickItemKind.Separator }, ...above.map(row)] : []),
    ];
}

export async function showAgentContextFiles(): Promise<void> {
    const folder = targetFolder();
    if (!folder || folder.uri.scheme !== 'file') {
        void vscode.window.showInformationMessage('Open a folder to see the instruction files a coding agent loads from it.');
        return;
    }
    const report = await readInstructionFiles(folder.uri.fsPath);
    if (report.files.length === 0) {
        void vscode.window.showInformationMessage(`No agent instruction files in ${folder.name} (CLAUDE.md, AGENTS.md, GEMINI.md, .claude/rules, .cursor/rules) or above it.`);
        return;
    }
    const flagged = report.files.filter((file) => file.oversize).length;
    const picked = await vscode.window.showQuickPick(contextFilePickItems(report), {
        title: `Agent context files: about ${report.totalTokens.toLocaleString('en-US')} tokens in ${report.files.length} file${report.files.length === 1 ? '' : 's'} (estimate)${flagged ? `, ${flagged} over ${report.threshold.toLocaleString('en-US')}` : ''}`,
        placeHolder: 'Estimated as characters / 4, not the agent\'s own count. Pick a file to open it.',
        matchOnDescription: true,
    });
    if (picked?.file) {
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(picked.file.path)), { preview: false });
    }
}

export function getAgentInstructionsCommandRegistrations(): ExtensionCommandRegistration[] {
    return [
        {
            id: SHOW_AGENT_CONTEXT_FILES_COMMAND,
            module: 'AI_AGENTS',
            description: 'List the instruction files a coding agent loads from the workspace folder, with their estimated size',
            handler: () => showAgentContextFiles(),
            errorMessage: 'The agent context files could not be listed',
        },
    ];
}
