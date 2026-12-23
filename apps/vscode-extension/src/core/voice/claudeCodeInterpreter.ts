import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
import { processInvocation, type ProcessInvocation } from '../agent-cli/windowsCommand';
import type { HostAiAnswer, HostAiRequest } from '../host/codeXRHost';

/**
 * #682: Claude Code as the interpreter of free-language scene commands,
 * shared by both hosts (the VS Code extension finds `claude` on PATH, the
 * Code-XR IDE also the Claude Code it installed for its agent chat).
 *
 * One headless call per command: `claude -p --output-format json`, with no
 * tools (`--tools ""`), no MCP servers (`--strict-mcp-config` and no config),
 * no session saved, a system prompt of our own, the small model, and an empty
 * temporary folder as its working directory, so it can neither read nor run
 * anything in the project. The prompt goes in on stdin. It is the person's
 * own Claude Code, signed in with their own account: Code-XR stores no key.
 * An older CLI that does not know one of the flags is retried once with the
 * minimal `-p --output-format json`, still in the empty folder.
 */

export interface ClaudeCodeLaunch {
    /** The program to start: the `claude` command, or a Node binary when `prefixArgs` names the CLI script. */
    readonly command: string;
    readonly prefixArgs?: readonly string[];
    /** A `.cmd` shim on Windows: it starts through cmd.exe, whose arguments cannot hold a line break. */
    readonly shell?: boolean;
}

export type SpawnLike = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

const MAX_OUTPUT_BYTES = 1024 * 1024;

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
export function claudeInvocation(launch: ClaudeCodeLaunch, args: readonly string[]): ProcessInvocation {
    const whole = [...(launch.prefixArgs ?? []), ...args];
    return launch.shell ? processInvocation(launch.command, whole, 'win32') : { file: launch.command, args: whole, verbatim: false };
}

/**
 * The arguments of one interpretation. With `shell` (a Windows `.cmd` shim)
 * a long text with line breaks and quotes may not be an argument, so the
 * system prompt and the schema move into the prompt text instead.
 */
export function claudeCodeArgs(request: Pick<HostAiRequest, 'system' | 'schema'>, options: { shell?: boolean; minimal?: boolean } = {}): string[] {
    const base = ['-p', '--output-format', 'json'];
    if (options.minimal) {
        return base;
    }
    const safe = [...base, '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--no-session-persistence'];
    return options.shell ? safe : [...safe, '--system-prompt', request.system, '--json-schema', JSON.stringify(request.schema)];
}

/** The text on stdin: the prompt, preceded by the system prompt when it could not be an argument. */
export function claudeCodeInput(request: Pick<HostAiRequest, 'system' | 'prompt'>, inlineSystem: boolean): string {
    return inlineSystem ? `${request.system}\n\n${request.prompt}` : request.prompt;
}

/**
 * The model's answer out of `claude -p --output-format json`: the structured
 * output when a schema was enforced, else the result text. `error` when the
 * CLI reported one (not signed in, usage limit...).
 */
export function parseClaudePrintOutput(stdout: string): { text: string } | { error: string } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stdout.trim());
    } catch {
        return { error: 'Claude Code did not answer with JSON' };
    }
    const record: Record<string, unknown> = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    const result = typeof record['result'] === 'string' ? record['result'] : '';
    const failed = printError(record, result);
    if (failed) {
        return { error: failed };
    }
    const structured = record['structured_output'];
    if (structured && typeof structured === 'object') {
        return { text: JSON.stringify(structured) };
    }
    return result ? { text: result } : { error: 'Claude Code returned an empty answer' };
}

/** The CLI's own error (not signed in, usage limit...), or null when it succeeded. */
function printError(record: Record<string, unknown>, result: string): string | null {
    const subtype = typeof record['subtype'] === 'string' ? record['subtype'] : 'success';
    if (record['is_error'] !== true && subtype === 'success') {
        return null;
    }
    return (result || subtype || 'error').slice(0, 200);
}

function firstLine(text: string): string {
    return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, 200) ?? '';
}

interface RunOutcome {
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly timedOut: boolean;
    readonly missing: boolean;
}

