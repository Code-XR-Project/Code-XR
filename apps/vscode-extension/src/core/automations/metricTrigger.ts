/**
 * #950 (M10): whether a commit crossed a metric threshold. A host measures
 * the files the commit changed on both sides (the previous HEAD and the new
 * one) with the backend's functions mode, counts their lines, and, for the
 * cycle trigger, hands the project's dependency cycles before and after
 * (core/dependencies/architectureSmells). This module only decides, so the
 * IDE and the VS Code extension fire on exactly the same commits.
 *
 * A threshold fires on a *crossing*: a function or file that was at or under
 * it and is now over it, or that arrived over it. Something that was already
 * over it before the commit does not fire again on every later commit.
 */

import type { FunctionMetric } from '../metrics/functionMetrics';
import { diffFunctionMetrics, formatChange, functionLabel } from '../metrics/functionMetricsDelta';
import { describeMetric, type AutomationTrigger, type MetricKind } from './automations';

/** One side of a changed file. */
export interface FileSide {
    /** Physical lines of the file. */
    readonly lines: number;
    /** Its functions as the backend measured them; null when they were not measured (no complexity trigger, or no backend). */
    readonly functions: readonly FunctionMetric[] | null;
}

export interface ChangedFileMetrics {
    /** Relative to the analysed folder, forward slashes. */
    readonly path: string;
    /** Null when the commit added the file. */
    readonly before: FileSide | null;
    /** Null when the commit deleted the file. */
    readonly after: FileSide | null;
}

export interface CommitMetrics {
    readonly files: readonly ChangedFileMetrics[];
    /** The project's dependency cycles (each a list of module ids) before the commit; null when unknown. */
    readonly cyclesBefore?: readonly (readonly string[])[] | null;
    readonly cyclesAfter?: readonly (readonly string[])[] | null;
}

export interface FunctionCrossing {
    readonly path: string;
    readonly name: string;
    readonly line: number;
    /** Null for a function the commit added. */
    readonly before: number | null;
    readonly after: number;
}

export interface MetricFinding {
    readonly metric: MetricKind;
    /** "Function cyclomatic complexity above 10". */
    readonly description: string;
    /** The files involved, sorted. */
    readonly files: readonly string[];
    /** Complexity: the functions that crossed. */
    readonly functions: readonly FunctionCrossing[];
    /** File lines: the files that crossed, with their line counts. */
    readonly fileLines: readonly { readonly path: string; readonly before: number | null; readonly after: number }[];
    /** The new cycles, each in sorted order. */
    readonly cycles: readonly (readonly string[])[];
}

function complexityCrossings(files: readonly ChangedFileMetrics[], threshold: number): FunctionCrossing[] {
    const before = files.flatMap((file) => (file.before?.functions ? [{ path: file.path, functions: file.before.functions }] : []));
    const after = files.flatMap((file) => (file.after?.functions ? [{ path: file.path, functions: file.after.functions }] : []));
    return diffFunctionMetrics(before, after, files.map((file) => file.path))
        .filter((delta) => delta.after && delta.after.complexity > threshold && (!delta.before || delta.before.complexity <= threshold))
        .map((delta) => ({ path: delta.path, name: delta.name, line: delta.lineStart, before: delta.before?.complexity ?? null, after: delta.after?.complexity ?? 0 }));
}

function lineCrossings(files: readonly ChangedFileMetrics[], threshold: number): MetricFinding['fileLines'] {
    return files
        .filter((file) => file.after && file.after.lines > threshold && (!file.before || file.before.lines <= threshold))
        .map((file) => ({ path: file.path, before: file.before?.lines ?? null, after: file.after?.lines ?? 0 }))
        .sort((a, b) => a.path.localeCompare(b.path));
}

const cycleKey = (cycle: readonly string[]): string => [...cycle].sort().join('\u0000');

/**
 * Cycles of `after` that are new: not a cycle before, nor part of a bigger
 * one (a cycle that lost a member is not new). A cycle that grew is new: the
 * commit dragged another module into it.
 */
export function newCycles(before: readonly (readonly string[])[], after: readonly (readonly string[])[]): string[][] {
    const known = before.map((cycle) => new Set(cycle));
    const keys = new Set(before.map(cycleKey));
    return after
        .filter((cycle) => !keys.has(cycleKey(cycle)) && !known.some((set) => cycle.every((node) => set.has(node))))
        .map((cycle) => [...cycle].sort());
}

/** What a metric trigger found in a commit, or null when it does not fire. */
export function evaluateMetricTrigger(trigger: AutomationTrigger, metrics: CommitMetrics): MetricFinding | null {
    if (trigger.kind !== 'metric') {
        return null;
    }
    const description = describeMetric(trigger.metric, trigger.threshold);
    if (trigger.metric === 'dependency-cycle') {
        // No "before" (the first measurement of a project) is a baseline, not a regression.
        if (!metrics.cyclesBefore || !metrics.cyclesAfter) {
            return null;
        }
        const cycles = newCycles(metrics.cyclesBefore, metrics.cyclesAfter);
        if (cycles.length === 0) {
            return null;
        }
        return { metric: trigger.metric, description, files: [...new Set(cycles.flat())].sort(), functions: [], fileLines: [], cycles };
    }
    if (trigger.metric === 'file-lines') {
        const fileLines = lineCrossings(metrics.files, trigger.threshold);
        return fileLines.length === 0 ? null : { metric: trigger.metric, description, files: fileLines.map((file) => file.path), functions: [], fileLines, cycles: [] };
    }
    const functions = complexityCrossings(metrics.files, trigger.threshold);
    if (functions.length === 0) {
        return null;
    }
    return { metric: trigger.metric, description, files: [...new Set(functions.map((fn) => fn.path))].sort(), functions, fileLines: [], cycles: [] };
}

/** What a host must measure for these triggers. */
export function measurementNeeds(triggers: readonly AutomationTrigger[]): { readonly functions: boolean; readonly lines: boolean; readonly cycles: boolean } {
    const metrics = triggers.flatMap((trigger) => (trigger.kind === 'metric' ? [trigger.metric] : []));
    return { functions: metrics.includes('complexity'), lines: metrics.includes('file-lines'), cycles: metrics.includes('dependency-cycle') };
}

/** Physical lines of a text (a final newline does not start another line). */
export function countLines(text: string): number {
    if (text.length === 0) {
        return 0;
    }
    const breaks = text.match(/\r\n|\r|\n/g)?.length ?? 0;
    return /(\r\n|\r|\n)$/.test(text) ? breaks : breaks + 1;
}

/** The `{functions}` text of a finding: one Markdown bullet per function, file or cycle. */
export function findingLines(finding: MetricFinding): string[] {
    switch (finding.metric) {
        case 'complexity':
            return finding.functions.map((fn) => `- \`${functionLabel(fn.name)}\` in \`${fn.path}\` (line ${fn.line}): cyclomatic complexity ${fn.before === null ? `${fn.after} (new function)` : formatChange(fn.before, fn.after)}`);
        case 'file-lines':
            return finding.fileLines.map((file) => `- \`${file.path}\`: ${file.before === null ? `${file.after} lines (new file)` : `${formatChange(file.before, file.after)} lines`}`);
        case 'dependency-cycle':
            return finding.cycles.map((cycle) => `- ${cycle.map((node) => `\`${node}\``).join(' <-> ')}`);
    }
}
