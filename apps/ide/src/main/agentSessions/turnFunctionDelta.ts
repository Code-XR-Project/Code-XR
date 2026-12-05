import path from 'node:path';
import type { FunctionMetricsSnapshot } from '@codexr/core/metrics/functionMetrics';
import { diffFunctionMetrics, type FunctionDelta } from '@codexr/core/metrics/functionMetricsDelta';

/**
 * #520 (O18): the per-function delta of one agent turn. Before the prompt the
 * runtime keeps the window's measured functions (FunctionMetricsService); once
 * the turn ends, the files it changed are re-measured right away (the
 * tracker's own re-measure on a change on disk is debounced, and skips files
 * it never knew, such as the ones the turn created) and the two sides are
 * diffed in the core. No scene is needed: only metrics of the folder, which
 * the window keeps after its scene closes.
 */

export interface TurnFile {
    readonly relativePath: string;
    readonly absolutePath: string;
    readonly deleted?: boolean;
}

export interface TurnFunctionDeltaInput {
    /** The window's metrics before the turn (null: nothing to compare with). */
    readonly baseline: FunctionMetricsSnapshot | null;
    readonly root: string;
    /** Paths the turn changed, relative to `root`. */
    readonly changed: readonly string[];
    /** Re-measures the files and resolves with the window's metrics after them (null: could not). */
    remeasure(files: readonly TurnFile[], signal: AbortSignal): Promise<FunctionMetricsSnapshot | null>;
    exists(absolutePath: string): Promise<boolean>;
    /** How long the re-measure may take before the delta is given up. */
    readonly timeoutMs: number;
    /** At most this many files are re-measured (a turn that rewrote the project is summarised by the analysis). */
    readonly maxFiles?: number;
}

/** The turn's function deltas, worst first; null when there was no baseline of this folder or the re-measure failed or timed out. */
export async function measureTurnFunctions(input: TurnFunctionDeltaInput): Promise<FunctionDelta[] | null> {
    const { baseline, root } = input;
    if (!baseline || baseline.root !== root) {
        return null;
    }
    const relative = [...new Set(input.changed.map((file) => file.replace(/\\/g, '/')).filter(Boolean))].sort().slice(0, input.maxFiles ?? 40);
    if (relative.length === 0) {
        return [];
    }
    const files = await Promise.all(relative.map(async (relativePath): Promise<TurnFile> => {
        const absolutePath = path.join(root, ...relativePath.split('/'));
        return (await input.exists(absolutePath)) ? { relativePath, absolutePath } : { relativePath, absolutePath, deleted: true };
    }));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs);
    try {
        const after = await input.remeasure(files, controller.signal);
        if (!after || after.root !== root) {
            return null;
        }
        return diffFunctionMetrics(baseline.files, after.files, relative);
    } finally {
        clearTimeout(timer);
    }
}