interface RunContext {
    readonly launch: ClaudeCodeLaunch;
    readonly cwd: string;
    readonly spawnImpl: SpawnLike;
    readonly env: NodeJS.ProcessEnv;
}

function runOnce(context: RunContext, args: readonly string[], input: string, timeoutMs: number): Promise<RunOutcome> {
    const { launch, cwd, spawnImpl, env } = context;
    return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let settled = false;
        let timedOut = false;
        const finish = (outcome: Omit<RunOutcome, 'stdout' | 'stderr' | 'timedOut'>): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            resolve({ ...outcome, stdout, stderr, timedOut });
        };
        let child: ChildProcess;
        try {
            const invocation = claudeInvocation(launch, args);
            child = spawnImpl(invocation.file, invocation.args, { cwd, env, windowsHide: true, windowsVerbatimArguments: invocation.verbatim, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch {
            resolve({ code: null, stdout, stderr, timedOut, missing: true });
            return;
        }
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill();
            finish({ code: null, missing: false });
        }, timeoutMs);
        // A character can fall across two reads.
        const out = new StringDecoder('utf8');
        const err = new StringDecoder('utf8');
        child.stdout?.on('data', (chunk: Buffer) => {
            if (stdout.length < MAX_OUTPUT_BYTES) {
                stdout += out.write(chunk);
            }
        });
        child.stderr?.on('data', (chunk: Buffer) => {
            if (stderr.length < MAX_OUTPUT_BYTES) {
                stderr += err.write(chunk);
            }
        });
        child.on('error', (error: NodeJS.ErrnoException) => finish({ code: null, missing: error.code === 'ENOENT' }));
        child.on('close', (code) => finish({ code, missing: false }));
        child.stdin?.on('error', () => { /* the process exited before reading: its exit code says why */ });
        child.stdin?.end(input);
    });
}

function outcomeToAnswer(outcome: RunOutcome): HostAiAnswer {
    if (outcome.missing) {
        return { ok: false, reason: 'unavailable', detail: 'Claude Code (the claude command) was not found' };
    }
    if (outcome.timedOut) {
        return { ok: false, reason: 'timeout', detail: 'Claude Code did not answer in time' };
    }
    const parsed = outcome.stdout.trim() ? parseClaudePrintOutput(outcome.stdout) : { error: firstLine(outcome.stderr) || `Claude Code exited with code ${outcome.code}` };
    return 'error' in parsed ? { ok: false, reason: 'failed', detail: parsed.error } : { ok: true, text: parsed.text, provider: 'claude-code' };
}

function rejectedAFlag(outcome: RunOutcome): boolean {
    return !outcome.timedOut && outcome.code !== 0 && /unknown option|unrecognized option|error: option/i.test(outcome.stderr);
}

function emptyFolder(): string | null {
    try {
        return fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-voice-'));
    } catch {
        return null;
    }
}

/** Runs one interpretation through Claude Code. Never throws. */
export async function interpretWithClaudeCode(
    launch: ClaudeCodeLaunch,
    request: HostAiRequest,
    options: { spawnImpl?: SpawnLike; env?: NodeJS.ProcessEnv } = {},
): Promise<HostAiAnswer> {
    const folder = emptyFolder();
    const context: RunContext = {
        launch,
        cwd: folder ?? os.tmpdir(),
        spawnImpl: options.spawnImpl ?? ((command, args, spawnOptions) => spawn(command, [...args], spawnOptions)),
        env: options.env ?? process.env,
    };
    const started = Date.now();
    try {
        const shell = launch.shell === true;
        let outcome = await runOnce(context, claudeCodeArgs(request, { shell }), claudeCodeInput(request, shell), request.timeoutMs);
        if (rejectedAFlag(outcome)) {
            const left = Math.max(1_000, request.timeoutMs - (Date.now() - started));
            outcome = await runOnce(context, claudeCodeArgs(request, { minimal: true }), claudeCodeInput(request, true), left);
        }
        return outcomeToAnswer(outcome);
    } finally {
        if (folder) {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    }
}
