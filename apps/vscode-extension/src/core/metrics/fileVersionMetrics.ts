import { parseFunctionMetrics, type FileFunctionMetrics } from './functionMetrics';
import { diffFunctionMetrics, type FunctionDelta } from './functionMetricsDelta';

/**
 * #946 (M6), reused by #948: the metrics of two versions of the same files
 * (a base and a new text), compared. One backend `functions` run measures
 * both versions at once from a temporary folder holding them side by side,
 * `b/<path>` (before) and `h/<path>` (after); fileVersionMeasure.ts writes
 * that folder and runs the backend, this module reads its answer.
 *
 * Pure on purpose (no Node, no `vscode`): the Code-XR IDE's renderer may load
 * it, and the VS Code extension shares it.
 */

/** One version of a file, as the backend's functions mode measures it. */
export interface FileSideMetrics {
    /** The sum of the functions' cyclomatic complexity. */
    readonly complexity: number;
    /** Lines of code (the analyser's NLOC of the whole file). */
    readonly codeLines: number;
    readonly functions: number;
}

/** The same tones as the turn rail (core/agent-transcript/turnNavigator): complexity decides, lines and counts alone are neutral. */
export type MetricDeltaTone = 'worse' | 'better' | 'neutral' | 'unmeasured';

/** Two versions of one file: null text where the file does not exist (added: no before; deleted: no after). */
export interface FileVersions {
    /** Relative, forward slashes; decides the language (by extension). */
    readonly path: string;
    /** The path of the before version, when the file was renamed. */
    readonly oldPath?: string | null;
    readonly before: string | null;
    readonly after: string | null;
}

export interface FileVersionDelta {
    readonly path: string;
    /** False when the analyser read neither version (a language it does not cover, a text file). */
    readonly measured: boolean;
    readonly before: FileSideMetrics | null;
    readonly after: FileSideMetrics | null;
    /** `after - before`, a missing side counting as zero; null when not measured. */
    readonly delta: FileSideMetrics | null;
    readonly tone: MetricDeltaTone;
    /** The functions that changed, worst first (core/metrics/functionMetricsDelta), paths as `path`. */
    readonly functions: readonly FunctionDelta[];
}

/** The two sides' folders inside the temporary folder. */
export const BEFORE_DIR = 'b';
export const AFTER_DIR = 'h';

export const ZERO_METRICS: FileSideMetrics = { complexity: 0, codeLines: 0, functions: 0 };

function count(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

/**
 * The backend's `functions` payload (one entry per file, `relativePath` from
 * the temporary folder) as per-file sides under `prefix` (BEFORE_DIR or
 * AFTER_DIR), keyed by the path below it. Entries the analyser could not read
 * (a `status` other than success) are left out.
 */
export function parseSideMetrics(payload: unknown, prefix: string): Map<string, FileSideMetrics> {
    const sides = new Map<string, FileSideMetrics>();
    const lead = `${prefix}/`;
    for (const entry of Array.isArray(payload) ? payload : []) {
        const record = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
        const relative = typeof record['relativePath'] === 'string' ? record['relativePath'].replace(/\\/g, '/') : '';
        const readable = record['status'] === undefined || record['status'] === 'success';
        if (readable && relative.startsWith(lead)) {
            sides.set(relative.slice(lead.length), sideOf(record));
        }
    }
    return sides;
}

/** One file entry's totals: complexity summed over its functions, NLOC (the functions' when the file's is missing). */
function sideOf(record: Record<string, unknown>): FileSideMetrics {
    const functions = Array.isArray(record['functions']) ? record['functions'].filter((fn): fn is Record<string, unknown> => !!fn && typeof fn === 'object') : [];
    const complexity = functions.reduce((sum, fn) => sum + count(fn['complexity']), 0);
    const codeLines = typeof record['nloc'] === 'number' ? count(record['nloc']) : functions.reduce((sum, fn) => sum + count(fn['lineCount']), 0);
    return { complexity, codeLines, functions: functions.length };
}

/** The per-function metrics of one side, paths below `prefix`. */
export function sideFunctions(payload: unknown, prefix: string): FileFunctionMetrics[] {
    const lead = `${prefix}/`;
    return parseFunctionMetrics(payload)
        .filter((file) => file.path.startsWith(lead))
        .map((file) => ({ path: file.path.slice(lead.length), functions: file.functions }));
}

export function subtractMetrics(after: FileSideMetrics | null, before: FileSideMetrics | null): FileSideMetrics {
    const a = after ?? ZERO_METRICS;
    const b = before ?? ZERO_METRICS;
    return { complexity: a.complexity - b.complexity, codeLines: a.codeLines - b.codeLines, functions: a.functions - b.functions };
}

export function addMetrics(sum: FileSideMetrics, side: FileSideMetrics | null): FileSideMetrics {
    return side ? { complexity: sum.complexity + side.complexity, codeLines: sum.codeLines + side.codeLines, functions: sum.functions + side.functions } : sum;
}

/** Complexity decides the tone (as on the turn rail); lines and counts alone are neutral. */
export function deltaTone(delta: FileSideMetrics | null): MetricDeltaTone {
    if (!delta) {
        return 'unmeasured';
    }
    return delta.complexity > 0 ? 'worse' : delta.complexity < 0 ? 'better' : 'neutral';
}

/**
 * Each file's delta from the backend's answer about the temporary folder:
 * `before` is read under BEFORE_DIR at the old path (a rename), `after`
 * under AFTER_DIR at the new one. A version given as null has no metrics.
 */
export function fileVersionDeltas(versions: readonly FileVersions[], payload: unknown): FileVersionDelta[] {
    const before = parseSideMetrics(payload, BEFORE_DIR);
    const after = parseSideMetrics(payload, AFTER_DIR);
    const functionsBefore = sideFunctions(payload, BEFORE_DIR);
    const functionsAfter = sideFunctions(payload, AFTER_DIR);
    return versions.map((version) => {
        const oldPath = version.oldPath ?? version.path;
        const was = version.before === null ? null : before.get(oldPath) ?? null;
        const now = version.after === null ? null : after.get(version.path) ?? null;
        if (!was && !now) {
            return { path: version.path, measured: false, before: null, after: null, delta: null, tone: 'unmeasured', functions: [] };
        }
        const delta = subtractMetrics(now, was);
        const oldFunctions = version.before === null ? [] : functionsBefore.filter((file) => file.path === oldPath).map((file) => ({ path: version.path, functions: file.functions }));
        const newFunctions = version.after === null ? [] : functionsAfter.filter((file) => file.path === version.path);
        return { path: version.path, measured: true, before: was, after: now, delta, tone: deltaTone(delta), functions: diffFunctionMetrics(oldFunctions, newFunctions, [version.path]) };
    });
}
