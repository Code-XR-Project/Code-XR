import * as path from 'path';
import { GitCommandError, type GitRunOptions, type GitRunResult } from '../common/gitCli';
import { runWorktreeGit } from './worktreeGit';
import { parseNulList, parsePorcelain } from './worktreeModel';
import { exists } from './worktreeFiles';
import { WorktreeError, type MergeOptions, type WorktreeInfo } from './worktreeTypes';

/**
 * Merging an agent branch into the project's branch (#277, shared core since
 * #999): the checks that refuse before anything changes, and the merge that
 * is undone on any failure. worktreeManager.mergeIntoCurrent runs them under
 * the repository lock.
 */

/** Hooks and checks can take time on the final merge. */
export const MERGE_TIMEOUT_MS = 120_000;

function git(cwd: string, args: readonly string[], options: GitRunOptions = {}): Promise<GitRunResult> {
    return runWorktreeGit(cwd, args, options);
}

export function statusArgs(): string[] {
    return ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'];
}

export async function mainTreeStatus(root: string): Promise<ReturnType<typeof parsePorcelain>> {
    return parsePorcelain((await git(root, statusArgs())).stdout);
}

/** Refuses, before touching anything, staged changes, overlapping uncommitted edits and a predicted conflict. */
export async function assertMergeable(root: string, branchRef: string, branch: string, into: string): Promise<void> {
    const branchFiles = new Set(parseNulList((await git(root, ['diff', '--name-only', '-z', '--no-renames', `HEAD...${branchRef}`, '--'])).stdout));
    const mainStatus = await mainTreeStatus(root);
    const staged = mainStatus.filter((entry) => entry.staged).map((entry) => entry.path);
    if (staged.length > 0) {
        throw new WorktreeError('staged-changes', 'The project has staged changes. Commit or unstage them before merging an agent\'s work.', staged);
    }
    const overlap = mainStatus.map((entry) => entry.path).filter((file) => branchFiles.has(file));
    if (overlap.length > 0) {
        throw new WorktreeError(
            'dirty-overlap',
            'The project has uncommitted changes to files the agent also changed. Commit, stash or discard them before merging.',
            overlap,
        );
    }
    const predicted = await predictConflicts(root, branchRef);
    if (predicted && predicted.length > 0) {
        throw new WorktreeError('conflicts', `Merging ${branch} into ${into} would conflict. Nothing was changed.`, predicted);
    }
}

/** The merge itself (`--no-ff`, or a squash and one commit); undone on any failure. */
export async function runMerge(root: string, branchRef: string, info: WorktreeInfo, into: string, options: MergeOptions): Promise<void> {
    if (options.strategy === 'merge') {
        const message = options.message?.trim() || `Merge branch '${info.branch}'`;
        try {
            await git(root, ['merge', '--no-ff', '--no-edit', '-m', message, branchRef], { timeoutMs: MERGE_TIMEOUT_MS });
        } catch (error) {
            const conflicted = await conflictedFiles(root);
            await git(root, ['merge', '--abort'], { okExitCodes: [128] }).catch(() => git(root, ['reset', '--merge']));
            throw mergeFailure(error, conflicted, info.branch, into);
        }
    } else {
        const message = options.message?.trim() || `Squashed changes from ${info.branch}`;
        try {
            await git(root, ['merge', '--squash', branchRef], { timeoutMs: MERGE_TIMEOUT_MS });
        } catch (error) {
            const conflicted = await conflictedFiles(root);
            await git(root, ['reset', '--merge']);
            throw mergeFailure(error, conflicted, info.branch, into);
        }
        try {
            await git(root, ['commit', '-q', '-m', message], { timeoutMs: MERGE_TIMEOUT_MS });
        } catch (error) {
            await git(root, ['reset', '--merge']);
            throw mergeFailure(error, [], info.branch, into);
        }
    }
}

export async function assertNoOperationInProgress(root: string): Promise<void> {
    for (const ref of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
        if ((await git(root, ['rev-parse', '--verify', '-q', ref], { okExitCodes: [1] })).exitCode === 0) {
            throw new WorktreeError('operation-in-progress', 'The project has a merge, cherry-pick or revert in progress. Finish or abort it first.');
        }
    }
    for (const dir of ['rebase-merge', 'rebase-apply']) {
        const gitPath = (await git(root, ['rev-parse', '--git-path', dir])).stdout.trim();
        if (gitPath && await exists(path.resolve(root, gitPath))) {
            throw new WorktreeError('operation-in-progress', 'The project has a rebase in progress. Finish or abort it first.');
        }
    }
}

/**
 * Conflicted paths of merging `branchRef` into HEAD, computed without touching
 * the index or the work tree (`merge-tree --write-tree`, git 2.38+); null when
 * this git cannot tell, and the real merge is then the check.
 */
async function predictConflicts(root: string, branchRef: string): Promise<string[] | null> {
    try {
        const result = await git(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', 'HEAD', branchRef], { okExitCodes: [1] });
        if (result.exitCode === 0) {
            return [];
        }
        const fields = result.stdout.split('\0');
        const files: string[] = [];
        for (const field of fields.slice(1)) {
            if (field === '') {
                break;
            }
            files.push(field);
        }
        return [...new Set(files)];
    } catch (error) {
        if (error instanceof GitCommandError) {
            return null;
        }
        throw error;
    }
}

async function conflictedFiles(root: string): Promise<string[]> {
    const result = await git(root, ['diff', '--name-only', '-z', '--diff-filter=U'], { okExitCodes: [1, 128] }).catch(() => null);
    return result ? [...new Set(parseNulList(result.stdout))] : [];
}

function mergeFailure(error: unknown, conflicted: readonly string[], branch: string, into: string): WorktreeError {
    if (conflicted.length > 0) {
        return new WorktreeError('conflicts', `Merging ${branch} into ${into} conflicted; the merge was aborted.`, conflicted);
    }
    const detail = error instanceof Error ? error.message : String(error);
    return new WorktreeError('merge-failed', `Merging ${branch} into ${into} failed and was undone: ${detail}`);
}
