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
    FORECAST_FEATURES_V2,
    FORECAST_MODEL_LABELS,
    type ForecastBacktest,
    type ForecastCandidate,
    type ForecastCommit,
    type ForecastDataset,
    type ForecastFeatureId,
    type ForecastFile,
    type ForecastFixLabels,
    type ForecastModelId,
    type ForecastModelSummary,
    type ForecastReason,
    type ForecastTarget,
    type ForecastV1FeatureId,
    type ForecastWeather,
} from './forecastModels';
import { mineForecastHistory, samplesFor, type ForecastMinerOptions, type ForecastMining, type ForecastSampleRow } from './forecastMiner';
import { contributions, fitLogistic, predictLogistic, sigmoid, type LogisticModel, type LogisticOptions } from './forecastModel';
import { fitStumps, predictStumps, stumpBaseLogit, stumpContributions, type StumpOptions } from './forecastStumps';
import { areaUnderCurve, precisionAtK, rankItems, recallAtK, type ScoredItem } from './forecastMetrics';
import { buildForecastKnowledge, type KnowledgeOptions } from './forecastKnowledge';
import { buildHealthTimeline } from './forecastHealth';

/** The windows the forecast needs: two to train the back-test on, one to check it, the present. */
export const MIN_FORECAST_WINDOWS = 4;
const TOP_K = 10;
const REASONS_PER_FILE = 3;
const FEATURE_INDEX = Object.fromEntries(FORECAST_FEATURES.map((feature, index) => [feature.id, index])) as Record<ForecastV1FeatureId, number>;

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
    stumps?: StumpOptions;
    /** The Knowledge layer's parameters (#640); `false` skips it (the evaluation harness). */
    knowledge?: KnowledgeOptions | false;
    /** Restrict the candidates (tests, evaluation); default: every product model. */
    candidates?: ReadonlyArray<ForecastModelId>;
}

/**
 * A fitted model, whatever its kind: a probability per sample and one
 * contribution to the log-odds per feature of its feature set.
 */
export interface FittedForecastModel {
    id: string;
    features: ReadonlyArray<{ id: ForecastFeatureId; label: string }>;
    predict(row: ForecastSampleRow): number;
    contributions(row: ForecastSampleRow): number[];
    /** The raw values the contributions refer to (for the reason cards). */
    raw(row: ForecastSampleRow): number[];
    intercept: number;
    /** The v1 logistic model behind it, when it is one (its coefficients go in the dataset). */
    logistic?: LogisticModel;
}

/** Something that fits a model on labelled samples: the unit the back-test compares. */
export interface ForecastLearner {
    id: string;
    label: string;
    fit(rows: ReadonlyArray<ForecastSampleRow>, y: ReadonlyArray<number>): FittedForecastModel;
}

export function logisticV1Learner(options?: LogisticOptions): ForecastLearner {
    return {
        id: 'logistic-v1',
        label: FORECAST_MODEL_LABELS['logistic-v1'],
        fit(rows, y) {
            const model = fitLogistic(rows.map((row) => row.x), y, options);
            return {
                id: 'logistic-v1', features: FORECAST_FEATURES, intercept: model.intercept, logistic: model,
                predict: (row) => predictLogistic(model, row.x),
                contributions: (row) => contributions(model, row.x),
                raw: (row) => row.raw,
            };
        },
    };
}

/** Ablation for the evaluation: the v1 model on the v2 features (separates the features' gain from the model's). */
export function logisticV2FeaturesLearner(options?: LogisticOptions): ForecastLearner {
    return {
        id: 'logistic-v2-features',
        label: 'logistic regression on the v2 features',
        fit(rows, y) {
            const model = fitLogistic(rows.map((row) => row.xV2), y, options);
            return {
                id: 'logistic-v2-features', features: FORECAST_FEATURES_V2, intercept: model.intercept,
                predict: (row) => predictLogistic(model, row.xV2),
                contributions: (row) => contributions(model, row.xV2),
                raw: (row) => row.rawV2,
            };
        },
    };
}

