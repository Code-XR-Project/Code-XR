import { execFile } from 'node:child_process';
import { BASE_ARGS, DEFAULT_GIT_TIMEOUT_MS, GitCommandError, GitNotFoundError, gitEnvironment } from '@codexr/core/worktrees/worktreeGit';

/**
 * #999: the hardening options (`BASE_ARGS`: no fsmonitor, literal pathspecs,
 * no pager), the environment (`gitEnvironment`: no prompt, no optional locks,
 * no NODE_OPTIONS) and the error classes are the shared core's, the same ones
 * the agent worktrees use, so an `instanceof GitCommandError` sees one class
 * whichever runner threw it.
 */
export { BASE_ARGS, DEFAULT_GIT_TIMEOUT_MS, GitCommandError, GitNotFoundError, gitEnvironment };

/**
 * Runs the `git` CLI (#17): `execFile`, never a shell, so no argument is ever
 * interpreted; a timeout and an output cap on every call. Injected into
 * `GitService` so the service is tested against a real git in a temporary
 * repository and the runner can be swapped for a fake.
 */

export interface GitRunResult {
    readonly stdout: string;
    readonly stderr: string;
    readonly exitCode: number;
}

export type GitRunner = (cwd: string, args: readonly string[], options?: GitRunOptions) => Promise<GitRunResult>;

export interface GitRunOptions {
    /** Exit codes that are not failures (`git diff --no-index` exits 1 when files differ). */
    readonly okExitCodes?: readonly number[] | undefined;
    readonly timeoutMs?: number | undefined;
    /** Written to git's standard input (`blame --contents -`); stdin is closed either way. */
    readonly input?: string | undefined;
    /** #284: aborting it kills git and rejects with `GitCancelledError` (a remote operation's Cancel). */
    readonly signal?: AbortSignal | undefined;
    /** #284: variables added to `gitEnvironment` (the remote operations' `REMOTE_GIT_ENV`). */
    readonly env?: Readonly<Record<string, string>> | undefined;
    /**
     * #284: false leaves `--literal-pathspecs` out, for a command given no
     * pathspec that runs one internally: `stash --include-untracked` cleans
     * with the pathspec `:/`, which literally matches nothing, so the
     * untracked files would be saved but stay in the work tree.
     */
    readonly literalPathspecs?: false | undefined;
}

/** #284: thrown when a run was cancelled through its `signal`. */
export class GitCancelledError extends Error {
    constructor(args: readonly string[]) {
        super(`git ${args[0] ?? ''} was cancelled.`);
        this.name = 'GitCancelledError';
    }
}

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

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

export const runGit: GitRunner = (cwd, args, options = {}) => new Promise((resolve, reject) => {
    const base = options.literalPathspecs === false ? BASE_ARGS.filter((arg) => arg !== '--literal-pathspecs') : BASE_ARGS;
    const fullArgs = [...base, ...args];
    const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
    if (options.signal?.aborted) {
        reject(new GitCancelledError(args));
        return;
    }
    const child = execFile('git', fullArgs, {
        cwd,
        env: { ...gitEnvironment(process.env), ...options.env },
        timeout: timeoutMs,
        ...(options.signal ? { signal: options.signal } : {}),
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        encoding: 'utf8',
    }, (error, stdout, stderr) => {
        if (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT') {
                reject(new GitNotFoundError());
                return;
            }
            if (options.signal?.aborted) {
                reject(new GitCancelledError(args));
                return;
            }
            const exitCode = typeof code === 'number' ? code : -1;
            if ((options.okExitCodes ?? []).includes(exitCode)) {
                resolve({ stdout, stderr, exitCode });
                return;
            }
            if ((error as { killed?: boolean }).killed) {
                reject(new GitCommandError(args, exitCode, `git ${args[0] ?? ''} timed out after ${timeoutMs / 1000} s.`));
                return;
            }
            reject(new GitCommandError(args, exitCode, stderr));
            return;
        }
        resolve({ stdout, stderr, exitCode: 0 });
    });
    // A closed stdin keeps a git that unexpectedly reads it from waiting for the timeout.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(options.input ?? '');
});
