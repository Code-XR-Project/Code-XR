import { execFile } from 'child_process';

/**
 * The git runner of the agent worktrees (AF12, #277; shared core since #999).
 *
 * `execFile`, never a shell; hardening options on every call (`BASE_ARGS`:
 * no fsmonitor, literal pathspecs, no pager); an environment where no prompt
 * can block git (`gitEnvironment`). On top of that it drops every inherited
 * `GIT_*` variable: an inherited `GIT_DIR`, `GIT_WORK_TREE` or
 * `GIT_INDEX_FILE` (set when a host is launched from a git hook, for
 * example) would point every call at the wrong repository, and a worktree is
 * precisely a second work tree of one repository.
 *
 * Per-call `-c` options (the empty hooks directory, the fallback identity) go
 * before the subcommand. The Code-XR IDE's Source Control runner reuses
 * `BASE_ARGS`, `gitEnvironment` and the error classes from here, so both hosts
 * share one definition of them.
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

export interface WorktreeGitResult {
    readonly stdout: string;
    readonly stderr: string;
    readonly exitCode: number;
}

export interface WorktreeGitOptions {
    /** `-c key=value` pairs placed before the subcommand, for this call only. */
    readonly config?: readonly string[] | undefined;
    /** Exit codes that are not failures. */
    readonly okExitCodes?: readonly number[] | undefined;
    readonly timeoutMs?: number | undefined;
}

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** The process environment without any inherited `GIT_*` variable, then hardened by `gitEnvironment`. */
export function worktreeGitEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const clean: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(base)) {
        if (!key.toUpperCase().startsWith('GIT_')) {
            clean[key] = value;
        }
    }
    return gitEnvironment(clean);
}

export function runWorktreeGit(cwd: string, args: readonly string[], options: WorktreeGitOptions = {}): Promise<WorktreeGitResult> {
    const config: string[] = [];
    for (const pair of options.config ?? []) {
        config.push('-c', pair);
    }
    const fullArgs = [...BASE_ARGS, ...config, ...args];
    return new Promise((resolve, reject) => {
        const child = execFile('git', fullArgs, {
            cwd,
            env: worktreeGitEnvironment(process.env),
            timeout: options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
            maxBuffer: MAX_OUTPUT_BYTES,
            windowsHide: true,
            encoding: 'utf8',
        }, (error, stdout, stderr) => {
            if (!error) {
                resolve({ stdout, stderr, exitCode: 0 });
                return;
            }
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT') {
                reject(new GitNotFoundError());
                return;
            }
            const exitCode = typeof code === 'number' ? code : -1;
            if ((options.okExitCodes ?? []).includes(exitCode)) {
                resolve({ stdout, stderr, exitCode });
                return;
            }
            if ((error as { killed?: boolean }).killed) {
                reject(new GitCommandError(args, exitCode, `git ${args[0] ?? ''} timed out.`));
                return;
            }
            reject(new GitCommandError(args, exitCode, stderr));
        });
        child.stdin?.on('error', () => undefined);
        child.stdin?.end('');
    });
}
