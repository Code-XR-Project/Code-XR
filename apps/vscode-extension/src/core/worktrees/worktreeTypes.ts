import type { WorktreeChangeStatus } from './worktreeModel';

/** The records and the error of the agent worktrees (#277, shared core since #999); worktreeManager.ts re-exports them. */

export type WorktreeErrorCode =
    | 'git-missing'
    | 'not-a-repo'
    | 'bare-repo'
    | 'no-commits'
    | 'invalid-argument'
    | 'storage-inside-project'
    | 'already-exists'
    | 'worktree-missing'
    | 'branch-missing'
    | 'branch-changed'
    | 'not-ours'
    | 'detached-head'
    | 'operation-in-progress'
    | 'staged-changes'
    | 'dirty-overlap'
    | 'uncommitted-in-worktree'
    | 'conflicts'
    | 'merge-failed';

/** Every refusal of this module; `files` lists the paths involved (POSIX, repository-relative) when there are any. */
export class WorktreeError extends Error {
    readonly code: WorktreeErrorCode;
    readonly files: readonly string[];
    constructor(code: WorktreeErrorCode, message: string, files: readonly string[] = []) {
        super(message);
        this.name = 'WorktreeError';
        this.code = code;
        this.files = files;
    }
}

export type WorktreeAvailability =
    | { readonly ok: true; readonly repoRoot: string; readonly head: string }
    | { readonly ok: false; readonly reason: 'git-missing' | 'not-a-repo' | 'bare-repo' | 'no-commits'; readonly message: string };

/** Everything needed to act on one agent worktree; the caller keeps it with the chat. */
export interface WorktreeInfo {
    readonly sessionId: string;
    readonly label: string;
    /** Top of the main work tree, where merges land. */
    readonly repoRoot: string;
    /** Top of the agent's worktree. */
    readonly path: string;
    /** Where the agent should run: `path` plus the project's sub-folder inside the repository. */
    readonly cwd: string;
    readonly branch: string;
    /** The commit the branch started from. */
    readonly baseCommit: string;
    /** Milliseconds since the epoch. */
    readonly createdAt: number;
}

export interface CreateWorktreeOptions {
    readonly projectRoot: string;
    /** Directory owned by the host, outside every project (the IDE's `userData/worktrees`, the extension's global storage). */
    readonly storageDir: string;
    readonly sessionId: string;
    /** Human label (the chat title); becomes the branch slug. */
    readonly label: string;
}

export interface CreatedWorktree extends WorktreeInfo {
    /** The main tree had uncommitted changes (tracked or untracked), which the worktree does not have. */
    readonly dirty: boolean;
}

export interface WorktreeFileChange {
    /** Repository-relative, forward slashes. */
    readonly path: string;
    readonly status: WorktreeChangeStatus;
    /** Changed by a commit on the branch. */
    readonly committed: boolean;
    /** Changed in the worktree and not committed yet. */
    readonly uncommitted: boolean;
}

export interface WorktreeStatus {
    readonly exists: boolean;
    readonly files: readonly WorktreeFileChange[];
    /** Commits on the branch since baseCommit. */
    readonly ahead: number;
    /** Commits on the main tree's HEAD that the branch does not have. */
    readonly behind: number;
    readonly hasUncommitted: boolean;
}

export interface CommitResult {
    readonly commit: string;
    readonly fileCount: number;
    /** The fallback identity was used because the repository has none configured. */
    readonly fallbackIdentity: boolean;
}

export type MergeStrategy = 'merge' | 'squash';

export interface MergeOptions {
    readonly strategy: MergeStrategy;
    /** Commit message; defaults to git's own for a merge, and a summary line for a squash. */
    readonly message?: string | undefined;
}

export interface MergeResult {
    readonly strategy: MergeStrategy;
    /** The branch merged into. */
    readonly into: string;
    /** The new HEAD of the main tree; null when there was nothing to merge. */
    readonly commit: string | null;
    readonly nothingToMerge: boolean;
}

export interface RemoveOptions {
    /** Also delete the branch (`branch -D`: a squashed branch never counts as merged). */
    readonly deleteBranch: boolean;
}

export interface RemoveResult {
    readonly removedWorktree: boolean;
    readonly deletedBranch: boolean;
}

export interface ListedWorktree {
    readonly info: WorktreeInfo;
    /** HEAD of the worktree. */
    readonly head: string | null;
    readonly locked: boolean;
    /** Git reports the folder as gone; `removeWorktree` cleans it up. */
    readonly prunable: boolean;
    /** The sidecar was missing: label, cwd and baseCommit were reconstructed. */
    readonly recovered: boolean;
}
