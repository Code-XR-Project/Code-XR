/**
 * The lines a tool call wrote or read, as the function floors need them
 * (agentFlowFloors.ts), from what agent sources record: a structured patch
 * (old/new start and count plus ` `/`-`/`+` prefixed lines), a created
 * file's content, a read window. Pure.
 */
import type { AgentTraceHunk, AgentTraceLineTouch } from './agentFlowModels';

/** Identifiers kept per step: enough to recognise a rewritten function. */
const MAX_REMOVED_IDENTIFIERS = 400;
const IDENTIFIER = /[A-Za-z_$][A-Za-z0-9_$]*/g;

export interface PatchHunkInput {
    oldStart?: unknown;
    oldLines?: unknown;
    newStart?: unknown;
    newLines?: unknown;
    lines?: unknown;
}

function whole(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'do', 'try', 'with', 'new', 'typeof', 'await', 'yield', 'super', 'this']);
/** `function f(`, `def f(`, `fn f(`, `func (r T) f(`, `const f = (...) =>`, `f = function`. */
const KEYWORD_DEFINITION = /\b(?:function\s*\*?\s*|def\s+|fn\s+|func\s+(?:\([^)]*\)\s*)?|sub\s+|proc\s+)([A-Za-z_$][\w$]*)\s*[(<]/;
const BOUND_FUNCTION = /\b([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s+)?(?:function\b|\([^()]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/;
/** A method or C-family function whose body opens on the same line: `public int f(a) {`, `  f(a) {`. */
const BODY_DEFINITION = /^\s*(?:[\w$<>[\],.?*&:]+\s+)*?([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?::\s*[^{;=]+)?\{\s*$/;

/** Longer lines are minified or generated code: the patterns below take seconds on them. */
const MAX_DEFINITION_LINE = 1000;

/** How many lines a text has; the line break that ends the last one starts no other. */
export function lineCount(text: unknown): number {
    if (typeof text !== 'string' || text.length === 0) { return 0; }
    return text.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

/** The function a source line defines, when it visibly defines one (any language, best effort). */
export function definedFunctionName(line: string): string | null {
    if (line.length > MAX_DEFINITION_LINE) { return null; }
    for (const pattern of [KEYWORD_DEFINITION, BOUND_FUNCTION, BODY_DEFINITION]) {
        const name = pattern.exec(line)?.[1];
        if (name && !NOT_A_NAME.has(name)) { return name; }
    }
    return null;
}

function addIdentifiers(target: Set<string>, text: string): void {
    for (const match of text.matchAll(IDENTIFIER)) {
        if (target.size >= MAX_REMOVED_IDENTIFIERS) { return; }
        target.add(match[0]);
    }
}

type HunkScan = Pick<AgentTraceHunk, 'added' | 'removedAt' | 'kept' | 'addedDefs' | 'removedDefs'>;

/** An added line at `line`: extends the current run, notes a function it defines. */
function scanAdded(text: string, line: number, added: Array<[number, number]>, defined: Array<[string, number]>): void {
    const name = definedFunctionName(text);
    if (name) { defined.push([name, line]); }
    const last = added[added.length - 1];
    if (last && last[1] === line - 1) { last[1] = line; } else { added.push([line, line]); }
}

/** A removed line before `line`: the removal point, its identifiers and a function it defined. */
function scanRemoved(text: string, line: number, removedAt: number[], removed: Set<string>, undefinedNames: Array<[string, number]>): void {
    if (removedAt[removedAt.length - 1] !== line) { removedAt.push(line); }
    addIdentifiers(removed, text);
    const name = definedFunctionName(text);
    if (name) { undefinedNames.push([name, line]); }
}

/** A line the edit left alone, `old` before it and `line` after it: extends the current run. */
function scanKept(old: number, line: number, kept: Array<[number, number, number]>): void {
    const last = kept[kept.length - 1];
    if (last && last[0] + last[2] === old && last[1] + last[2] === line) { last[2] += 1; } else { kept.push([old, line, 1]); }
}

/** Walks a hunk's prefixed lines: runs of added lines and where removals happened (new numbering). */
function scanHunkLines(lines: readonly string[], oldStart: number, newStart: number, removed: Set<string>): HunkScan {
    const added: Array<[number, number]> = [];
    const removedAt: number[] = [];
    const defined: Array<[string, number]> = [];
    const undefinedNames: Array<[string, number]> = [];
    const kept: Array<[number, number, number]> = [];
    let old = oldStart;
    let line = newStart;
    for (const raw of lines) {
        const mark = raw.charAt(0);
        if (mark === '-') { scanRemoved(raw.slice(1), line, removedAt, removed, undefinedNames); old += 1; continue; }
        if (mark === '\\') { continue; }
        if (mark === '+') { scanAdded(raw.slice(1), line, added, defined); } else { scanKept(old, line, kept); old += 1; }
        line += 1;
    }
    const result: HunkScan = { added, removedAt, kept };
    if (defined.length > 0) { result.addedDefs = defined; }
    if (undefinedNames.length > 0) { result.removedDefs = undefinedNames; }
    return result;
}

/** One hunk of a structured patch, or null when its numbers are missing. */
function patchHunk(raw: unknown, removed: Set<string>): AgentTraceHunk | null {
    const input = (raw && typeof raw === 'object' ? raw : {}) as PatchHunkInput;
    const oldStart = whole(input.oldStart);
    const oldLines = whole(input.oldLines);
    const newStart = whole(input.newStart);
    const newLines = whole(input.newLines);
    if (oldStart === null || oldLines === null || newStart === null || newLines === null) { return null; }
    const hunk: AgentTraceHunk = { oldStart, oldLines, newStart, newLines };
    if (Array.isArray(input.lines)) {
        const lines = input.lines.filter((line): line is string => typeof line === 'string');
        Object.assign(hunk, scanHunkLines(lines, Math.max(1, oldStart), Math.max(1, newStart), removed));
    }
    return hunk;
}

/**
 * A structured patch (Claude Code's `toolUseResult.structuredPatch`) as a
 * line touch; null when it holds no usable hunk.
 */
export function touchFromPatch(path: string, patch: unknown): AgentTraceLineTouch | null {
    if (!Array.isArray(patch)) { return null; }
    const hunks: AgentTraceHunk[] = [];
    const removed = new Set<string>();
    for (const raw of patch.slice(0, 500)) {
        const hunk = patchHunk(raw, removed);
        if (hunk) { hunks.push(hunk); }
    }
    if (hunks.length === 0) { return null; }
    const touch: AgentTraceLineTouch = { path, hunks };
    if (removed.size > 0) { touch.removedIdentifiers = [...removed]; }
    return touch;
}

/** The lines a structured patch adds and removes; null when it has none to count. `overwrote`: an empty patch is the same text again. */
export function patchLineCounts(patch: unknown, overwrote = false): { added: number; removed: number } | null {
    if (!Array.isArray(patch)) { return null; }
    const lines = patch.flatMap((hunk: PatchHunkInput | null) => (Array.isArray(hunk?.lines) ? hunk.lines as unknown[] : []));
    const starting = (mark: string): number => lines.filter((line) => typeof line === 'string' && line.startsWith(mark)).length;
    return lines.length > 0 || (overwrote && patch.length === 0) ? { added: starting('+'), removed: starting('-') } : null;
}

/** A file written from nothing: every line is new. */
export function touchFromCreatedContent(path: string, content: unknown): AgentTraceLineTouch | null {
    if (typeof content !== 'string') { return null; }
    const lines = lineCount(content);
    if (lines === 0) { return null; }
    const hunk: AgentTraceHunk = { oldStart: 0, oldLines: 0, newStart: 1, newLines: lines, added: [[1, lines]] };
    const defined: Array<[string, number]> = [];
    content.split(/\r?\n/).forEach((text, i) => {
        const name = definedFunctionName(text);
        if (name) { defined.push([name, i + 1]); }
    });
    if (defined.length > 0) { hunk.addedDefs = defined.slice(0, MAX_REMOVED_IDENTIFIERS); }
    return { path, hunks: [hunk] };
}

/** A read window: `count` lines from `start` (1-based). */
export function touchFromReadWindow(path: string, start: unknown, count: unknown): AgentTraceLineTouch | null {
    const first = whole(start);
    const lines = whole(count);
    if (!first || !lines) { return null; }
    return { path, start: first, end: first + lines - 1 };
}
