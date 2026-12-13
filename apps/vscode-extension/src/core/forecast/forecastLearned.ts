/**
 * The learned failure predictor's side of Code Forecast (#1037, #1038,
 * docs/forecast/failure-prediction.md): the job files the host writes for the
 * Python trainer, the predictions file it reads back, and how those
 * predictions join a forecast dataset.
 *
 * Pure and vscode-free: both hosts (the VS Code extension and the IDE) and
 * every consumer (the scene, City weather, the MCP risk tools) go through
 * these functions, so a file's learned risk has one definition.
 */
import type { ForecastCommit, ForecastDataset, ForecastFile, ForecastLearned, ForecastLearnedScores } from './forecastModels';
import { mineForecastHistory, type ForecastMinerOptions } from './forecastMiner';
import { BACKTEST_FOLDS } from './forecastBuilder';
import { exportFailureSamples, FAILURE_SAMPLES_SCHEMA, type FailureSampleRecord } from './forecastSamples';

/** The predictions file the trainer writes (backend/src/failure_prediction/project.py). */
export const FAILURE_PREDICTIONS_SCHEMA = 1;
export const FAILURE_PREDICTIONS_FILE = 'failure-predictions.json';
export const FAILURE_JOB_FILE = 'job.json';
export const FAILURE_SAMPLES_FILE = 'samples.jsonl';

/** The learned model's horizon: windows of 100 commits (the experiment's short horizon), when the history allows it. */
export const FAILURE_WINDOW_SIZE = 100;
/** Fewer windows than this leave nothing to train on before the back-test folds. */
export const FAILURE_MIN_WINDOWS = 6;

interface RawScores { p10?: number; r10?: number; auc?: number | null; ap?: number | null }

export interface FailurePredictionsFile {
    schema: 1;
    model: { id: 'lm-lora'; kind?: 'hybrid' | 'lora'; label: string; base: string; adapter: string | null; examples: number; epochs: number; seconds: number; trainedAt: number };
    head: string | null;
    /** Repository-relative prefix of the analysed folder when the job ran ('' at the root). */
    scopePrefix?: string;
    /** Commits per window of the job (the horizon the probabilities are for). */
    windowSize?: number | null;
    backtest: { folds: number[]; model: { fix: RawScores; change: RawScores }; naive: { fix: RawScores; change: RawScores } } | null;
    files: Array<{ path: string; pFix: number; pChange: number }>;
}

export interface FailureJob {
    schema: typeof FAILURE_SAMPLES_SCHEMA;
    samples: string;
    folds: number[];
    windows: number;
    windowSize: number;
    head: string | null;
    scopePrefix: string;
    commits: number;
}

/**
 * Mines the history for the trainer: windows of 100 commits when there are
 * enough of them, else the product's equal windows. Returns null (with the
 * reason) when the history is too short to train and check a model.
 */
export function planFailureJob(
    commits: ReadonlyArray<ForecastCommit>,
    options: { include: (path: string) => boolean; head: string | null; scopePrefix: string },
): { job: FailureJob; records: FailureSampleRecord[] } | { error: string } {
    const base: ForecastMinerOptions = { include: options.include, fixLabels: 'subject-reverts' };
    let mining = mineForecastHistory(commits, { ...base, windowSize: FAILURE_WINDOW_SIZE });
    if (mining.windows < FAILURE_MIN_WINDOWS) {
        mining = mineForecastHistory(commits, base);
    }
    if (mining.windows < FAILURE_MIN_WINDOWS) {
        return { error: `The failure predictor needs more history: ${commits.length} commit(s) found, at least ${15 * (FAILURE_MIN_WINDOWS + 1)} are needed to train and check it.` };
    }
    const folds: number[] = [];
    for (let t = Math.max(2, mining.windows - 1 - BACKTEST_FOLDS); t <= mining.windows - 2; t += 1) { folds.push(t); }
    const records = exportFailureSamples(commits, mining);
    return {
        job: { schema: FAILURE_SAMPLES_SCHEMA, samples: FAILURE_SAMPLES_FILE, folds, windows: mining.windows, windowSize: mining.windowSize, head: options.head, scopePrefix: options.scopePrefix, commits: commits.length },
        records,
    };
}

