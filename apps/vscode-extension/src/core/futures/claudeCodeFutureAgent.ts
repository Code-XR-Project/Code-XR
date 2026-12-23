import { randomUUID } from 'crypto';
import { spawn, type ChildProcess } from 'child_process';
import { StringDecoder } from 'string_decoder';
import { claudeInvocation, type ClaudeCodeLaunch, type SpawnLike } from '../voice/claudeCodeInterpreter';
import type { FutureAgentResult, FutureAgentRun, FutureAgentRunner } from './futuresOrchestrator';

/**
 * One future's agent as a headless Claude Code session (#997, used by the
 * VS Code extension; the Code-XR IDE drives a Claude Code chat instead).
 *
 * `claude -p --output-format stream-json --verbose --session-id <uuid>
 * --permission-mode acceptEdits`, the prompt on stdin, in the future's
 * worktree. It is a real, saved Claude Code session of the person's own
 * account: `claude --resume <uuid>` in that folder continues it, which keeps
 * the rule that agent chats live in Claude Code. `acceptEdits` lets it edit
 * files without a prompt nobody could answer; anything else that needs a
 * permission (shell commands, network) is refused by Claude Code itself.
 * The stream is read line by line for live progress and the final result.
 */

export const FUTURE_AGENT_TIMEOUT_MS = 30 * 60_000;
const MAX_SUMMARY = 4000;

/** The CLI arguments of one future; `model` only when the person picked one (else their Claude Code default). */
export function claudeFutureArgs(sessionId: string, model?: string | null, testCommand?: string | null): string[] {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--session-id', sessionId, '--permission-mode', 'acceptEdits'];
    const rule = testCommandRule(testCommand);
    return [
        ...args,
        ...(rule ? ['--allowedTools', rule] : []),
        ...(model && /^[A-Za-z0-9._-]{1,64}$/.test(model) ? ['--model', model] : []),
    ];
}

/**
 * The permission rule that lets a headless future run the person's own test
 * command, and nothing else (the real run of 12-dic: every agent asked to run
 * the tests, nobody could answer, and they finished unverified). Exactly the
 * command typed, so no prefix wildcard; refused when it could not be one
 * rule (a line break or a parenthesis would end the rule early).
 */
export function testCommandRule(testCommand?: string | null): string | null {
    const command = testCommand?.trim() ?? '';
    return command && command.length <= 300 && !/[\r\n()]/.test(command) ? `Bash(${command})` : null;
}

function basename(value: unknown): string {
    const text = typeof value === 'string' ? value : '';
    return text.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? text;
}

