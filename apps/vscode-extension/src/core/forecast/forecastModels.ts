/**
 * Code Forecast (#618): which files of a project are likely to change next,
 * and which are likely to need a bug fix, learned from the project's own Git
 * history and drawn as weather over a city of its files (docs/forecast/).
 *
 * The contracts between the miner, the model, the dataset builder and the
 * XR runtime (templates/components/codexr/forecast/). Pure types and
 * constants: vscode-free, shared by both hosts.
 */

/** One non-merge commit, as `git log --numstat --summary` reports it. */
export interface ForecastCommit {
    hash: string;
    /** Unix seconds (author time). */
    time: number;
    author: string;
    subject: string;
    files: ForecastFileChange[];
    /** Paths the commit deleted (from `--summary`). */
    deleted: string[];
}

export interface ForecastFileChange {
    /** The path after the commit (the new path of a rename). */
    path: string;
    /** The path before a rename; absent when the file kept its path. */
    previousPath?: string;
    added: number;
    deleted: number;
    binary: boolean;
}

/** The features, in model order. Each is computed at the end of a window. */
export const FORECAST_FEATURES = Object.freeze([
    { id: 'changesRecent', label: 'commits in the last window' },
    { id: 'changes3w', label: 'commits in the last 3 windows' },
    { id: 'churn3w', label: 'lines churned in the last 3 windows' },
    { id: 'authors3w', label: 'authors in the last 3 windows' },
    { id: 'fixes3w', label: 'bug-fix commits in the last 3 windows' },
    { id: 'fixesAll', label: 'bug-fix commits ever' },
    { id: 'changesAll', label: 'commits ever' },
    { id: 'age', label: 'commits since it was created' },
    { id: 'idle', label: 'commits since its last change' },
    { id: 'size', label: 'lines (net added, from history)' },
    { id: 'coupling', label: 'co-changed files in the last 3 windows' },
] as const);

export type ForecastFeatureId = typeof FORECAST_FEATURES[number]['id'];
export const FORECAST_FEATURE_COUNT = FORECAST_FEATURES.length;

/** The two questions the forecast answers. */
export type ForecastTarget = 'change' | 'fix';

export type ForecastWeather = 'storm' | 'rain' | 'cloud' | 'clear';

/** One feature's share of a prediction: coefficient x standardised value. */
export interface ForecastReason {
    feature: ForecastFeatureId;
    label: string;
    /** The raw (unstandardised, untransformed) value, e.g. 7 commits. */
    value: number;
    /** Contribution to the log-odds. */
    contribution: number;
}

export interface ForecastBacktest {
    /** Held-out windows averaged (rolling origin). */
    folds: number;
    /** File-window pairs scored over the folds. */
    samples: number;
    /** Of those, how many really changed / got a fix in the window after. */
    positives: number;
    baseRate: number;
    precisionAt10: number;
    recallAt10: number;
    auc: number | null;
    /** The naive baseline ranking (most recently busy first), same metrics. */
    baseline: { name: string; precisionAt10: number; recallAt10: number; auc: number | null };
}

export interface ForecastModelSummary {
    target: ForecastTarget;
    /** Coefficients on the standardised features, model order. */
    coefficients: Record<ForecastFeatureId, number>;
    intercept: number;
    trainingSamples: number;
    trainingPositives: number;
    backtest: ForecastBacktest | null;
}

export interface ForecastFile {
    /** Relative to the analysed root, forward slashes. */
    path: string;
    loc: number;
    complexity: number | null;
    pChange: number;
    pFix: number;
    rankChange: number;
    rankFix: number;
    weather: ForecastWeather;
    recent: { changes: number; fixes: number; authors: number; churn: number; idle: number };
    reasons: { change: ForecastReason[]; fix: ForecastReason[] };
}

export interface ForecastHistorySummary {
    /** Non-merge commits read (all history). */
    commits: number;
    /** Commits inside the windows (the rest is warm-up history). */
    windowedCommits: number;
    windows: number;
    windowSize: number;
    fixCommits: number;
    authors: number;
    /** Commits too large to be one change (mass moves, formatting): renames applied, not counted. */
    bulkCommits: number;
    firstCommitAt: number | null;
    lastCommitAt: number | null;
    head: string | null;
}

export interface ForecastDataset {
    schemaVersion: 1;
    status: 'ready' | 'insufficient-history';
    message?: string;
    generatedAt: number;
    rootName: string;
    revision: number;
    history: ForecastHistorySummary;
    features: ReadonlyArray<{ id: ForecastFeatureId; label: string }>;
    models: { change: ForecastModelSummary; fix: ForecastModelSummary } | null;
    files: ForecastFile[];
    top: { change: string[]; fix: string[] };
    /** Where the per-file metrics came from. */
    metricsSource: 'analysis' | 'git';
}

/** The room entity the runtime follows. */
export interface ForecastEntity {
    entityKind: 'forecast';
    entityId: 'main';
    status: 'idle' | 'loading' | 'ready' | 'error';
    revision: number;
    datasetUrl: string | null;
    message?: string;
}

/** The folder under the static root the datasets are written to. */
export const FORECAST_FOLDER = 'forecast';
