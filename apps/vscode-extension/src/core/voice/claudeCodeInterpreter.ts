import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { firstLineOf, runClaude, type ClaudeCodeLaunch, type ClaudeRun, type SpawnLike } from '../agent-cli/claudeCli';
import type { HostAiAnswer, HostAiRequest } from '../host/codeXRHost';
import { asRecord } from '../common/jsonRecord';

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

const MAX_OUTPUT_BYTES = 1024 * 1024;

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
    const record = asRecord(parsed) ?? {};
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

interface RunOutcome {
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly timedOut: boolean;
    readonly missing: boolean;
}

async function runOnce(target: Pick<ClaudeRun, 'launch' | 'cwd' | 'spawnImpl' | 'env'>, args: readonly string[], input: string, timeoutMs: number): Promise<RunOutcome> {
    let stdout = '';
    let stderr = '';
    const end = await runClaude({
        ...target, args, input, timeoutMs,
        onStdout: (text) => { stdout += stdout.length < MAX_OUTPUT_BYTES ? text : ''; },
        onStderr: (text) => { stderr += stderr.length < MAX_OUTPUT_BYTES ? text : ''; },
    });
    return {
        code: end.how === 'closed' ? end.code : null, stdout, stderr, timedOut: end.how === 'timeout',
        missing: end.how === 'spawn-threw' || (end.how === 'error' && end.error.code === 'ENOENT'),
    };
}

function outcomeToAnswer(outcome: RunOutcome): HostAiAnswer {
    if (outcome.missing) {
        return { ok: false, reason: 'unavailable', detail: 'Claude Code (the claude command) was not found' };
    }
    if (outcome.timedOut) {
        return { ok: false, reason: 'timeout', detail: 'Claude Code did not answer in time' };
    }
    const parsed = outcome.stdout.trim() ? parseClaudePrintOutput(outcome.stdout) : { error: firstLineOf(outcome.stderr, 200) || `Claude Code exited with code ${outcome.code}` };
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
    const target = { launch, cwd: folder ?? os.tmpdir(), spawnImpl: options.spawnImpl, env: options.env ?? process.env };
    const started = Date.now();
    try {
        const shell = launch.shell === true;
        let outcome = await runOnce(target, claudeCodeArgs(request, { shell }), claudeCodeInput(request, shell), request.timeoutMs);
        if (rejectedAFlag(outcome)) {
            const left = Math.max(1_000, request.timeoutMs - (Date.now() - started));
            outcome = await runOnce(target, claudeCodeArgs(request, { minimal: true }), claudeCodeInput(request, true), left);
        }
        return outcomeToAnswer(outcome);
    } finally {
        if (folder) {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    }
}
