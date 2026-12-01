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

function addIdentifiers(target: Set<string>, text: string): void {
    for (const match of text.matchAll(IDENTIFIER)) {
        if (target.size >= MAX_REMOVED_IDENTIFIERS) { return; }
        target.add(match[0]);
    }
}

/** Walks a hunk's prefixed lines: runs of added lines and where removals happened (new numbering). */
function scanHunkLines(lines: readonly string[], newStart: number, removed: Set<string>): Pick<AgentTraceHunk, 'added' | 'removedAt'> {
    const added: Array<[number, number]> = [];
    const removedAt: number[] = [];
    let line = newStart;
    for (const raw of lines) {
        const mark = raw.charAt(0);
        if (mark === '+') {
            const last = added[added.length - 1];
            if (last && last[1] === line - 1) { last[1] = line; } else { added.push([line, line]); }
            line += 1;
        } else if (mark === '-') {
            if (removedAt[removedAt.length - 1] !== line) { removedAt.push(line); }
            addIdentifiers(removed, raw.slice(1));
        } else if (mark !== '\\') {
            line += 1;
        }
    }
    return { added, removedAt };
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
        Object.assign(hunk, scanHunkLines(lines, Math.max(1, newStart), removed));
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

/** A file written from nothing: every line is new. */
export function touchFromCreatedContent(path: string, content: unknown): AgentTraceLineTouch | null {
    if (typeof content !== 'string') { return null; }
    const lines = content.length === 0 ? 0 : content.replace(/\r?\n$/, '').split(/\r?\n/).length;
    if (lines === 0) { return null; }
    return { path, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines, added: [[1, lines]] }] };
}

/** A read window: `count` lines from `start` (1-based). */
export function touchFromReadWindow(path: string, start: unknown, count: unknown): AgentTraceLineTouch | null {
    const first = whole(start);
    const lines = whole(count);
    if (!first || !lines) { return null; }
    return { path, start: first, end: first + lines - 1 };
}
