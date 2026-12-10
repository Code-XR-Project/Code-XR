/**
 * Builds the forecast dataset the XR runtime draws (ForecastDataset):
 * mines the history, back-tests a model per question on the last window it
 * can still check, refits on everything and forecasts the window to come.
 *
 *   windows   0 .. K-1 (oldest to newest)
 *   back-test for each of the last BACKTEST_FOLDS t <= K-2: train on 0..t-1,
 *             score the files at the end of t against window t+1, average
 *   forecast  train on t = 0..K-2, score the present (end of window K-1)
 */
import {
    FORECAST_FEATURES,
    type ForecastBacktest,
    type ForecastCommit,
    type ForecastDataset,
    type ForecastFeatureId,
    type ForecastFile,
    type ForecastModelSummary,
    type ForecastReason,
    type ForecastTarget,
    type ForecastWeather,
} from './forecastModels';
import { mineForecastHistory, samplesFor, type ForecastMinerOptions, type ForecastMining, type ForecastSampleRow } from './forecastMiner';
import { contributions, fitLogistic, predictLogistic, type LogisticModel, type LogisticOptions } from './forecastModel';
import { areaUnderCurve, precisionAtK, rankItems, recallAtK, type ScoredItem } from './forecastMetrics';

/** The windows the forecast needs: two to train the back-test on, one to check it, the present. */
export const MIN_FORECAST_WINDOWS = 4;
const TOP_K = 10;
const REASONS_PER_FILE = 3;
const FEATURE_INDEX = Object.fromEntries(FORECAST_FEATURES.map((feature, index) => [feature.id, index])) as Record<ForecastFeatureId, number>;

/** Source files the city shows: the languages the analyzer reads, plus markup and styles. */
const CODE_EXTENSIONS = new Set([
    'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'py', 'java', 'kt', 'kts', 'scala', 'groovy',
    'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'cs', 'go', 'rs', 'rb', 'php', 'swift', 'm', 'mm',
    'lua', 'r', 'jl', 'dart', 'vue', 'svelte', 'sh', 'bash', 'ps1', 'erl', 'ex', 'exs', 'hs', 'ml',
    'fs', 'clj', 'pl', 'css', 'scss', 'less', 'html', 'sql',
]);