/** Ablation for the evaluation: the stump ensemble alone, on the v2 features. */
export function stumpsV2Learner(options?: StumpOptions): ForecastLearner {
    return {
        id: 'stumps-v2',
        label: 'boosted stumps alone (v2 features)',
        fit(rows, y) {
            const model = fitStumps(rows.map((row) => row.xV2), y, options);
            return {
                id: 'stumps-v2', features: FORECAST_FEATURES_V2, intercept: stumpBaseLogit(model),
                predict: (row) => predictStumps(model, row.xV2),
                contributions: (row) => stumpContributions(model, row.xV2),
                raw: (row) => row.rawV2,
            };
        },
    };
}

/**
 * The v2 model: the mean, in log-odds, of the v1 logistic regression and the
 * stump ensemble on the v2 features. The logistic half keeps the smooth,
 * monotone "busy files stay busy" ranking; the stumps add thresholds and the
 * new features. Each half is additive, so a file's log-odds is still an
 * intercept plus one contribution per feature (half of each model's).
 */
export function blendV2Learner(logisticOptions?: LogisticOptions, stumpOptions?: StumpOptions): ForecastLearner {
    const v1Width = FORECAST_FEATURES.length;
    return {
        id: 'blend-v2',
        label: FORECAST_MODEL_LABELS['blend-v2'],
        fit(rows, y) {
            const logistic = fitLogistic(rows.map((row) => row.x), y, logisticOptions);
            const stumps = fitStumps(rows.map((row) => row.xV2), y, stumpOptions);
            const blendContributions = (row: ForecastSampleRow): number[] => {
                const linear = contributions(logistic, row.x);
                return stumpContributions(stumps, row.xV2).map((value, j) => 0.5 * value + (j < v1Width ? 0.5 * linear[j] : 0));
            };
            const intercept = 0.5 * (logistic.intercept + stumpBaseLogit(stumps));
            return {
                id: 'blend-v2', features: FORECAST_FEATURES_V2, intercept, logistic,
                predict: (row) => sigmoid(blendContributions(row).reduce((sum, value) => sum + value, intercept)),
                contributions: blendContributions,
                raw: (row) => row.rawV2,
            };
        },
    };
}

/**
 * The model used when the project's own back-test cannot choose (no fold, or
 * no positive to rank). Chosen on the multi-repository evaluation
 * (docs/forecast/README.md, results).
 */
export const FORECAST_DEFAULT_MODEL: ForecastModelId = 'blend-v2';
/** The AUC margin a model needs over the default to be chosen instead: below it the difference is noise. */
export const SELECTION_MARGIN = 0.005;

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
 * in the window after. The model never sees the window it is judged on, and
 * every feature was computed from commits before that window's start.
 */
