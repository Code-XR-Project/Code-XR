/**
 * The `git` runner of the IDE (#17) is the core's (core/common/gitCli.ts), so
 * an `instanceof GitCommandError` sees one class whichever host threw it. It
 * is injected into `GitService`, which is tested against a real git in a
 * temporary repository or a fake runner.
 */
export { GitCancelledError, GitCommandError, gitEnvironment, GitNotFoundError, runGit, type GitRunner, type GitRunOptions } from '@codexr/core/common/gitCli';

/**
 * #284: what push, pull and fetch add. Credentials come from git's own
 * helpers and SSH agent only: no prompt in a terminal (`GIT_TERMINAL_PROMPT`)
 * nor in Git Credential Manager's window (`GCM_INTERACTIVE`), so a missing
 * credential fails at once with git's message instead of waiting for input
 * nobody can give.
 */
export const REMOTE_GIT_ENV: Readonly<Record<string, string>> = {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
};