function clip(value: unknown, length: number): string {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** Tools that act on one file, and the verb shown for them. */
const FILE_TOOLS: Readonly<Record<string, string>> = { Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', Read: 'Reading' };
/** Tools shown by one of their inputs. */
const INPUT_TOOLS: Readonly<Record<string, readonly [string, string, number]>> = {
    Grep: ['Searching for', 'pattern', 40],
    Glob: ['Listing', 'pattern', 40],
    Bash: ['Running', 'command', 50],
};
const FIXED_TOOLS: Readonly<Record<string, string>> = { TodoWrite: 'Planning', Task: 'Delegating to a sub-agent', Agent: 'Delegating to a sub-agent' };

/** What one tool call reads like in a progress line ("Editing app.ts"). */
export function describeToolUse(name: string, input: Record<string, unknown>): string {
    const fileVerb = FILE_TOOLS[name];
    if (fileVerb) {
        return `${fileVerb} ${basename(input['file_path'])}`;
    }
    const byInput = INPUT_TOOLS[name];
    if (byInput) {
        return `${byInput[0]} ${clip(input[byInput[1]], byInput[2])}`;
    }
    return FIXED_TOOLS[name] ?? `Using ${name}`;
}

export interface StreamEvent {
    readonly activity?: string;
    readonly sessionId?: string;
    readonly text?: string;
    readonly result?: { readonly ok: boolean; readonly text: string; readonly costUsd: number | null; readonly sessionId: string | null };
}

function resultEvent(record: Record<string, unknown>, sessionId: string | undefined): StreamEvent {
    const text = typeof record['result'] === 'string' ? record['result'] : '';
    const ok = record['is_error'] !== true && (record['subtype'] === undefined || record['subtype'] === 'success');
    const costUsd = typeof record['total_cost_usd'] === 'number' ? record['total_cost_usd'] : null;
    return { result: { ok, text, costUsd, sessionId: sessionId ?? null } };
}

function toolActivity(block: Record<string, unknown>): string | undefined {
    if (block['type'] !== 'tool_use' || typeof block['name'] !== 'string') {
        return undefined;
    }
    const input = block['input'] && typeof block['input'] === 'object' ? block['input'] as Record<string, unknown> : {};
    return describeToolUse(block['name'], input);
}

function textOf(block: Record<string, unknown>): string | undefined {
    const value = block['text'];
    return block['type'] === 'text' && typeof value === 'string' && value.trim() ? value : undefined;
}

/** The event without its undefined fields. */
function compactEvent(fields: { activity?: string; text?: string; sessionId?: string }): StreamEvent {
    return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as StreamEvent;
}

function assistantEvent(record: Record<string, unknown>, sessionId: string | undefined): StreamEvent {
    const message = record['message'] as { content?: unknown } | undefined;
    const content = Array.isArray(message?.content) ? message.content as Array<Record<string, unknown>> : [];
    let activity: string | undefined;
    let text: string | undefined;
    for (const block of content) {
        activity = toolActivity(block) ?? activity;
        text = textOf(block) ?? text;
    }
    return compactEvent({ activity: activity ?? (text ? 'Thinking' : undefined), text, sessionId });
}

/** One line of `--output-format stream-json`, read for what the futures need; null when it carries nothing of it. */
export function parseStreamLine(line: string): StreamEvent | null {
    let raw: unknown;
    try {
        raw = JSON.parse(line);
    } catch {
        return null;
    }
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const record = raw as Record<string, unknown>;
    const sessionId = typeof record['session_id'] === 'string' ? record['session_id'] : undefined;
    if (record['type'] === 'result') {
        return resultEvent(record, sessionId);
    }
    if (record['type'] === 'assistant') {
        return assistantEvent(record, sessionId);
    }
    return record['type'] === 'system' && sessionId ? { sessionId } : null;
}

/** Collects a running session's stream: the last text, the final result, progress forwarded as it comes. */
class StreamReader {
    private buffer = '';
    lastText = '';
    final: StreamEvent['result'] | null = null;

    constructor(private readonly onActivity: (activity: string) => void) {}

    push(chunk: string): void {
        this.buffer += chunk;
        let newline = this.buffer.indexOf('\n');
        while (newline >= 0) {
            this.handle(this.buffer.slice(0, newline));
            this.buffer = this.buffer.slice(newline + 1);
            newline = this.buffer.indexOf('\n');
        }
    }

    end(): void {
        if (this.buffer.trim()) {
            this.handle(this.buffer);
        }
        this.buffer = '';
    }

    private handle(line: string): void {
        const event = parseStreamLine(line.trim());
        if (event?.text) {
            this.lastText = event.text;
        }
        if (event?.result) {
            this.final = event.result;
        }
        if (event?.activity) {
            this.onActivity(event.activity);
        }
    }

    /** The agent's result once the process closed with `code`. */
    outcome(code: number | null, stderr: string, sessionId: string): FutureAgentResult {
        const result = this.final;
        if (result) {
            return {
                ok: result.ok,
                summary: (result.text || this.lastText).slice(0, MAX_SUMMARY),
                error: result.ok ? null : (result.text || 'Claude Code reported an error.').slice(0, 300),
                costUsd: result.costUsd,
                agentSessionId: result.sessionId ?? sessionId,
            };
        }
        const firstError = stderr.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
        return { ok: false, error: firstError ? firstError.slice(0, 300) : `Claude Code exited with code ${code}.`, summary: this.lastText.slice(0, MAX_SUMMARY), agentSessionId: sessionId };
    }
}

export interface ClaudeFutureAgentOptions {
    readonly launch: ClaudeCodeLaunch;
    readonly spawnImpl?: SpawnLike;
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
    /** A Claude Code model alias or id ("sonnet"); absent: the person's default. */
    readonly model?: string | null;
    /** Session ids; tests fix them. */
    readonly newSessionId?: () => string;
}

function cleanEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const env = { ...base };
    delete env['NODE_OPTIONS'];
    return env;
}

/** The futures' agent port backed by headless Claude Code. Never throws: a failure is a result with `ok: false`. */
export function claudeCodeFutureAgent(options: ClaudeFutureAgentOptions): FutureAgentRunner {
    const spawnImpl: SpawnLike = options.spawnImpl ?? ((command, args, spawnOptions) => spawn(command, [...args], spawnOptions));
    const timeoutMs = options.timeoutMs ?? FUTURE_AGENT_TIMEOUT_MS;
    return (run: FutureAgentRun) => new Promise<FutureAgentResult>((resolve) => {
        const sessionId = (options.newSessionId ?? randomUUID)();
        run.report({ agentSessionId: sessionId, activity: 'Starting Claude Code' });
        const reader = new StreamReader((activity) => run.report({ activity }));
        let child: ChildProcess;
        try {
            const invocation = claudeInvocation(options.launch, claudeFutureArgs(sessionId, options.model, run.testCommand));
            child = spawnImpl(invocation.file, invocation.args, {
                cwd: run.cwd, env: cleanEnv(options.env ?? process.env), windowsHide: true, windowsVerbatimArguments: invocation.verbatim, stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch (error) {
            resolve({ ok: false, error: `Claude Code could not start: ${error instanceof Error ? error.message : String(error)}`, agentSessionId: null });
            return;
        }
        let settled = false;
        let stderr = '';
        const finish = (result: FutureAgentResult): void => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                run.signal.removeEventListener('abort', onAbort);
                resolve(result);
            }
        };
        const onAbort = (): void => {
            child.kill();
            finish({ ok: false, error: 'Cancelled.', agentSessionId: sessionId });
        };
        const timer = setTimeout(() => {
            child.kill();
            finish({ ok: false, error: `Claude Code did not finish within ${Math.round(timeoutMs / 60_000)} minutes.`, summary: reader.lastText.slice(0, MAX_SUMMARY), agentSessionId: sessionId });
        }, timeoutMs);
        run.signal.addEventListener('abort', onAbort, { once: true });
        // A character can fall across two reads.
        const out = new StringDecoder('utf8');
        const err = new StringDecoder('utf8');
        child.stdout?.on('data', (chunk: Buffer) => reader.push(out.write(chunk)));
        child.stderr?.on('data', (chunk: Buffer) => {
            stderr = (stderr + err.write(chunk)).slice(-4000);
        });
        child.on('error', (error: NodeJS.ErrnoException) => {
            finish({ ok: false, error: error.code === 'ENOENT' ? 'Claude Code (the claude command) was not found.' : error.message, agentSessionId: null });
        });
        child.on('close', (code) => {
            reader.end();
            finish(reader.outcome(code, stderr, sessionId));
        });
        child.stdin?.on('error', () => undefined);
        child.stdin?.end(run.prompt);
    });
}