export function backtestLearner(mining: ForecastMining, target: ForecastTarget, learner: ForecastLearner, foldCount: number = BACKTEST_FOLDS): ForecastBacktest | null {
    const k = mining.windows;
    const folds: FoldScore[] = [];
    for (let t = Math.max(2, k - 1 - foldCount); t <= k - 2; t += 1) {
        const train = samplesFor(mining, Array.from({ length: t }, (_, w) => w), target);
        const test = samplesFor(mining, [t], target);
        if (!train.rows.length || !test.rows.length || !train.y.some(Boolean)) {
            continue;
        }
        const model = learner.fit(train.rows, train.y);
        const scored: ScoredItem[] = test.rows.map((row, i) => ({ id: row.path, score: model.predict(row), label: test.y[i] }));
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

/**
 * Which candidate the forecast uses: the best back-test AUC, unless it beats
 * the default by less than SELECTION_MARGIN (or nothing could be scored), in
 * which case the default. AUC rather than precision@10: ten files over three
 * folds is too few to choose on.
 */
export function selectModel(
    backtests: ReadonlyArray<{ id: ForecastModelId; backtest: ForecastBacktest | null }>,
    fallback: ForecastModelId = FORECAST_DEFAULT_MODEL,
): { id: ForecastModelId; reason: string } {
    const scored = backtests.filter((entry) => entry.backtest?.auc !== null && entry.backtest?.auc !== undefined);
    const defaultEntry = backtests.find((entry) => entry.id === fallback) ?? backtests[0];
    if (!scored.length || !defaultEntry) {
        return { id: defaultEntry?.id ?? fallback, reason: 'default: the back-test had nothing to rank' };
    }
    const best = scored.reduce((winner, entry) => (entry.backtest!.auc! > winner.backtest!.auc! ? entry : winner));
    const defaultAuc = defaultEntry.backtest?.auc ?? null;
    if (best.id === defaultEntry.id) {
        return { id: best.id, reason: 'best back-test AUC on this project' };
    }
    if (defaultAuc !== null && best.backtest!.auc! - defaultAuc < SELECTION_MARGIN) {
        return { id: defaultEntry.id, reason: `default: within ${SELECTION_MARGIN} AUC of the best on this project` };
    }
    return { id: best.id, reason: 'best back-test AUC on this project' };
}

/** The naive ranking the model has to beat: "busy files stay busy". */
export function baselineScore(row: ForecastSampleRow, target: ForecastTarget): number {
    const raw = row.raw;
    return target === 'change'
        ? raw[FEATURE_INDEX.changesRecent] + raw[FEATURE_INDEX.changes3w] / 1000
        : raw[FEATURE_INDEX.fixes3w] + raw[FEATURE_INDEX.changes3w] / 1000;
}

function summarise(
    target: ForecastTarget,
    { selected, logistic }: { selected: FittedForecastModel; logistic: LogisticModel },
    y: number[],
    choice: { reason: string; candidates: ForecastCandidate[]; backtest: ForecastBacktest | null },
    present: ReadonlyArray<ForecastSampleRow>,
): ForecastModelSummary {
    const coefficients = Object.fromEntries(FORECAST_FEATURES.map((feature, j) => [feature.id, round(logistic.weights[j], 4)])) as Record<ForecastV1FeatureId, number>;
    const importance: Partial<Record<ForecastFeatureId, number>> = {};
    const totals = new Array<number>(selected.features.length).fill(0);
    for (const row of present) {
        selected.contributions(row).forEach((value, j) => { totals[j] += Math.abs(value); });
    }
    selected.features.forEach((feature, j) => { importance[feature.id] = round(totals[j] / Math.max(1, present.length), 4); });
    return {
        target,
        coefficients,
        intercept: round(selected.intercept, 4),
        trainingSamples: y.length,
        trainingPositives: y.reduce((sum, value) => sum + value, 0),
        backtest: choice.backtest,
        model: selected.id as ForecastModelId,
        modelLabel: FORECAST_MODEL_LABELS[selected.id as ForecastModelId] ?? selected.id,
        selection: choice.reason,
        candidates: choice.candidates,
        importance,
    };
}

function round(value: number, digits: number): number {
    const scale = 10 ** digits;
    return Math.round(value * scale) / scale;
}

export function reasonsFor(model: FittedForecastModel, row: ForecastSampleRow): ForecastReason[] {
    const raw = model.raw(row);
    return model.contributions(row)
        .map((contribution, j) => ({ feature: model.features[j].id, label: model.features[j].label, value: round(raw[j], 3), contribution: round(contribution, 3) }))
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
        features: FORECAST_FEATURES_V2.map((feature) => ({ id: feature.id, label: feature.label })),
        metricsSource: input.metrics?.size ? 'analysis' : 'git',
        fixLabels: fixLabelsOf(input),
    };
}

function fixLabelsOf(input: ForecastBuildInput): ForecastFixLabels {
    return input.miner?.fixLabels ?? 'subject-reverts';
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
    const [change, fix] = (['change', 'fix'] as const).map((target) => fitTarget(mining, target, input, present));
    const files = present.map((row) => toFile(row, prefix, change.model, fix.model, input));
    rankInto(files, 'pChange', 'rankChange');
    rankInto(files, 'pFix', 'rankFix');
    const meanChange = files.reduce((sum, file) => sum + file.pChange, 0) / files.length;
    const meanFix = files.reduce((sum, file) => sum + file.pFix, 0) / files.length;
    for (const file of files) {
        file.weather = weatherFor(file, { meanChange, meanFix, fileCount: files.length });
    }
    const byRank = (key: 'rankChange' | 'rankFix') => files.slice().sort((a, b) => a[key] - b[key]).slice(0, TOP_K).map((file) => file.path);
    // Who knows the files (#640): the same mined history, nothing re-read.
    const knowledge = input.knowledge === false ? null : buildForecastKnowledge({ commits: input.commits, plan: mining, files: present.map((row) => row.state), options: input.knowledge });
    knowledge?.files.forEach((entry, index) => { files[index].knowledge = entry; });
    return {
        ...datasetHeader(input, mining),
        status: 'ready',
        models: { change: change.summary, fix: fix.summary },
        files,
        top: { change: byRank('rankChange'), fix: byRank('rankFix') },
        // The health timeline (#654) replays the same mining window by window, with the fix model chosen above.
        ...(knowledge ? { knowledge: knowledge.knowledge, health: buildHealthTimeline({ commits: input.commits, mining, present, knowledge: input.knowledge || undefined, fixLearner: productLearners(input).find((entry) => entry.id === fix.summary.model)?.learner, weather: weatherFor }) } : {}),
    };
}

function productLearners(input: ForecastBuildInput): Array<{ id: ForecastModelId; learner: ForecastLearner }> {
    const all: Array<{ id: ForecastModelId; learner: ForecastLearner }> = [
        { id: 'logistic-v1', learner: logisticV1Learner(input.model) },
        { id: 'blend-v2', learner: blendV2Learner(input.model, input.stumps) },
    ];
    const wanted = input.candidates?.length ? new Set(input.candidates) : null;
    return wanted ? all.filter((entry) => wanted.has(entry.id)) : all;
}

/** Back-tests every candidate, keeps the winner, refits it (and v1, for its coefficients) on every labelled window. */
function fitTarget(
    mining: ForecastMining, target: ForecastTarget, input: ForecastBuildInput, present: ReadonlyArray<ForecastSampleRow>,
): { model: FittedForecastModel; summary: ForecastModelSummary } {
    const samples = samplesFor(mining, Array.from({ length: mining.windows - 1 }, (_, t) => t), target);
    const learners = productLearners(input);
    const backtests = learners.map((entry) => ({ id: entry.id, label: entry.learner.label, backtest: backtestLearner(mining, target, entry.learner) }));
    const fallback = learners.some((entry) => entry.id === FORECAST_DEFAULT_MODEL) ? FORECAST_DEFAULT_MODEL : learners[0].id;
    const choice = selectModel(backtests, fallback);
    const chosen = learners.find((entry) => entry.id === choice.id)!;
    const model = chosen.learner.fit(samples.rows, samples.y);
    const logistic = model.logistic ?? fitLogistic(samples.rows.map((row) => row.x), samples.y, input.model);
    const candidates: ForecastCandidate[] = backtests.map((entry) => ({
        id: entry.id,
        label: entry.label,
        precisionAt10: entry.backtest?.precisionAt10 ?? 0,
        recallAt10: entry.backtest?.recallAt10 ?? 0,
        auc: entry.backtest?.auc ?? null,
    }));
    const backtest = backtests.find((entry) => entry.id === choice.id)?.backtest ?? null;
    return { model, summary: summarise(target, { selected: model, logistic }, samples.y, { reason: choice.reason, candidates, backtest }, present) };
}

function toFile(row: ForecastSampleRow, prefix: string, change: FittedForecastModel, fix: FittedForecastModel, input: ForecastBuildInput): ForecastFile {
    const path = row.path.slice(prefix.length);
    const metrics = input.metrics?.get(path);
    const raw = row.raw;
    return {
        path,
        loc: Math.round(metrics?.loc ?? input.lineCounts?.get(path) ?? Math.max(0, row.state.net)),
        complexity: typeof metrics?.complexity === 'number' ? metrics.complexity : null,
        pChange: round(change.predict(row), 4),
        pFix: round(fix.predict(row), 4),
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