export function isForecastCodePath(path: string): boolean {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    if (dot <= 0 || /\.min\.[cm]?js$/i.test(name)) {
        return false;
    }
    return CODE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export interface ForecastFileMetrics {
    loc: number;
    complexity?: number;
}

export interface ForecastBuildInput {
    commits: ReadonlyArray<ForecastCommit>;
    rootName: string;
    /** The analysed folder relative to the repository root ('' when it is the root), forward slashes. */
    scopePrefix?: string;
    /** Repository paths at HEAD (`git ls-files`): only these can be forecast. */
    trackedFiles?: ReadonlySet<string>;
    /** Metrics of the classic analysis, keyed by path relative to the analysed root. */
    metrics?: ReadonlyMap<string, ForecastFileMetrics>;
    /** Line counts read from the working tree when there is no analysis. */
    lineCounts?: ReadonlyMap<string, number>;
    revision?: number;
    now?: number;
    head?: string | null;
    miner?: ForecastMinerOptions;
    model?: LogisticOptions;
}

function normalisePrefix(prefix: string | undefined): string {
    const clean = String(prefix ?? '').replace(/\\/g, '/').replace(/^\.?\/+|\/+$/g, '');
    return clean ? `${clean}/` : '';
}

/** Held-out windows the back-test averages over (rolling origin): one window alone is too noisy to trust. */
export const BACKTEST_FOLDS = 3;

interface FoldScore { samples: number; positives: number; precision: number; recall: number; auc: number | null; basePrecision: number; baseRecall: number; baseAuc: number | null }

function mean(values: ReadonlyArray<number | null>): number | null {
    const known = values.filter((value): value is number => value !== null);
    return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}

/**
 * Rolling-origin back-test: for each of the last folds, train on every
 * window before it, score its files and compare with what really happened
 * in the window after. The model never sees the window it is judged on.
 */
function backtestFor(mining: ForecastMining, target: ForecastTarget, options: LogisticOptions | undefined): ForecastBacktest | null {
    const k = mining.windows;
    const folds: FoldScore[] = [];
    for (let t = Math.max(2, k - 1 - BACKTEST_FOLDS); t <= k - 2; t += 1) {
        const train = samplesFor(mining, Array.from({ length: t }, (_, w) => w), target);
        const test = samplesFor(mining, [t], target);
        if (!train.rows.length || !test.rows.length || !train.y.some(Boolean)) {
            continue;
        }
        const model = fitLogistic(train.rows.map((row) => row.x), train.y, options);
        const scored: ScoredItem[] = test.rows.map((row, i) => ({ id: row.path, score: predictLogistic(model, row.x), label: test.y[i] }));
        const baseline: ScoredItem[] = test.rows.map((row, i) => ({ id: row.path, score: baselineScore(row, target), label: test.y[i] }));
        folds.push({
            samples: scored.length,
            positives: test.y.reduce((sum, value) => sum + value, 0),
            precision: precisionAtK(scored, TOP_K),
            recall: recallAtK(scored, TOP_K),
            auc: areaUnderCurve(scored),
            basePrecision: precisionAtK(baseline, TOP_K),
            baseRecall: recallAtK(baseline, TOP_K),
            baseAuc: areaUnderCurve(baseline),
        });
    }
    if (!folds.length) {
        return null;
    }
    const samples = folds.reduce((sum, fold) => sum + fold.samples, 0);
    const positives = folds.reduce((sum, fold) => sum + fold.positives, 0);
    const r = (value: number | null) => (value === null ? null : round(value, 4));
    return {
        folds: folds.length,
        samples,
        positives,
        baseRate: round(positives / samples, 4),
        precisionAt10: r(mean(folds.map((fold) => fold.precision)))!,
        recallAt10: r(mean(folds.map((fold) => fold.recall)))!,
        auc: r(mean(folds.map((fold) => fold.auc))),
        baseline: {
            name: target === 'change' ? 'most commits in the last window' : 'most bug fixes in the last 3 windows',
            precisionAt10: r(mean(folds.map((fold) => fold.basePrecision)))!,
            recallAt10: r(mean(folds.map((fold) => fold.baseRecall)))!,
            auc: r(mean(folds.map((fold) => fold.baseAuc))),
        },
    };
}

/** The naive ranking the model has to beat: "busy files stay busy". */
export function baselineScore(row: ForecastSampleRow, target: ForecastTarget): number {
    const raw = row.raw;
    return target === 'change'
        ? raw[FEATURE_INDEX.changesRecent] + raw[FEATURE_INDEX.changes3w] / 1000
        : raw[FEATURE_INDEX.fixes3w] + raw[FEATURE_INDEX.changes3w] / 1000;
}

function summarise(target: ForecastTarget, model: LogisticModel, y: number[], backtest: ForecastBacktest | null): ForecastModelSummary {
    const coefficients = Object.fromEntries(FORECAST_FEATURES.map((feature, j) => [feature.id, round(model.weights[j], 4)])) as Record<ForecastFeatureId, number>;
    return {
        target,
        coefficients,
        intercept: round(model.intercept, 4),
        trainingSamples: y.length,
        trainingPositives: y.reduce((sum, value) => sum + value, 0),
        backtest,
    };
}

function round(value: number, digits: number): number {
    const scale = 10 ** digits;
    return Math.round(value * scale) / scale;
}

export function reasonsFor(model: LogisticModel, row: ForecastSampleRow): ForecastReason[] {
    return contributions(model, row.x)
        .map((contribution, j) => ({ feature: FORECAST_FEATURES[j].id as ForecastFeatureId, label: FORECAST_FEATURES[j].label, value: row.raw[j], contribution: round(contribution, 3) }))
        .filter((reason) => reason.contribution > 0.05)
        .sort((a, b) => b.contribution - a.contribution)
        .slice(0, REASONS_PER_FILE);
}

/**
 * Weather from the two probabilities, relative to the project's own base
 * rates: a storm is a top-10 fix risk at least twice as likely as the
 * average file; rain a top change risk 1.5x the average; a cloud an
 * above-average change risk; the rest is clear sky.
 */
export function weatherFor(
    file: Pick<ForecastFile, 'pChange' | 'pFix' | 'rankChange' | 'rankFix'>,
    context: { meanChange: number; meanFix: number; fileCount: number },
): ForecastWeather {
    if (file.rankFix <= TOP_K && file.pFix >= Math.max(0.04, 2 * context.meanFix)) {
        return 'storm';
    }
    const rainRank = Math.max(TOP_K, Math.round(context.fileCount * 0.08));
    if (file.rankChange <= rainRank && file.pChange >= Math.max(0.08, 1.5 * context.meanChange)) {
        return 'rain';
    }
    if (file.pChange >= context.meanChange) {
        return 'cloud';
    }
    return 'clear';
}

/** What every dataset carries, forecast or not. */
function datasetHeader(input: ForecastBuildInput, mining: ForecastMining): Omit<ForecastDataset, 'status' | 'message' | 'models' | 'files' | 'top'> {
    return {
        schemaVersion: 1,
        generatedAt: input.now ?? Date.now(),
        rootName: input.rootName,
        revision: input.revision ?? 1,
        history: historySummary(input, mining),
        features: FORECAST_FEATURES.map((feature) => ({ id: feature.id, label: feature.label })),
        metricsSource: input.metrics?.size ? 'analysis' : 'git',
    };
}

function emptyDataset(input: ForecastBuildInput, mining: ForecastMining, message: string): ForecastDataset {
    return { ...datasetHeader(input, mining), status: 'insufficient-history', message, models: null, files: [], top: { change: [], fix: [] } };
}

function historySummary(input: ForecastBuildInput, mining: ForecastMining): ForecastDataset['history'] {
    const commits = input.commits;
    return {
        commits: commits.length,
        windowedCommits: mining.windowedCommits,
        windows: mining.windows,
        windowSize: mining.windowSize,
        fixCommits: mining.fixCommits,
        authors: mining.authors,
        bulkCommits: mining.bulkCommits,
        firstCommitAt: commits.length ? commits[0].time * 1000 : null,
        lastCommitAt: commits.length ? commits[commits.length - 1].time * 1000 : null,
        head: input.head ?? (commits.length ? commits[commits.length - 1].hash : null),
    };
}

export function buildForecastDataset(input: ForecastBuildInput): ForecastDataset {
    const prefix = normalisePrefix(input.scopePrefix);
    const include = (path: string): boolean => path.startsWith(prefix) && isForecastCodePath(path);
    const mining = mineForecastHistory(input.commits, { ...input.miner, include });
    if (mining.windows < MIN_FORECAST_WINDOWS) {
        return emptyDataset(input, mining, `Code forecast needs more history: ${input.commits.length} commit(s) found, `
            + `at least ${((input.miner?.minWindowSize ?? 15) * (MIN_FORECAST_WINDOWS + 1))} are needed to train and check the model.`);
    }
    const present = (mining.snapshots[mining.windows - 1] ?? [])
        .filter((row) => !input.trackedFiles || input.trackedFiles.has(row.path));
    if (!present.length) {
        return emptyDataset(input, mining, 'No source file of this folder has a Git history to learn from.');
    }
    const [change, fix] = (['change', 'fix'] as const).map((target) => fitTarget(mining, target, input.model));
    const files = present.map((row) => toFile(row, prefix, change.model, fix.model, input));
    rankInto(files, 'pChange', 'rankChange');
    rankInto(files, 'pFix', 'rankFix');
    const meanChange = files.reduce((sum, file) => sum + file.pChange, 0) / files.length;
    const meanFix = files.reduce((sum, file) => sum + file.pFix, 0) / files.length;
    for (const file of files) {
        file.weather = weatherFor(file, { meanChange, meanFix, fileCount: files.length });
    }
    const byRank = (key: 'rankChange' | 'rankFix') => files.slice().sort((a, b) => a[key] - b[key]).slice(0, TOP_K).map((file) => file.path);
    return {
        ...datasetHeader(input, mining),
        status: 'ready',
        models: { change: change.summary, fix: fix.summary },
        files,
        top: { change: byRank('rankChange'), fix: byRank('rankFix') },
    };
}

function fitTarget(mining: ForecastMining, target: ForecastTarget, options: LogisticOptions | undefined): { model: LogisticModel; summary: ForecastModelSummary } {
    const samples = samplesFor(mining, Array.from({ length: mining.windows - 1 }, (_, t) => t), target);
    const model = fitLogistic(samples.rows.map((row) => row.x), samples.y, options);
    return { model, summary: summarise(target, model, samples.y, backtestFor(mining, target, options)) };
}

function toFile(row: ForecastSampleRow, prefix: string, change: LogisticModel, fix: LogisticModel, input: ForecastBuildInput): ForecastFile {
    const path = row.path.slice(prefix.length);
    const metrics = input.metrics?.get(path);
    const raw = row.raw;
    return {
        path,
        loc: Math.round(metrics?.loc ?? input.lineCounts?.get(path) ?? Math.max(0, row.state.net)),
        complexity: typeof metrics?.complexity === 'number' ? metrics.complexity : null,
        pChange: round(predictLogistic(change, row.x), 4),
        pFix: round(predictLogistic(fix, row.x), 4),
        rankChange: 0,
        rankFix: 0,
        weather: 'clear',
        recent: {
            changes: raw[FEATURE_INDEX.changes3w],
            fixes: raw[FEATURE_INDEX.fixes3w],
            authors: raw[FEATURE_INDEX.authors3w],
            churn: raw[FEATURE_INDEX.churn3w],
            idle: raw[FEATURE_INDEX.idle],
        },
        reasons: { change: reasonsFor(change, row), fix: reasonsFor(fix, row) },
    };
}

function rankInto(files: ForecastFile[], key: 'pChange' | 'pFix', rankKey: 'rankChange' | 'rankFix'): void {
    rankItems(files.map((file, index) => ({ id: file.path, score: file[key], index })))
        .forEach((item, order) => { files[item.index][rankKey] = order + 1; });
}
