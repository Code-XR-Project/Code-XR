import * as childProcess from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { REVIEW_FILE_NAME } from '../../../core/agent-review/reviewGuidelines';
import { coversDescription, parseNameList, reviewGuidelineTargets, type ReviewGuidelineFolder, type ReviewGuidelineTarget } from '../services/reviewGuidelineTargets';

/**
 * #590 (D6): "Code-XR: Open Review Guidelines for Changed Files". The Git
 * working tree changes of each workspace folder (from VS Code's built-in Git
 * extension, else `git diff --name-only HEAD` plus the untracked files), the
 * REVIEW.md files of the workspace, and the shared core's rule (the nearest
 * REVIEW.md of each changed file, the same as the Code-XR IDE's Changes
 * review). One applicable file opens directly; several are offered in a
 * QuickPick. Nothing is sent anywhere.
 */

export const OPEN_REVIEW_GUIDELINES_COMMAND = 'codeXR.agents.openReviewGuidelines';

/** The parts of the built-in Git extension's API (version 1) this command reads. */
interface GitChange {
    readonly uri: vscode.Uri;
}
interface GitRepository {
    readonly rootUri: vscode.Uri;
    readonly state: {
        readonly workingTreeChanges: readonly GitChange[];
        readonly indexChanges: readonly GitChange[];
        readonly untrackedChanges?: readonly GitChange[];
    };
}
interface GitApi {
    readonly repositories: readonly GitRepository[];
}
interface GitExtensionExports {
    getAPI(version: 1): GitApi;
}

const EXCLUDE = '**/{node_modules,.git,dist,out}/**';
const MAX_REVIEW_FILES = 500;

async function gitApi(): Promise<GitApi | null> {
    const extension = vscode.extensions.getExtension<GitExtensionExports>('vscode.git');
    if (!extension) {
        return null;
    }
    try {
        const exports = extension.isActive ? extension.exports : await extension.activate();
        return exports?.getAPI(1) ?? null;
    } catch {
        return null;
    }
}

/** Names come back as they are: Git's default quotes the ones that are not plain ASCII. */
function runGit(root: string, args: readonly string[]): Promise<string> {
    return new Promise((resolve) => {
        childProcess.execFile('git', ['-C', root, '-c', 'core.quotepath=false', ...args], { maxBuffer: 16 * 1024 * 1024, timeout: 15_000, windowsHide: true },
            (error, stdout) => resolve(error ? '' : String(stdout)));
    });
}

/** The absolute paths of the files changed in a folder's working tree (staged, unstaged and untracked). */
async function changedFiles(folder: vscode.WorkspaceFolder, api: GitApi | null): Promise<string[]> {
    const root = folder.uri.fsPath;
    const repositories = api?.repositories ?? [];
    const inFolder = repositories.filter((repository) => {
        const inside = (from: string, to: string): boolean => {
            const relative = path.relative(from, to);
            return !relative.startsWith('..') && !path.isAbsolute(relative);
        };
        // The repository is in the folder, or the folder is in the repository.
        return inside(root, repository.rootUri.fsPath) || inside(repository.rootUri.fsPath, root);
    });
    if (inFolder.length > 0) {
        const files = new Set<string>();
        for (const repository of inFolder) {
            const { workingTreeChanges, indexChanges, untrackedChanges } = repository.state;
            for (const change of [...workingTreeChanges, ...indexChanges, ...(untrackedChanges ?? [])]) {
                files.add(change.uri.fsPath);
            }
        }
        return [...files];
    }
    const [tracked, untracked] = await Promise.all([
        runGit(root, ['diff', '--name-only', 'HEAD', '--']),
        runGit(root, ['ls-files', '--others', '--exclude-standard']),
    ]);
    // `git diff --name-only` names files from the repository's top level; `ls-files` from the current folder.
    const top = parseNameList(await runGit(root, ['rev-parse', '--show-toplevel']))[0] ?? root;
    return [
        ...parseNameList(tracked).map((name) => path.join(top, name)),
        ...parseNameList(untracked).map((name) => path.join(root, name)),
    ];
}

async function collectFolders(): Promise<ReviewGuidelineFolder[]> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
        return [];
    }
    const api = await gitApi();
    const reviewUris = await vscode.workspace.findFiles(`**/${REVIEW_FILE_NAME}`, EXCLUDE, MAX_REVIEW_FILES);
    return Promise.all(folders.map(async (folder) => ({
        name: folder.name,
        root: folder.uri.fsPath,
        changedFiles: await changedFiles(folder, api),
        reviewFiles: reviewUris.filter((uri) => vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() === folder.uri.toString()).map((uri) => uri.fsPath),
    })));
}

async function openTarget(target: ReviewGuidelineTarget): Promise<void> {
    const uri = vscode.Uri.file(path.join(target.folder.root, ...target.guideline.path.split('/')));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false });
}

export async function openReviewGuidelines(): Promise<void> {
    if (!vscode.workspace.workspaceFolders?.length) {
        void vscode.window.showInformationMessage('Open a folder to find the review guidelines (REVIEW.md) for its changed files.');
        return;
    }
    const folders = await collectFolders();
    if (folders.every((folder) => folder.changedFiles.length === 0)) {
        void vscode.window.showInformationMessage('No changed files in the Git working tree, so no review guidelines apply.');
        return;
    }
    const targets = reviewGuidelineTargets(folders);
    if (targets.length === 0) {
        void vscode.window.showInformationMessage(`No ${REVIEW_FILE_NAME} applies to the changed files. Add one at the project root or in a folder to give reviews the team's rules.`);
        return;
    }
    if (targets.length === 1 && targets[0]) {
        await openTarget(targets[0]);
        return;
    }
    const multiRoot = folders.length > 1;
    const picked = await vscode.window.showQuickPick(
        targets.map((target) => ({
            label: target.guideline.path,
            description: multiRoot ? `${target.folder.name}, ${coversDescription(target.guideline)}` : coversDescription(target.guideline),
            detail: target.guideline.covers.slice(0, 5).join(', ') + (target.guideline.covers.length > 5 ? ', ...' : ''),
            target,
        })),
        { title: 'Review guidelines for the changed files', placeHolder: 'Nearest first: pick a REVIEW.md to open' },
    );
    if (picked) {
        await openTarget(picked.target);
    }
}

export function getReviewGuidelinesCommandRegistrations(): ExtensionCommandRegistration[] {
    return [
        {
            id: OPEN_REVIEW_GUIDELINES_COMMAND,
            module: 'AI_AGENTS',
            description: 'Open the REVIEW.md guidelines that apply to the Git working tree changes (nearest per changed file)',
            handler: () => openReviewGuidelines(),
            errorMessage: 'The review guidelines could not be opened',
        },
    ];
}
