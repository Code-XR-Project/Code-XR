/**
 * What the result of a Claude Code tool call adds to its step: the files a
 * search found, the exit status of a command, the lines an edit changed, and
 * whether the call ran at all. Pure: no fs.
 */
import type { AgentStepKind, AgentTraceEvent, AgentTraceLineTouch, AgentTraceLocation } from './agentFlowModels';
import { grepLinePaths, searchHitsFromOutput } from './shellCommandClassifier';
import { CREATED } from './fileTexts';
import { statusInBackground } from './backgroundCommands';
import { printedResult } from './testOutput';
import { patchLineCounts, touchFromCreatedContent, touchFromPatch, touchFromReadWindow } from './lineTouches';
import { asRecord, type JsonRecord as Json } from '../common/jsonRecord';

export type StepEvent = Extract<AgentTraceEvent, { type: 'step' }>;

/** A call whose result has not come yet. */
export interface ToolUse {
    name: string;
    kind: AgentStepKind;
    /** The shell command, for a Bash call (its output names a search's hits). */
    command?: string;
    /** The folder it ran in, which its relative paths start from. */
    cwd?: string;
    /** The file it names, for a Read, Edit or Write. */
    path?: string;
    /** What it was given. */
    input?: Json;
}

function str(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** A search's hits (at most 200): Grep and Glob list them; a `grep -rn` or `rg` run through Bash prints them. */
function searchHits(tool: ToolUse, result: Json): AgentTraceLocation[] {
    const hits = tool.command ? searchHitsFromOutput(tool.command, String(result.stdout ?? '')) : listedHits(result);
    return hits.slice(0, 200).map((path) => ({ path }));
}

function listedHits(result: Json): string[] {
    const hits = Array.isArray(result.filenames) ? result.filenames.filter((f): f is string => typeof f === 'string') : [];
    // Grep in content mode lists no filenames: its lines name them.
    return hits.length === 0 && result.mode === 'content' && typeof result.content === 'string' ? grepLinePaths(result.content) : hits;
}

/** An execute step's exit status: a non-zero code or an interruption fails it, and one that goes on may have none yet. */
function applyExecuteResult(update: StepEvent, tool: ToolUse, result: Json): void {
    if (isInBackground(tool, result) && update.status === 'done') { update.status = statusInBackground(tool.command); }
    if (tool.kind !== 'execute') { return; }
    const code = result.exitCode ?? result.returnCode;
    if (typeof code === 'number') {
        update.exitCode = code;
        if (code !== 0) { update.status = 'failed'; }
    } else if (result.interrupted === true) {
        update.status = 'failed';
    }
}

/** The command goes on: it was started so, or it took too long. */
export function isInBackground(tool: ToolUse, result: Json | null): boolean {
    return tool.command !== undefined && str(result?.backgroundTaskId) !== undefined;
}

/**
 * A failed call that never ran: the person rejected it, a permission rule
 * did, or the agent refused its input. A command that ran and failed says
 * its exit code.
 */
export function neverRan(tool: ToolUse, message: string | null): boolean {
    const text = (message ?? '').trimStart();
    return !tool.command || !/^(Error: )?Exit code \d/.test(text)
        && /^<tool_use_error>|doesn't want to|was rejected|^Permission|permission to use|requires approval|\bblocked\b|hook error/i.test(text.slice(0, 600));
}

/** What a tool_result adds to its step, from its text: whether it ran, and how it ended. */
export function applyResultText(update: StepEvent, tool: ToolUse, text: string, result: Json | null): void {
    if (update.status === 'failed') {
        if (neverRan(tool, text)) { update.notRun = true; }
        const code = tool.kind === 'execute' ? /^\s*(?:Error: )?Exit code (\d+)/.exec(text)?.[1] : undefined;
        if (code !== undefined) { update.exitCode = Number(code); }
    }
    // The transcript of a sub-agent keeps this sentence and no `toolUseResult`.
    if (tool.name === 'Write' && tool.path && update.status !== 'failed' && text.startsWith(CREATED)) {
        update.created = [tool.path];
    }
    // A long output is cut in the text and whole in the record.
    Object.assign(update, printedResult(tool.command, [text, result?.stdout, result?.stderr].filter((part) => typeof part === 'string').join('\n')));
}

/** What a tool_result adds to its step, from the entry's `toolUseResult`. */
export function applyToolResult(update: StepEvent, tool: ToolUse, result: Json): void {
    if (tool.kind === 'search') {
        const hits = searchHits(tool, result);
        if (hits.length > 0) { update.locations = hits; }
    }
    if (tool.name === 'Write' && result.type === 'create' && str(result.filePath)) {
        update.created = [String(result.filePath)];
    }
    applyExecuteResult(update, tool, result);
    // The call names the whole new text; its patch, the lines that changed.
    const counts = tool.kind === 'write' ? patchLineCounts(result.structuredPatch, result.type === 'update') : null;
    if (counts) { Object.assign(update, counts); }
    const touch = lineTouchOf(tool, result);
    if (touch) { update.lines = [touch]; }
}

/** The lines a Read, Edit, MultiEdit or Write result states (feeds the function floors). */
function lineTouchOf(tool: ToolUse, result: Json): AgentTraceLineTouch | null {
    if (tool.kind === 'read') {
        const file = asRecord(result.file);
        const filePath = file ? str(file.filePath) : undefined;
        return filePath ? touchFromReadWindow(filePath, file?.startLine, file?.numLines) : null;
    }
    if (tool.kind !== 'write') { return null; }
    const filePath = str(result.filePath);
    if (!filePath) { return null; }
    if (tool.name === 'Write' && result.type === 'create') { return touchFromCreatedContent(filePath, result.content); }
    return touchFromPatch(filePath, result.structuredPatch);
}
