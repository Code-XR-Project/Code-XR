/**
 * #520 (O18): what a change did to each function, and #527 (O25): which of
 * those changes pushed a function over a Problems limit. Shared by the Code-XR
 * IDE (the turn summary of an agent chat, the "+4 this turn" CodeLens, the
 * regression chip) and the VS Code extension, which can diff the same way
 * against git HEAD.
 *
 * Pure on purpose, like functionMetrics.ts: no `vscode`, no Node, no runtime
 * imports, because the IDE also loads it in its sandboxed renderer.
 */

import type { FileFunctionMetrics, FunctionMetric, MetricThresholds } from './functionMetrics';

/** The measurements of one function at one side of a change. */
export interface FunctionMeasure {
    readonly complexity: number;
    /** Lines of code (NLOC). */
    readonly lineCount: number;
    readonly parameters: number;
}

export type FunctionDeltaStatus = 'added' | 'removed' | 'changed';

/** One function a change added, removed or measurably changed. */
export interface FunctionDelta {
    /** Workspace-relative path, with forward slashes. */
    readonly path: string;
    readonly name: string;
    /** Where the function starts now (where it started, for a removed one). 1-based. */
    readonly lineStart: number;
    readonly status: FunctionDeltaStatus;
    /** Null for an added function. */
    readonly before: FunctionMeasure | null;
    /** Null for a removed function. */
    readonly after: FunctionMeasure | null;
}

function measure(fn: FunctionMetric): FunctionMeasure {
    return { complexity: fn.complexity, lineCount: fn.lineCount, parameters: fn.parameters };
}

/**
 * Whether a change of NLOC is worth a line of its own: at least 5 lines and
 * at least a quarter of what the function had (a 3-line tweak of a long
 * function is noise; doubling a short one is not).
 */
export function isNotableLineChange(before: number, after: number): boolean {
    const delta = Math.abs(after - before);
    return delta >= 5 && delta >= before / 4;
}

function differs(before: FunctionMeasure, after: FunctionMeasure): boolean {
    return before.complexity !== after.complexity
        || before.parameters !== after.parameters
        || isNotableLineChange(before.lineCount, after.lineCount);
}

/** A file's functions by name, each list in source order (overloads and anonymous functions share a name). */
function byName(functions: readonly FunctionMetric[]): Map<string, FunctionMetric[]> {
    const groups = new Map<string, FunctionMetric[]>();
    for (const fn of [...functions].sort((a, b) => a.lineStart - b.lineStart)) {
        groups.set(fn.name, [...(groups.get(fn.name) ?? []), fn]);
    }
    return groups;
}

function diffFile(path: string, before: readonly FunctionMetric[], after: readonly FunctionMetric[]): FunctionDelta[] {
    const was = byName(before);
    const now = byName(after);
    const out: FunctionDelta[] = [];
    for (const name of new Set([...was.keys(), ...now.keys()])) {
        const olds = was.get(name) ?? [];
        const news = now.get(name) ?? [];
        // Same name, same order: the n-th `render` before is the n-th after.
        for (let index = 0; index < Math.max(olds.length, news.length); index++) {
            const old = olds[index];
            const fresh = news[index];
            if (old && fresh) {
                const a = measure(old);
                const b = measure(fresh);
                if (differs(a, b)) {
                    out.push({ path, name, lineStart: fresh.lineStart, status: 'changed', before: a, after: b });
                }
            } else if (fresh) {
                out.push({ path, name, lineStart: fresh.lineStart, status: 'added', before: null, after: measure(fresh) });
            } else if (old) {
                out.push({ path, name, lineStart: old.lineStart, status: 'removed', before: measure(old), after: null });
            }
        }
    }
    return out;
}

const normalize = (path: string): string => path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

/** How much a delta raised the function's complexity (a new function raises it by all of it, a removed one lowers it). */
export function complexityChange(delta: FunctionDelta): number {
    return (delta.after?.complexity ?? 0) - (delta.before?.complexity ?? 0);
}

/**
 * The functions that differ between two measurements of a folder. `paths`
 * (relative, a folder standing for every file under it) limits the diff to
 * what a change touched; without it every file is compared. A function is
 * listed when its complexity or parameter count moved, or its NLOC moved
 * notably (`isNotableLineChange`). Sorted worst first: the biggest rise in
 * complexity, then path, then position.
 */
export function diffFunctionMetrics(
    before: readonly FileFunctionMetrics[],
    after: readonly FileFunctionMetrics[],
    paths?: readonly string[] | null,
): FunctionDelta[] {
    const was = new Map(before.map((file) => [normalize(file.path), file.functions]));
    const now = new Map(after.map((file) => [normalize(file.path), file.functions]));
    let files = [...new Set([...was.keys(), ...now.keys()])];
    if (paths) {
        const wanted = paths.map(normalize).filter(Boolean);
        files = files.filter((file) => wanted.some((path) => file === path || file.startsWith(`${path}/`)));
    }
    return files
        .flatMap((file) => diffFile(file, was.get(file) ?? [], now.get(file) ?? []))
        .sort((a, b) => complexityChange(b) - complexityChange(a) || a.path.localeCompare(b.path) || a.lineStart - b.lineStart);
}

/** The last segment of a path ("src/api.ts" -> "api.ts"). */
export function fileName(path: string): string {
    return normalize(path).split('/').pop() || path;
}

