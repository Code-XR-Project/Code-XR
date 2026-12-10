/**
 * The v2 forecast model (#626): gradient-boosted decision stumps on the
 * logistic loss. Every round adds one stump (a single threshold on a single
 * feature, two leaf values), so the fitted model is additive: one step
 * function per feature, summed with an intercept into the log-odds. That is
 * what keeps it explainable building by building: a file's prediction is the
 * intercept plus one number per feature, and those numbers are the reasons.
 *
 * Deterministic: thresholds come from the training values (no sampling), the
 * best split is the first one with the largest gain in feature then bin
 * order, and every sum runs in a fixed order (docs/forecast/README.md).
 */
import { sigmoid } from './forecastModel';

export interface StumpOptions {
    /** Boosting rounds (one stump each). */
    rounds?: number;
    /** Shrinkage applied to every leaf value. */
    learningRate?: number;
    /** L2 penalty on the leaf values (Newton step denominator). */
    lambda?: number;
    /** Candidate thresholds per feature at most (quantiles of the training values). */
    maxBins?: number;
    /** The smallest hessian sum a leaf may have: stops splits on a handful of samples. */
    minLeafHessian?: number;
}

export const STUMP_DEFAULTS = Object.freeze({ rounds: 150, learningRate: 0.1, lambda: 1, maxBins: 24, minLeafHessian: 3 });

export interface StumpModel {
    intercept: number;
    /** Per feature: the ascending thresholds (a value <= thresholds[b] falls in bin b or lower). */
    thresholds: number[][];
    /** Per feature: the summed leaf value of each bin (thresholds.length + 1 bins). */
    tables: number[][];
    /** Per feature: the training mean of its table value, so contributions are centred on the average file. */
    centre: number[];
    /** Stumps added (rounds that found a useful split). */
    stumps: number;
}

/** Candidate thresholds of one feature: midpoints between distinct values, thinned to quantiles. */
export function candidateThresholds(values: ReadonlyArray<number>, maxBins: number): number[] {
    const sorted = Float64Array.from(values).sort();
    const distinct: number[] = [];
    for (const value of sorted) {
        if (!distinct.length || value !== distinct[distinct.length - 1]) { distinct.push(value); }
    }
    if (distinct.length < 2) {
        return [];
    }
    const midpoints = distinct.slice(1).map((value, i) => (distinct[i] + value) / 2);
    if (midpoints.length <= maxBins) {
        return midpoints;
    }
    // Quantile cut points over the samples, snapped to the distinct-value midpoints.
    const chosen: number[] = [];
    for (let q = 1; q <= maxBins; q += 1) {
        const value = sorted[Math.min(sorted.length - 1, Math.floor((q / (maxBins + 1)) * sorted.length))];
        const index = upperBound(distinct, value) - 1;
        const cut = midpoints[Math.min(midpoints.length - 1, Math.max(0, index))];
        if (!chosen.length || cut > chosen[chosen.length - 1]) { chosen.push(cut); }
    }
    return chosen;
}

/** The first index whose value is greater than `value` (arrays sorted ascending). */
function upperBound(sorted: ReadonlyArray<number>, value: number): number {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (sorted[mid] <= value) { low = mid + 1; } else { high = mid; }
    }
    return low;
}

/** The bin of a value: how many thresholds lie strictly below it. */
export function binOf(thresholds: ReadonlyArray<number>, value: number): number {
    let low = 0;
    let high = thresholds.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (thresholds[mid] < value) { low = mid + 1; } else { high = mid; }
    }
    return low;
}

interface Split { feature: number; bin: number; gain: number; left: number; right: number }

/** The best split of one feature's bins, given the totals, or null when none gains anything. */
interface Gradients { g: Float64Array; h: Float64Array }
interface SplitSettings { lambda: number; minLeafHessian: number }

function bestSplitOf(
    bins: { feature: number; column: Uint8Array; count: number }, { g, h }: Gradients,
    totals: { g: number; h: number; parent: number }, { lambda, minLeafHessian }: SplitSettings,
): Split | null {
    const { feature, column, count } = bins;
    const sumG = new Float64Array(count);
    const sumH = new Float64Array(count);
    for (let i = 0; i < column.length; i += 1) { sumG[column[i]] += g[i]; sumH[column[i]] += h[i]; }
    let best: Split | null = null;
    let leftG = 0;
    let leftH = 0;
    for (let b = 0; b < count - 1; b += 1) {
        leftG += sumG[b];
        leftH += sumH[b];
        const rightG = totals.g - leftG;
        const rightH = totals.h - leftH;
        if (leftH < minLeafHessian || rightH < minLeafHessian) { continue; }
        const gain = (leftG * leftG) / (leftH + lambda) + (rightG * rightG) / (rightH + lambda) - totals.parent;
        if (gain > 1e-9 && (!best || gain > best.gain)) {
            best = { feature, bin: b, gain, left: -leftG / (leftH + lambda), right: -rightG / (rightH + lambda) };
        }
    }
    return best;
}

