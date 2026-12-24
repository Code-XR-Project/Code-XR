import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
import { processInvocation, type ProcessInvocation } from './windowsCommand';

/**
 * The person's own `claude` command: where it is and how one headless run of
 * it goes. Used to interpret free language (voice/claudeCodeInterpreter.ts)
 * and to work on a future (futures/claudeCodeFutureAgent.ts); what each asks
 * for and how it reads the answer is theirs.
 */

export interface ClaudeCodeLaunch {
    /** The program to start: the `claude` command, or a Node binary when `prefixArgs` names the CLI script. */
    readonly command: string;
    readonly prefixArgs?: readonly string[];
    /** A `.cmd` shim on Windows: it starts through cmd.exe, whose arguments cannot hold a line break. */
    readonly shell?: boolean;
}

export type SpawnLike = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

/** The first executable called `name` on PATH (with PATHEXT on Windows), or null. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
    const entries = String(env['PATH'] ?? env['Path'] ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
    const extensions = platform === 'win32' ? String(env['PATHEXT'] || '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
    for (const directory of entries) {
        for (const extension of extensions) {
            const candidate = path.join(directory, name + extension.toLowerCase());
            try {
                if (fs.statSync(candidate).isFile()) {
                    return candidate;
                }
            } catch {
                // Not in this directory.
            }
        }
    }
    return null;
}

/** How to start the `claude` found on PATH, or null when there is none. */
export function claudeOnPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): ClaudeCodeLaunch | null {
    const found = findOnPath('claude', env, platform);
    if (!found) {
        return null;
    }
    return { command: found, shell: platform === 'win32' && /\.(?:cmd|bat)$/i.test(found) };
}

/** What to start for `launch` with `args`: its program, or cmd.exe with the line written for it (AI-2). */
function claudeInvocation(launch: ClaudeCodeLaunch, args: readonly string[]): ProcessInvocation {
    const whole = [...(launch.prefixArgs ?? []), ...args];
    return launch.shell ? processInvocation(launch.command, whole, 'win32') : { file: launch.command, args: whole, verbatim: false };
}

export interface ClaudeRun {
    readonly launch: ClaudeCodeLaunch;
    readonly args: readonly string[];
    /** The text on stdin. */
    readonly input: string;
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly timeoutMs: number;
    readonly spawnImpl?: SpawnLike;
    /** Stops it early. */
    readonly signal?: AbortSignal;
    onStdout(text: string): void;
    onStderr(text: string): void;
}

/** How a run ended: whichever came first. */
export type ClaudeRunEnd =
    | { readonly how: 'closed'; readonly code: number | null }
    | { readonly how: 'timeout' }
    | { readonly how: 'aborted' }
    /** It never started. */
    | { readonly how: 'spawn-threw'; readonly error: unknown }
    | { readonly how: 'error'; readonly error: NodeJS.ErrnoException };

/** One headless run, killed when its time is up or it is cancelled. Never rejects. */
export function runClaude(run: ClaudeRun): Promise<ClaudeRunEnd> {
    const spawnImpl: SpawnLike = run.spawnImpl ?? ((command, args, options) => spawn(command, [...args], options));
    return new Promise((resolve) => {
        let child: ChildProcess;
        try {
            const invocation = claudeInvocation(run.launch, run.args);
            child = spawnImpl(invocation.file, invocation.args, {
                cwd: run.cwd, env: run.env, windowsHide: true, windowsVerbatimArguments: invocation.verbatim, stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch (error) {
            resolve({ how: 'spawn-threw', error });
            return;
        }
        const finish = (end: ClaudeRunEnd): void => {
            clearTimeout(timer);
            run.signal?.removeEventListener('abort', onAbort);
            resolve(end);
        };
        const stop = (how: 'timeout' | 'aborted'): void => {
            child.kill();
            finish({ how });
        };
        const onAbort = (): void => stop('aborted');
        const timer = setTimeout(() => stop('timeout'), run.timeoutMs);
        run.signal?.addEventListener('abort', onAbort, { once: true });
        // A character can fall across two reads.
        const out = new StringDecoder('utf8');
        const err = new StringDecoder('utf8');
        child.stdout?.on('data', (chunk: Buffer) => run.onStdout(out.write(chunk)));
        child.stderr?.on('data', (chunk: Buffer) => run.onStderr(err.write(chunk)));
        child.on('error', (error: NodeJS.ErrnoException) => finish({ how: 'error', error }));
        child.on('close', (code) => finish({ how: 'closed', code }));
        child.stdin?.on('error', () => { /* the process exited before reading: its exit code says why */ });
        child.stdin?.end(run.input);
    });
}

/** The first line that says something, cut to `max` characters; '' when there is none. */
export function firstLineOf(text: string, max: number): string {
    return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, max) ?? '';
}