/** The JSONL body of the samples file. */
export function samplesToJsonl(records: ReadonlyArray<FailureSampleRecord>): string {
    return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
}

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/** Validates a predictions file; null when it is not one this version understands. */
export function parseFailurePredictions(text: string): FailurePredictionsFile | null {
    let value: unknown;
    try { value = JSON.parse(text); } catch { return null; }
    const file = value as Partial<FailurePredictionsFile> | null;
    if (!file || file.schema !== FAILURE_PREDICTIONS_SCHEMA || !file.model || file.model.id !== 'lm-lora' || !Array.isArray(file.files)) {
        return null;
    }
    const files = file.files.filter((entry) => entry && typeof entry.path === 'string' && finite(entry.pFix) && finite(entry.pChange));
    return { ...(file as FailurePredictionsFile), files };
}

function scores(raw: RawScores | undefined): ForecastLearnedScores {
    return {
        precisionAt10: raw?.p10 ?? 0,
        recallAt10: raw?.r10 ?? 0,
        auc: raw?.auc ?? null,
        averagePrecision: raw?.ap ?? null,
    };
}

/**
 * Joins learned predictions to a forecast. Files are matched by path (the
 * predictions are repository-relative, the forecast relative to the analysed
 * folder); files the model never saw keep no `learned` entry. Returns a new
 * dataset; the forecast's own probabilities, ranks and weather are untouched.
 */
export function mergeFailurePredictions(
    dataset: ForecastDataset,
    predictions: FailurePredictionsFile,
    options: { scopePrefix: string; head?: string | null; commitsSince?: number | null },
): ForecastDataset {
    const prefix = options.scopePrefix ? `${options.scopePrefix.replace(/\/+$/, '')}/` : '';
    const byPath = new Map<string, { pFix: number; pChange: number }>();
    for (const entry of predictions.files) {
        if (entry.path.startsWith(prefix)) { byPath.set(entry.path.slice(prefix.length), entry); }
    }
    const scored = dataset.files.filter((file) => byPath.has(file.path));
    const rank = (key: 'pFix' | 'pChange') => {
        const order = scored.slice().sort((a, b) => (byPath.get(b.path)![key] - byPath.get(a.path)![key]) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        return new Map(order.map((file, index) => [file.path, index + 1]));
    };
    const fixRanks = rank('pFix');
    const changeRanks = rank('pChange');
    const files: ForecastFile[] = dataset.files.map((file) => {
        const entry = byPath.get(file.path);
        if (!entry) { return file; }
        return { ...file, learned: { pFix: entry.pFix, pChange: entry.pChange, rankFix: fixRanks.get(file.path)!, rankChange: changeRanks.get(file.path)! } };
    });
    const top = (ranks: Map<string, number>) => Array.from(ranks.entries()).sort((a, b) => a[1] - b[1]).slice(0, 10).map(([path]) => path);
    const backtest = predictions.backtest;
    const learned: ForecastLearned = {
        model: { ...predictions.model },
        head: predictions.head ?? null,
        windowSize: typeof predictions.windowSize === 'number' && predictions.windowSize > 0 ? predictions.windowSize : null,
        commitsSince: options.commitsSince ?? null,
        backtest: backtest ? {
            folds: backtest.folds,
            fix: scores(backtest.model.fix),
            change: scores(backtest.model.change),
            naive: { fix: scores(backtest.naive.fix), change: scores(backtest.naive.change) },
        } : null,
        top: { fix: top(fixRanks), change: top(changeRanks) },
        files: scored.length,
    };
    return { ...dataset, files, learned };
}

/**
 * The one accessor every consumer uses for a file's bug-fix and change risk
 * (City weather, the MCP risk tools, hover cards): the learned model's
 * numbers when it scored the file, else the forecast's own.
 */
export function learnedRiskFor(dataset: ForecastDataset | null, path: string): { pFix: number; pChange: number; source: 'lm-lora' | 'forecast' } | null {
    const file = dataset?.files.find((entry) => entry.path === path);
    if (!file) { return null; }
    if (file.learned) { return { pFix: file.learned.pFix, pChange: file.learned.pChange, source: 'lm-lora' }; }
    return { pFix: file.pFix, pChange: file.pChange, source: 'forecast' };
}

/** How many commits of `commits` (oldest first) came after `head`; null when head is not among them. */
export function commitsSinceHead(commits: ReadonlyArray<ForecastCommit>, head: string | null): number | null {
    if (!head) { return null; }
    for (let i = commits.length - 1; i >= 0; i -= 1) {
        if (commits[i].hash === head) { return commits.length - 1 - i; }
    }
    return null;
}
