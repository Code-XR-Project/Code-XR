/**
 * #514 (O12): "Ask the agent about a hotspot". The prompt a host drafts in its
 * agent chat when the person asks about a measured function (a CodeLens, a
 * Problems row, the editor's context menu, the top hotspot of the project).
 *
 * Pure and host-neutral on purpose: no `vscode`, no Node, no DOM and no
 * runtime imports, because the Code-XR IDE loads it in its sandboxed renderer
 * and the VS Code extension's chat can reuse it as is. The prompt text is
 * English whatever the display language: it is addressed to the agent, not
 * shown as UI. Hosts only pick the function and insert the draft (never send it).
 */

import type { FileFunctionMetrics, FunctionMetric, MetricThresholds } from '../metrics/functionMetrics';

/** What the person wants the agent to do with the function. */
export type HotspotIntent = 'explain' | 'refactor' | 'tests';

/** The intents in the order menus offer them; the default first. */
export const HOTSPOT_INTENTS: readonly HotspotIntent[] = ['refactor', 'explain', 'tests'];

export const DEFAULT_HOTSPOT_INTENT: HotspotIntent = 'refactor';

export function isHotspotIntent(value: unknown): value is HotspotIntent {
    return typeof value === 'string' && (HOTSPOT_INTENTS as readonly string[]).includes(value);
}

/** One measured function, where it is and what it measured. */
export interface HotspotTarget {
    /** Workspace-relative path, with forward slashes. */
    readonly path: string;
    readonly name: string;
    /** 1-based, inclusive. */
    readonly lineStart: number;
    readonly lineEnd: number;
    /** Cyclomatic complexity (CCN). */
    readonly complexity: number;
    /** Lines of code (NLOC). */
    readonly lineCount: number;
    readonly parameters: number;
}

export function hotspotTarget(path: string, fn: FunctionMetric): HotspotTarget {
    return {
        path: path.replace(/\\/g, '/'),
        name: fn.name,
        lineStart: fn.lineStart,
        lineEnd: Math.max(fn.lineStart, fn.lineEnd),
        complexity: fn.complexity,
        lineCount: fn.lineCount,
        parameters: fn.parameters,
    };
}

/**
 * The function a line belongs to: the innermost (shortest) one whose range
 * holds it, so a nested function wins over the one around it. Null outside
 * every measured function.
 */
export function functionAtLine(functions: readonly FunctionMetric[], line: number): FunctionMetric | null {
    let best: FunctionMetric | null = null;
    for (const fn of functions) {
        const end = Math.max(fn.lineStart, fn.lineEnd);
        if (line >= fn.lineStart && line <= end && (!best || end - fn.lineStart < Math.max(best.lineStart, best.lineEnd) - best.lineStart)) {
            best = fn;
        }
    }
    return best;
}

/**
 * The function a metric problem is about: metric problems sit on the
 * function's first line (`metricProblems`), so the function of `path` that
 * starts on `line`, else the innermost one holding it.
 */
export function functionForProblem(files: readonly FileFunctionMetrics[], path: string, line: number): HotspotTarget | null {
    const file = files.find((candidate) => candidate.path === path);
    if (!file) {
        return null;
    }
    const fn = file.functions.find((candidate) => candidate.lineStart === line) ?? functionAtLine(file.functions, line);
    return fn ? hotspotTarget(file.path, fn) : null;
}

/**
 * The project's top hotspot: the most complex measured function (CCN), ties
 * broken by length (NLOC), then parameters, then path and name so the answer
 * is stable. Null when nothing has been measured.
 */
export function topHotspot(files: readonly FileFunctionMetrics[]): HotspotTarget | null {
    let best: HotspotTarget | null = null;
    for (const file of files) {
        for (const fn of file.functions) {
            const candidate = hotspotTarget(file.path, fn);
            if (!best || compareHotspots(candidate, best) < 0) {
                best = candidate;
            }
        }
    }
    return best;
}

/** The `limit` hottest measured functions, hottest first (same order as `topHotspot`). */
export function topHotspots(files: readonly FileFunctionMetrics[], limit = 10): HotspotTarget[] {
    const all = files.flatMap((file) => file.functions.map((fn) => hotspotTarget(file.path, fn)));
    return all.sort(compareHotspots).slice(0, Math.max(0, limit));
}

