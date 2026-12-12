/**
 * #948 (M8): the Code-XR metric impact of a text change to one file, before
 * it is applied: total cyclomatic complexity, lines of code and function
 * count before and after, the functions that moved, and the ones the change
 * pushes past the hotspot threshold.
 *
 * Shared by the Code-XR IDE (the permission card of an agent's pending edit)
 * and the VS Code extension ("Code-XR: Show Metric Impact of Unsaved
 * Changes", the dirty buffer against the saved file). The numbers are #946's
 * two-versions primitive (`core/metrics/fileVersionMetrics.ts`, the same the
 * branch compare uses); `metricImpactRunner.ts` measures them with a timeout.
 * This half is pure (no `vscode`, no Node, no DOM), so the IDE's renderer
 * draws the result with it.
 */

import type { FileVersionDelta } from '../metrics/fileVersionMetrics';
import { complexityChange, type FunctionDelta } from '../metrics/functionMetricsDelta';

/** What measuring a change came to; never thrown, so a host can always say why there are no numbers. */
export type MetricImpactResult =
    | { readonly status: 'ready'; readonly impact: FileVersionDelta }
    /** The file's language is not one the backend measures. */
    | { readonly status: 'unsupported' }
    /** Not measured: the backend is not set up, failed, did not answer in time, or the text is too large. */
    | { readonly status: 'unavailable'; readonly reason: 'timeout' | 'error' | 'too-large'; readonly message?: string };

/**
 * The functions a change pushes past `threshold` (complexity above it after,
 * at or under it before, or a new function above it), worst first. A
 * threshold of 0 names none.
 */
export function crossedHotspots(functions: readonly FunctionDelta[], threshold: number): FunctionDelta[] {
    if (threshold <= 0) {
        return [];
    }
    return functions.filter((delta) => delta.after !== null
        && delta.after.complexity > threshold
        && (delta.before === null || delta.before.complexity <= threshold)
        && complexityChange(delta) > 0);
}

/** A signed change as a card writes it: "+3", "-12", "0". */
export function formatSigned(delta: number): string {
    return delta > 0 ? `+${delta}` : String(delta);
}

/**
 * The file after an agent's edit, from what its tool call carries:
 * - `oldText` null: a write (a new file, or the whole file replaced);
 * - `oldText` equal to the whole file: a full replacement;
 * - else the edit replaces the first occurrence of `oldText` (the snippet an
 *   Edit call names; agents require it to be unique). A snippet with LF line
 *   ends still matches a CRLF file.
 * `before` is null when the file does not exist yet. The result is null when
 * `oldText` is not in the file (it moved on since the agent read it).
 */
export function applyPendingEdit(current: string | null, oldText: string | null, newText: string): { readonly before: string | null; readonly after: string } | null {
    if (oldText === null || oldText === (current ?? '')) {
        return { before: current, after: newText };
    }
    if (current === null || oldText === '') {
        return null;
    }
    let target = oldText;
    let replacement = newText;
    let at = current.indexOf(target);
    if (at < 0 && current.includes('\r\n')) {
        target = oldText.replace(/\r?\n/gu, '\r\n');
        replacement = newText.replace(/\r?\n/gu, '\r\n');
        at = current.indexOf(target);
    }
    if (at < 0) {
        return null;
    }
    return { before: current, after: current.slice(0, at) + replacement + current.slice(at + target.length) };
}

/** The words of the one-line impact summary; `{…}` placeholders are replaced. English by default. */
export interface MetricImpactLabels {
    /** `{delta}`, `{before}`, `{after}`. */
    readonly complexity: string;
    /** `{delta}`. */
    readonly codeLines: string;
    /** `{delta}`. */
    readonly functions: string;
    /** `{names}`: the functions pushed past the threshold. */
    readonly hotspots: string;
    readonly unchanged: string;
}

export const DEFAULT_METRIC_IMPACT_LABELS: MetricImpactLabels = {
    complexity: 'Complexity {delta} ({before} to {after})',
    codeLines: 'lines of code {delta}',
    functions: 'functions {delta}',
    hotspots: 'Past the complexity limit: {names}',
    unchanged: 'No change to complexity, lines of code or functions',
};

/**
 * "Complexity +3 (12 to 15) · lines of code +8 · functions +1", then the
 * hotspots line when a function crossed the threshold. One line per entry.
 */
export function metricImpactSummary(impact: FileVersionDelta, threshold: number, labels: MetricImpactLabels = DEFAULT_METRIC_IMPACT_LABELS): string[] {
    const before = impact.before ?? { complexity: 0, codeLines: 0, functions: 0 };
    const after = impact.after ?? { complexity: 0, codeLines: 0, functions: 0 };
    const moved = before.complexity !== after.complexity || before.codeLines !== after.codeLines || before.functions !== after.functions;
    const lines = [moved
        ? [
            labels.complexity.replace('{delta}', formatSigned(after.complexity - before.complexity)).replace('{before}', String(before.complexity)).replace('{after}', String(after.complexity)),
            labels.codeLines.replace('{delta}', formatSigned(after.codeLines - before.codeLines)),
            labels.functions.replace('{delta}', formatSigned(after.functions - before.functions)),
        ].join(' · ')
        : labels.unchanged];
    const hot = crossedHotspots(impact.functions, threshold);
    if (hot.length > 0) {
        lines.push(labels.hotspots.replace('{names}', hot.map((delta) => `${delta.name} (${delta.before?.complexity ?? 0} to ${delta.after?.complexity ?? 0})`).join(', ')));
    }
    return lines;
}
