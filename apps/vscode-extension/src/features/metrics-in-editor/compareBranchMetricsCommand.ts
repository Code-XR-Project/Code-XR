import * as vscode from 'vscode';
import { execFile } from 'child_process';
import { ExecutePython } from '../../core/analysis/python/executePython';
import { branchReportMarkdown } from '../../core/metrics/branchMetricsDelta';
import { isSupportedExtension } from '../../core/analysis/languages/supportedLanguages';
import { compareBranchMetrics, listCompareBases, sourcePathCheck, type BranchCompareRequest, type GitTextRunner } from '../../core/metrics/branchMetricsCompare';
import { ExtensionCommandRegistration } from '../../platform/commands/commandRegistry';

/**
 * #946 (M6): "Code-XR: Compare Branch Metrics Against...". Asks for the base
 * (the last commit, or a branch, the repository's default branch first), then
 * shows the same per-file table as the Code-XR IDE's Changes view: every file
 * changed since that base (the merge base for a branch), and for each source
 * file the change in complexity, lines of code and functions, with a total.
 * The comparison is the shared core's (core/metrics/branchMetricsCompare);
 * this file only runs git and the backend for it and opens the Markdown.
 */

export const COMPARE_BRANCH_METRICS_COMMAND = 'codeXR.metrics.compareBranch';

interface BaseItem extends vscode.QuickPickItem {
    readonly request?: BranchCompareRequest;
}

function gitIn(cwd: string): GitTextRunner {
    return (args) => new Promise((resolve, reject) => {
        execFile('git', [...args], { cwd, maxBuffer: 64 * 1024 * 1024, timeout: 60_000, windowsHide: true }, (error, stdout, stderr) => {
            if (error) {
                reject(new Error(String(stderr || error.message).trim()));
                return;
            }
            resolve(stdout);
        });
    });
}

async function pickFolder(): Promise<vscode.WorkspaceFolder | undefined> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length <= 1) {
        return folders[0];
    }
    return vscode.window.showWorkspaceFolderPick({ placeHolder: 'The folder to compare' });
}

/** The quick pick's entries: the last commit, then the branches, the default one first. */
export function baseItems(bases: { readonly branches: readonly string[]; readonly current: string | null; readonly defaultBase: string | null }): BaseItem[] {
    const others = bases.branches.filter((branch) => branch !== bases.current && branch !== bases.defaultBase);
    const branches = bases.defaultBase ? [bases.defaultBase, ...others] : others;
    return [
        { label: '$(git-commit) Last commit', description: 'Uncommitted changes since HEAD', request: { mode: 'commit' } },
        ...(branches.length > 0 ? [{ label: 'Branches', kind: vscode.QuickPickItemKind.Separator }] : []),
        ...branches.map((branch): BaseItem => ({
            label: `$(git-branch) ${branch}`,
            ...(branch === bases.defaultBase ? { description: 'default branch' } : {}),
            detail: 'Every change since the merge base with this branch',
            request: { mode: 'branch', ref: branch },
        })),
    ];
}

export async function compareBranchMetricsCommand(context: vscode.ExtensionContext): Promise<void> {
    const folder = await pickFolder();
    if (!folder) {
        void vscode.window.showInformationMessage('Open a folder under Git to compare its branch metrics.');
        return;
    }
    const root = folder.uri.fsPath;
    const git = gitIn(root);
    let bases;
    try {
        bases = await listCompareBases(git);
    } catch {
        void vscode.window.showWarningMessage(`${folder.name} is not a Git repository: there is nothing to compare against.`);
        return;
    }
    const picked = await vscode.window.showQuickPick(baseItems(bases), {
        title: `Compare ${bases.current ?? 'HEAD'} metrics against...`,
        placeHolder: 'The base: complexity, lines of code and functions of every changed file are compared with it',
        matchOnDescription: true,
    });
    if (!picked?.request) {
        return;
    }
    const request = picked.request;
    const python = new ExecutePython(context);
    const report = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Code-XR: comparing branch metrics…', cancellable: false },
        () => compareBranchMetrics(request, { git, root, isSource: sourcePathCheck(isSupportedExtension), run: (target, files) => python.executeFunctionMetricsForFiles(target, files) }),
    );
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: branchReportMarkdown(report, folder.name) });
    await vscode.commands.executeCommand('markdown.showPreview', document.uri);
}

export function getCompareBranchCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    return [{
        id: COMPARE_BRANCH_METRICS_COMMAND,
        module: 'ANALYSIS',
        description: 'Compare the metrics of the changed files against the last commit or a branch',
        handler: () => compareBranchMetricsCommand(context),
        errorMessage: 'The branch metrics could not be compared',
    }];
}