/**
 * A host's text for the prompt library's `{{hotspots}}` from its measured
 * functions (a host with no backend hotspot query, like the VS Code
 * extension): one Markdown bullet per function. Empty when nothing was measured.
 */
export function hotspotListText(files: readonly FileFunctionMetrics[], limit = 10): string {
    return topHotspots(files, limit)
        .map((target) => `- ${codeSpan(target.name)} in ${codeSpan(target.path)} (${lineRange(target)}): CCN ${target.complexity}, NLOC ${target.lineCount}, ${target.parameters} parameters`)
        .join('\n');
}

/** Negative when `a` is the hotter of the two. */
export function compareHotspots(a: HotspotTarget, b: HotspotTarget): number {
    return (b.complexity - a.complexity)
        || (b.lineCount - a.lineCount)
        || (b.parameters - a.parameters)
        || a.path.localeCompare(b.path)
        || a.name.localeCompare(b.name)
        || a.lineStart - b.lineStart;
}

/** Text from a report (a path, a function name) on one line, without control characters. */
function oneLine(text: string): string {
    return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A Markdown code span that survives backticks in the text. */
export function codeSpan(text: string): string {
    const clean = oneLine(text) || '?';
    const longest = Math.max(0, ...(clean.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    const pad = longest > 0 || clean.startsWith('`') || clean.endsWith('`') ? ' ' : '';
    return `${fence}${pad}${clean}${pad}${fence}`;
}

function lineRange(target: HotspotTarget): string {
    return target.lineEnd > target.lineStart ? `lines ${target.lineStart}-${target.lineEnd}` : `line ${target.lineStart}`;
}

function limitNote(value: number, limit: number | undefined): string {
    return limit !== undefined && limit > 0 ? (value > limit ? ` (over the limit of ${limit})` : ` (limit ${limit})`) : '';
}

/** The measurements, one Markdown bullet each. */
export function metricLines(target: HotspotTarget, thresholds?: MetricThresholds): string[] {
    return [
        `- Cyclomatic complexity (CCN): ${target.complexity}${limitNote(target.complexity, thresholds?.complexity)}`,
        `- Lines of code (NLOC): ${target.lineCount}${limitNote(target.lineCount, thresholds?.lines)}`,
        `- Parameters: ${target.parameters}${limitNote(target.parameters, thresholds?.parameters)}`,
    ];
}

const REQUESTS: Readonly<Record<HotspotIntent, { readonly ask: (fn: string, where: string) => string; readonly how: readonly string[] }>> = {
    explain: {
        ask: (fn, where) => `Explain what the function ${fn} in ${where} does.`,
        how: [
            'Walk through its control flow and its inputs and outputs, point out which branches make it complex, and say where it could be simplified.',
            'Do not change any files.',
        ],
    },
    refactor: {
        ask: (fn, where) => `Refactor the function ${fn} in ${where} to reduce its complexity.`,
        how: [
            'Keep its behaviour and its public signature unchanged. Split it into smaller, well-named functions, flatten nested conditions and remove duplication where that helps.',
            'Explain each change, and run the project\'s existing tests afterwards if there are any.',
        ],
    },
    tests: {
        ask: (fn, where) => `Add unit tests for the function ${fn} in ${where}.`,
        how: [
            'Cover each of its independent paths (its cyclomatic complexity is the number to aim for) and its edge cases, using the project\'s existing test framework and conventions.',
            'Do not change the function itself; tell me if something in it looks like a bug.',
        ],
    },
};

/**
 * The draft for one function and one intent: what to do, where (path and
 * line range), the measurements, and how. English Markdown, ready to edit.
 * `note` (#586): one sentence on why it is suggested now, after the request.
 */
export function hotspotPrompt(target: HotspotTarget, intent: HotspotIntent = DEFAULT_HOTSPOT_INTENT, thresholds?: MetricThresholds, note?: string): string {
    const request = REQUESTS[isHotspotIntent(intent) ? intent : DEFAULT_HOTSPOT_INTENT];
    const where = `${codeSpan(target.path)} (${lineRange(target)})`;
    return [
        request.ask(codeSpan(target.name), where),
        ...(note ? [note] : []),
        '',
        'Code-XR measured it as:',
        ...metricLines(target, thresholds),
        '',
        ...request.how,
    ].join('\n');
}
