/**
 * The forecast's model: a logistic regression with L2 regularisation over
 * standardised features, fitted by full-batch gradient descent from a fixed
 * start, so the same history always gives the same coefficients. Small on
 * purpose: eleven numbers per question, each one readable as "this feature
 * pushes the odds up or down" (docs/forecast/README.md).
 */

export interface LogisticOptions {
    /** L2 strength on the weights (never on the intercept). */
    lambda?: number;
    iterations?: number;
    learningRate?: number;
}

export interface LogisticModel {
    mean: number[];
    std: number[];
    weights: number[];
    intercept: number;
}

export const LOGISTIC_DEFAULTS = Object.freeze({ lambda: 1, iterations: 600, learningRate: 0.5 });

export function sigmoid(z: number): number {
    if (z >= 0) {
        return 1 / (1 + Math.exp(-z));
    }
    const e = Math.exp(z);
    return e / (1 + e);
}

function standardisation(rows: ReadonlyArray<ReadonlyArray<number>>, width: number): { mean: number[]; std: number[] } {
    const mean = new Array<number>(width).fill(0);
    const std = new Array<number>(width).fill(0);
    for (const row of rows) {
        for (let j = 0; j < width; j += 1) { mean[j] += row[j]; }
    }
    for (let j = 0; j < width; j += 1) { mean[j] /= Math.max(1, rows.length); }
    for (const row of rows) {
        for (let j = 0; j < width; j += 1) { std[j] += (row[j] - mean[j]) ** 2; }
    }
    for (let j = 0; j < width; j += 1) {
        const value = Math.sqrt(std[j] / Math.max(1, rows.length));
        // A constant feature carries nothing: scale 1 keeps its z at 0.
        std[j] = value > 1e-9 ? value : 1;
    }
    return { mean, std };
}

export function standardise(model: Pick<LogisticModel, 'mean' | 'std'>, x: ReadonlyArray<number>): number[] {
    return x.map((value, j) => (value - model.mean[j]) / model.std[j]);
}

export function fitLogistic(
    rows: ReadonlyArray<ReadonlyArray<number>>,
    y: ReadonlyArray<number>,
    options: LogisticOptions = {},
): LogisticModel {
    const width = rows[0]?.length ?? 0;
    const n = rows.length;
    const { mean, std } = standardisation(rows, width);
    const lambda = options.lambda ?? LOGISTIC_DEFAULTS.lambda;
    const iterations = options.iterations ?? LOGISTIC_DEFAULTS.iterations;
    const rate = options.learningRate ?? LOGISTIC_DEFAULTS.learningRate;
    // Flat standardised matrix: no allocation inside the loop.
    const z = new Float64Array(n * width);
    rows.forEach((row, i) => {
        for (let j = 0; j < width; j += 1) { z[i * width + j] = (row[j] - mean[j]) / std[j]; }
    });
    const positives = y.reduce((sum, value) => sum + value, 0);
    const base = Math.min(1 - 1e-6, Math.max(1e-6, positives / Math.max(1, n)));
    const weights = new Float64Array(width);
    // Start at the base rate's log-odds: a fixed, sensible start.
    let intercept = Math.log(base / (1 - base));
    const gradient = new Float64Array(width);
    for (let step = 0; step < iterations && n > 0; step += 1) {
        const gradientIntercept = accumulateGradient(z, y, weights, intercept, gradient);
        intercept -= rate * gradientIntercept / n;
        for (let j = 0; j < width; j += 1) {
            weights[j] -= rate * (gradient[j] / n + (lambda / n) * weights[j]);
        }
    }
    return { mean, std, weights: Array.from(weights), intercept };
}

/** Fills `gradient` with the log-loss gradient of the weights; returns the intercept's. */
function accumulateGradient(z: Float64Array, y: ReadonlyArray<number>, weights: Float64Array, intercept: number, gradient: Float64Array): number {
    const width = weights.length;
    gradient.fill(0);
    let gradientIntercept = 0;
    for (let i = 0; i < y.length; i += 1) {
        let logit = intercept;
        const offset = i * width;
        for (let j = 0; j < width; j += 1) { logit += weights[j] * z[offset + j]; }
        const error = sigmoid(logit) - y[i];
        gradientIntercept += error;
        for (let j = 0; j < width; j += 1) { gradient[j] += error * z[offset + j]; }
    }
    return gradientIntercept;
}

/** Each feature's share of the log-odds: coefficient x standardised value. */
export function contributions(model: LogisticModel, x: ReadonlyArray<number>): number[] {
    return standardise(model, x).map((value, j) => model.weights[j] * value);
}

export function predictLogistic(model: LogisticModel, x: ReadonlyArray<number>): number {
    return sigmoid(contributions(model, x).reduce((sum, value) => sum + value, model.intercept));
}