/** "route()" for a name the backend reports bare; a name that already ends in ")" is kept. */
export function functionLabel(name: string): string {
    const clean = name.replace(/[\u0000-\u001f\u007f`]+/g, ' ').trim() || 'function';
    return clean.endsWith(')') ? clean : `${clean}()`;
}

const signed = (value: number): string => (value > 0 ? `+${value}` : String(value));

/** "9 -> 13 (+4)", or "9" when it did not move. */
export function formatChange(before: number, after: number): string {
    return before === after ? String(after) : `${before} -> ${after} (${signed(after - before)})`;
}

/**
 * One delta as an English line, for an agent, a log or a host without
 * translations: "`route()` in api.ts: CCN 9 -> 13 (+4), NLOC 40 -> 62 (+22)",
 * "`parse()` in api.ts: new, CCN 6", "`old()` in api.ts: removed (CCN 3)".
 */
export function formatFunctionDelta(delta: FunctionDelta): string {
    const head = `\`${functionLabel(delta.name)}\` in ${fileName(delta.path)}`;
    if (!delta.before && delta.after) {
        return `${head}: new, CCN ${delta.after.complexity}, NLOC ${delta.after.lineCount}`;
    }
    if (delta.before && !delta.after) {
        return `${head}: removed (CCN ${delta.before.complexity})`;
    }
    const a = delta.before as FunctionMeasure;
    const b = delta.after as FunctionMeasure;
    const parts = [`CCN ${formatChange(a.complexity, b.complexity)}`];
    if (isNotableLineChange(a.lineCount, b.lineCount)) {
        parts.push(`NLOC ${formatChange(a.lineCount, b.lineCount)}`);
    }
    if (a.parameters !== b.parameters) {
        parts.push(`params ${formatChange(a.parameters, b.parameters)}`);
    }
    return `${head}: ${parts.join(', ')}`;
}

/** One line for a summary: "3 functions changed (1 new): CCN +7". */
export function functionDeltaSummary(deltas: readonly FunctionDelta[]): string {
    if (deltas.length === 0) {
        return 'No function changed.';
    }
    const added = deltas.filter((delta) => delta.status === 'added').length;
    const removed = deltas.filter((delta) => delta.status === 'removed').length;
    const kinds = [added > 0 ? `${added} new` : '', removed > 0 ? `${removed} removed` : ''].filter(Boolean);
    const ccn = deltas.reduce((sum, delta) => sum + complexityChange(delta), 0);
    return `${deltas.length} ${deltas.length === 1 ? 'function' : 'functions'} changed${kinds.length > 0 ? ` (${kinds.join(', ')})` : ''}${ccn !== 0 ? `: CCN ${signed(ccn)}` : ''}`;
}

/**
 * The delta a CodeLens over `fn` (measured now) should quote, from the
 * deltas of the last change: the one on the same function (same name, same
 * start line, else the only one of that name in the file). Null when the
 * function was not changed by it.
 */
export function deltaForFunction(deltas: readonly FunctionDelta[] | undefined, path: string, fn: FunctionMetric): FunctionDelta | null {
    if (!deltas || deltas.length === 0) {
        return null;
    }
    const target = normalize(path);
    const named = deltas.filter((delta) => delta.status !== 'removed' && normalize(delta.path) === target && delta.name === fn.name);
    return named.find((delta) => delta.lineStart === fn.lineStart) ?? (named.length === 1 ? named[0] ?? null : null);
}

// ---- #527 (O25): regressions over the Problems limits -----------------------

export type RegressionMetric = 'complexity' | 'lines' | 'parameters';

/** A function a change pushed over at least one limit it was within (or that arrived over it). */
export interface FunctionRegression {
    readonly delta: FunctionDelta;
    /** The limits it crossed, in this order: complexity, lines, parameters. */
    readonly crossed: readonly RegressionMetric[];
}

const METRIC_OF: Readonly<Record<RegressionMetric, { readonly value: (m: FunctionMeasure) => number; readonly limit: (t: MetricThresholds) => number }>> = {
    complexity: { value: (m) => m.complexity, limit: (t) => t.complexity },
    lines: { value: (m) => m.lineCount, limit: (t) => t.lines },
    parameters: { value: (m) => m.parameters, limit: (t) => t.parameters },
};

/**
 * The rule behind the regression chip: a delta whose function is now over a
 * Problems limit (a limit of 0 is off, as in `metricProblems`) and was not
 * over it before (a new function counts as within). A function that was
 * already over a limit is no regression of this change, even if it grew.
 */
export function functionRegressions(deltas: readonly FunctionDelta[], thresholds: MetricThresholds): FunctionRegression[] {
    const out: FunctionRegression[] = [];
    for (const delta of deltas) {
        const after = delta.after;
        if (!after) {
            continue;
        }
        const crossed = (Object.keys(METRIC_OF) as RegressionMetric[]).filter((metric) => {
            const { value, limit } = METRIC_OF[metric];
            const max = limit(thresholds);
            return max > 0 && value(after) > max && (!delta.before || value(delta.before) <= max);
        });
        if (crossed.length > 0) {
            out.push({ delta, crossed });
        }
    }
    return out;
}

/** The limit a regression crossed for one metric (for messages: "CCN 9 -> 13, limit 10"). */
export function regressionLimit(metric: RegressionMetric, thresholds: MetricThresholds): number {
    return METRIC_OF[metric].limit(thresholds);
}

/** A measure's value for one metric. */
export function measureValue(metric: RegressionMetric, value: FunctionMeasure): number {
    return METRIC_OF[metric].value(value);
}