/** The best stump on the current gradients (first feature wins a tie), or null when no split gains anything. */
function bestSplit(bins: Uint8Array[], binCounts: number[], gradients: Gradients, settings: SplitSettings): Split | null {
    const { g, h } = gradients;
    const lambda = settings.lambda;
    let totalG = 0;
    let totalH = 0;
    for (let i = 0; i < g.length; i += 1) { totalG += g[i]; totalH += h[i]; }
    const totals = { g: totalG, h: totalH, parent: (totalG * totalG) / (totalH + lambda) };
    let best: Split | null = null;
    for (let j = 0; j < bins.length; j += 1) {
        const split = binCounts[j] < 2 ? null : bestSplitOf({ feature: j, column: bins[j], count: binCounts[j] }, gradients, totals, settings);
        if (split && (!best || split.gain > best.gain)) { best = split; }
    }
    return best;
}

/** Thresholds and the bin of every training value, per feature. */
function binFeatures(rows: ReadonlyArray<ReadonlyArray<number>>, width: number, maxBins: number): { thresholds: number[][]; bins: Uint8Array[] } {
    const thresholds: number[][] = [];
    const bins: Uint8Array[] = [];
    for (let j = 0; j < width; j += 1) {
        const cuts = candidateThresholds(rows.map((row) => row[j]), maxBins);
        thresholds.push(cuts);
        bins.push(Uint8Array.from(rows, (row) => binOf(cuts, row[j])));
    }
    return { thresholds, bins };
}

/** Log-loss gradient and hessian of every sample at the current logits. */
function gradients(logits: Float64Array, y: ReadonlyArray<number>, g: Float64Array, h: Float64Array): void {
    for (let i = 0; i < logits.length; i += 1) {
        const p = sigmoid(logits[i]);
        g[i] = p - y[i];
        h[i] = Math.max(1e-6, p * (1 - p));
    }
}

function resolveOptions(options: StumpOptions): Required<StumpOptions> {
    return {
        rounds: options.rounds ?? STUMP_DEFAULTS.rounds,
        learningRate: options.learningRate ?? STUMP_DEFAULTS.learningRate,
        lambda: options.lambda ?? STUMP_DEFAULTS.lambda,
        maxBins: Math.min(250, options.maxBins ?? STUMP_DEFAULTS.maxBins),
        minLeafHessian: options.minLeafHessian ?? STUMP_DEFAULTS.minLeafHessian,
    };
}

export function fitStumps(rows: ReadonlyArray<ReadonlyArray<number>>, y: ReadonlyArray<number>, options: StumpOptions = {}): StumpModel {
    const n = rows.length;
    const { rounds, learningRate: rate, lambda, maxBins, minLeafHessian } = resolveOptions(options);
    const { thresholds, bins } = binFeatures(rows, rows[0]?.length ?? 0, maxBins);
    const binCounts = thresholds.map((cuts) => cuts.length + 1);
    const tables = binCounts.map((count) => new Array<number>(count).fill(0));
    const positives = y.reduce((sum, value) => sum + value, 0);
    const base = Math.min(1 - 1e-6, Math.max(1e-6, positives / Math.max(1, n)));
    const intercept = Math.log(base / (1 - base));
    const logits = new Float64Array(n).fill(intercept);
    const g = new Float64Array(n);
    const h = new Float64Array(n);
    let stumps = 0;
    for (let round = 0; round < rounds && n > 0; round += 1) {
        gradients(logits, y, g, h);
        const split = bestSplit(bins, binCounts, { g, h }, { lambda, minLeafHessian });
        if (!split) { break; }
        stumps += 1;
        const leaf = (bin: number): number => rate * (bin <= split.bin ? split.left : split.right);
        const table = tables[split.feature];
        for (let b = 0; b < table.length; b += 1) { table[b] += leaf(b); }
        const column = bins[split.feature];
        for (let i = 0; i < n; i += 1) { logits[i] += leaf(column[i]); }
    }
    const centre = tables.map((table, j) => (n ? bins[j].reduce((sum, bin) => sum + table[bin], 0) / n : 0));
    return { intercept, thresholds, tables, centre, stumps };
}

/** Each feature's share of the log-odds, relative to the average training file. */
export function stumpContributions(model: StumpModel, x: ReadonlyArray<number>): number[] {
    return model.tables.map((table, j) => table[binOf(model.thresholds[j], x[j])] - model.centre[j]);
}

export function predictStumps(model: StumpModel, x: ReadonlyArray<number>): number {
    let logit = model.intercept;
    for (let j = 0; j < model.tables.length; j += 1) {
        logit += model.tables[j][binOf(model.thresholds[j], x[j])];
    }
    return sigmoid(logit);
}

/** The intercept a reader sees: the log-odds of the average file (intercept plus the centres). */
export function stumpBaseLogit(model: StumpModel): number {
    return model.centre.reduce((sum, value) => sum + value, model.intercept);
}
