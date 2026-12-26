import { execFile } from 'child_process';

/**
 * The one way Code-XR runs the `git` command and waits for its text (#1245):
 * the agent worktrees, the IDE's Source Control and the extension's own
 * features. `execFile`, never a shell; hardening options on every call
 * (`BASE_ARGS`); an environment where no prompt can block it
 * (`gitEnvironment`); a timeout, an output cap and a closed stdin.
 *
 * Runners apart, on purpose: the history reader (offline environment and
 * streams, core/history), and the ones with a repository of their own and
 * binary output (the IDE's checkpoints, the kit's turn snapshots).
 */

/** Thrown when no `git` executable is on PATH. */
export class GitNotFoundError extends Error {
    constructor() {
        super('Git was not found on PATH.');
        this.name = 'GitNotFoundError';
    }
}

/** Thrown when git exits with a failure; `message` is git's own explanation. */
export class GitCommandError extends Error {
    readonly exitCode: number;
    readonly stderr: string;
    constructor(args: readonly string[], exitCode: number, stderr: string) {
        super(stderr.trim() || `git ${args[0] ?? ''} failed (exit code ${exitCode}).`);
        this.name = 'GitCommandError';
        this.exitCode = exitCode;
        this.stderr = stderr;
    }
}

/** #284: thrown when a run was cancelled through its `signal`. */
export class GitCancelledError extends Error {
    constructor(args: readonly string[]) {
        super(`git ${args[0] ?? ''} was cancelled.`);
        this.name = 'GitCancelledError';
    }
}

export const DEFAULT_GIT_TIMEOUT_MS = 30_000;

/**
 * Options every call carries. They keep a repository from running commands
 * of its own choosing through what Code-XR runs on its own: `core.fsmonitor`
 * and `diff.external`/textconv drivers are commands named in the repository's
 * config.
 */
export const BASE_ARGS: readonly string[] = [
    '-c', 'core.quotepath=false',
    '-c', 'core.fsmonitor=false',
    '-c', 'color.ui=false',
    '--literal-pathspecs',
    '--no-pager',
];

/** The environment git runs with: no prompt can block it, and status takes no optional locks. */
export function gitEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...base };
    // A host's Node options must not reach a child process.
    delete env['NODE_OPTIONS'];
    env['GIT_TERMINAL_PROMPT'] = '0';
    env['GIT_OPTIONAL_LOCKS'] = '0';
    return env;
}

export interface GitRunResult {
    readonly stdout: string;
    readonly stderr: string;
    readonly exitCode: number;
}

export interface GitRunOptions {
    /** `-c key=value` pairs placed before the subcommand, for this call only. */
    readonly config?: readonly string[] | undefined;
    /** Exit codes that are not failures (`git diff --no-index` exits 1 when files differ). */
    readonly okExitCodes?: readonly number[] | undefined;
    readonly timeoutMs?: number | undefined;
    readonly maxOutputBytes?: number | undefined;
    /** Written to git's standard input (`blame --contents -`); stdin is closed either way. */
    readonly input?: string | Uint8Array | undefined;
    /** Reads git's output when it is a file's content, whose encoding git does not know; UTF-8 without it. */
    readonly decode?: ((bytes: Uint8Array) => string) | undefined;
    /** #284: aborting it kills git and rejects with `GitCancelledError` (a remote operation's Cancel). */
    readonly signal?: AbortSignal | undefined;
    /** #284: variables added to the environment (the remote operations' `REMOTE_GIT_ENV`). */
    readonly env?: Readonly<Record<string, string>> | undefined;
    /** True leaves out every `GIT_*` variable the host was started with (`cleanGitEnvironment`). */
    readonly ownRepositoryOnly?: boolean | undefined;
    /**
     * #284: false leaves `--literal-pathspecs` out, for a command given no
     * pathspec that runs one internally: `stash --include-untracked` cleans
     * with the pathspec `:/`, which literally matches nothing, so the
     * untracked files would be saved but stay in the work tree.
     */
    readonly literalPathspecs?: false | undefined;
}

export type GitRunner = (cwd: string, args: readonly string[], options?: GitRunOptions) => Promise<GitRunResult>;

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** `gitEnvironment` without any inherited `GIT_*` variable: a `GIT_DIR` or `GIT_INDEX_FILE` left by a git hook would point git at the wrong repository. */
export function cleanGitEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const clean: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(base)) {
        if (!key.toUpperCase().startsWith('GIT_')) {
            clean[key] = value;
        }
    }
    return gitEnvironment(clean);
}

export const runGit: GitRunner = (cwd, args, options = {}) => new Promise((resolve, reject) => {
    const { signal } = options;
    if (signal?.aborted) {
        reject(new GitCancelledError(args));
        return;
    }
    const base = options.literalPathspecs === false ? BASE_ARGS.filter((arg) => arg !== '--literal-pathspecs') : BASE_ARGS;
    const config = (options.config ?? []).flatMap((pair) => ['-c', pair]);
    const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
    const environment = options.ownRepositoryOnly ? cleanGitEnvironment(process.env) : gitEnvironment(process.env);
    const child = execFile('git', [...base, ...config, ...args], {
        cwd,
        env: { ...environment, ...options.env },
        timeout: timeoutMs,
        ...(signal ? { signal } : {}),
        maxBuffer: options.maxOutputBytes ?? MAX_OUTPUT_BYTES,
        windowsHide: true,
        encoding: 'buffer',
    }, (error, out, err) => {
        const stdout = options.decode ? options.decode(out) : out.toString('utf8');
        const stderr = err.toString('utf8');
        if (!error) {
            resolve({ stdout, stderr, exitCode: 0 });
            return;
        }
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
            reject(new GitNotFoundError());
            return;
        }
        if (signal?.aborted) {
            reject(new GitCancelledError(args));
            return;
        }
        const exitCode = typeof code === 'number' ? code : -1;
        if ((options.okExitCodes ?? []).includes(exitCode)) {
            resolve({ stdout, stderr, exitCode });
            return;
        }
        const timedOut = (error as { killed?: boolean }).killed;
        reject(new GitCommandError(args, exitCode, timedOut ? `git ${args[0] ?? ''} timed out after ${timeoutMs / 1000} s.` : stderr));
    });
    // A closed stdin keeps a git that unexpectedly reads it from waiting for the timeout.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(options.input ?? '');
});
