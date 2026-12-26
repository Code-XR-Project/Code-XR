import { runGit, type GitRunOptions, type GitRunResult } from '../common/gitCli';

/**
 * Git for the agent worktrees (AF12, #277; shared core since #999). A worktree
 * is a second work tree of one repository, so an inherited `GIT_DIR`,
 * `GIT_WORK_TREE` or `GIT_INDEX_FILE` (set when a host is launched from a git
 * hook, for example) would point every call at the wrong one: no `GIT_*`
 * variable reaches it.
 */
export function runWorktreeGit(cwd: string, args: readonly string[], options: GitRunOptions = {}): Promise<GitRunResult> {
    return runGit(cwd, args, { ...options, ownRepositoryOnly: true });
}
