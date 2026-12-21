/**
 * Code Forecast (#618): which files of a project are likely to change next,
 * and which are likely to need a bug fix, learned from the project's own Git
 * history and drawn as weather over a city of its files (docs/forecast/).
 *
 * The contracts between the miner, the model, the dataset builder and the
 * XR runtime (templates/components/codexr/forecast/). Pure types and
 * constants: vscode-free, shared by both hosts.
 */

import type { ClimateFile, ForecastClimate } from './climateModels';

/** One non-merge commit, as `git log --numstat --summary` reports it. */
export interface ForecastCommit {
    hash: string;
    /** Unix seconds (author time). */
    time: number;
    author: string;
    /** The author's name as Git records it (%an); absent in logs parsed before the Knowledge layer (#640). */
    name?: string;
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

export type ForecastV1FeatureId = typeof FORECAST_FEATURES[number]['id'];
export const FORECAST_FEATURE_COUNT = FORECAST_FEATURES.length;

/**
 * The v2 feature set (#626): the eleven above plus these, all computed from
 * the history up to the window boundary and nothing after it.
 */
export const FORECAST_FEATURES_V2_EXTRA = Object.freeze([
    { id: 'recency', label: 'recent commits (decayed, half-life one window)' },
    { id: 'fixDensity', label: 'share of its commits that were bug fixes' },
    { id: 'ownership', label: "top author's share of its commits" },
    { id: 'authorsAll', label: 'authors ever' },
    { id: 'churnTrend', label: 'churn trend (log ratio, last window vs the 2 before)' },
    { id: 'coChangeMax', label: 'co-change confidence with a file changed in the last window' },
    { id: 'coChangePartners', label: 'co-change partners changed in the last window' },
    { id: 'dirActivity', label: 'changes to sibling files in the last window' },
    { id: 'isTest', label: 'is a test file (1 = yes)' },
] as const);

export const FORECAST_FEATURES_V2 = Object.freeze([...FORECAST_FEATURES, ...FORECAST_FEATURES_V2_EXTRA]);

export type ForecastFeatureId = ForecastV1FeatureId | typeof FORECAST_FEATURES_V2_EXTRA[number]['id'];

/**
 * The models a forecast can use. `logistic-v1` is the #618 model on the
 * eleven v1 features; `blend-v2` averages, in log-odds, that model and a
 * boosted decision-stump ensemble on the v2 features. Both halves are
 * additive, so the blend is too: one contribution per feature.
 */
export type ForecastModelId = 'logistic-v1' | 'blend-v2';

export const FORECAST_MODEL_LABELS: Readonly<Record<ForecastModelId, string>> = Object.freeze({
    'logistic-v1': 'logistic regression (v1)',
    'blend-v2': 'logistic + boosted stumps (v2)',
});

/** How a commit is recognised as a bug fix: subject keywords (v1), or those plus reverts (v2). */
export type ForecastFixLabels = 'subject' | 'subject-reverts';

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

/** One candidate model's back-test, for the comparison the panel shows. */
export interface ForecastCandidate {
    id: ForecastModelId;
    label: string;
    precisionAt10: number;
    recallAt10: number;
    auc: number | null;
}

export interface ForecastModelSummary {
    target: ForecastTarget;
    /** Coefficients of the v1 logistic regression on the standardised v1 features (always fitted). */
    coefficients: Record<ForecastV1FeatureId, number>;
    /** Intercept of the selected model (log-odds). */
    intercept: number;
    trainingSamples: number;
    trainingPositives: number;
    /** The selected model's back-test (the v1 one in datasets written before #626). */
    backtest: ForecastBacktest | null;
    /** The model the probabilities come from (#626; absent means logistic-v1). */
    model?: ForecastModelId;
    modelLabel?: string;
    /** Why that model: it won the project's own back-test, or the default when the back-test cannot decide. */
    selection?: string;
    /** Every candidate's back-test on the same folds and labels. */
    candidates?: ForecastCandidate[];
    /** Mean absolute contribution of each feature over the forecast files (selected model). */
    importance?: Partial<Record<ForecastFeatureId, number>>;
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
    /** Who knows the file (#640); absent in datasets written before the Knowledge layer. */
    knowledge?: ForecastFileKnowledge;
    /** The file's city climate (#988); absent in datasets built before it. */
    climate?: ClimateFile;
    /** The fine-tuned failure predictor's view of the file (#1038); absent unless one was trained on this project. */
    learned?: ForecastFileLearned;
}

/** One file as the learned failure predictor sees it (forecastLearned.ts, #1038). */
export interface ForecastFileLearned {
    pFix: number;
    pChange: number;
    rankFix: number;
    rankChange: number;
}

/** One metric row of the learned model's back-test (same folds as the product's). */
export interface ForecastLearnedScores {
    precisionAt10: number;
    recallAt10: number;
    auc: number | null;
    averagePrecision: number | null;
}

/**
 * The learned failure predictor attached to a forecast (#1037, #1038): a small
 * language model fine-tuned with LoRA on this project's own history
 * (docs/forecast/failure-prediction.md). The forecast's own models are
 * unchanged; this is a second opinion shown beside them.
 */
export interface ForecastLearned {
    model: { id: 'lm-lora'; kind?: 'hybrid' | 'lora'; label: string; base: string; examples: number; epochs: number; trainedAt: number; seconds: number; adapter: string | null };
    /** The commit the model was trained at, and how many commits the project moved since (null when unknown). */
    head: string | null;
    /** Commits per window the model predicts over (its horizon); null when unknown. */
    windowSize: number | null;
    commitsSince: number | null;
    /** Back-test on the project's last windows; null when it was skipped. */
    backtest: { folds: number[]; fix: ForecastLearnedScores; change: ForecastLearnedScores; naive: { fix: ForecastLearnedScores; change: ForecastLearnedScores } } | null;
    top: { fix: string[]; change: string[] };
    /** Forecast files the model scored (files created after training are not). */
    files: number;
}

/**
 * The Knowledge layer (#640): who knows each file, from the same mining as
 * the forecast (docs/forecast/README.md, "Knowledge layer"). Authors are
 * referenced by their index in `ForecastKnowledge.authors`.
 */
export interface ForecastFileOwner {
    author: number;
    /** Share of the file's recency-weighted commits made by this author (0..1). */
    share: number;
    /** Degree of authorship, normalised by the file's best author (0..1]. */
    doa: number;
    /** A significant author (normalised DOA above the threshold): counts for orphaning and the truck factor. */
    significant: boolean;
}

export interface ForecastFileKnowledge {
    /** Significant authors first (by DOA), then the next contributors; at most four. */
    owners: ForecastFileOwner[];
    /** The main owner (highest DOA). */
    main: number;
    /** No significant author was active in the last `inactiveWindows` windows. */
    orphaned: boolean;
    /** Significant authors still active. */
    activeOwners: number;
}

export interface ForecastAuthor {
    /** The name Git records (aliases merged); stays local: the scene shows initials by default. */
    name: string;
    /** Short, unique within the dataset (e.g. "A.M."). */
    initials: string;
    commits: number;
    /** Author time of the author's last commit (ms). */
    lastCommitAt: number | null;
    /** Committed in the last `inactiveWindows` windows. */
    active: boolean;
    /** Files of the city this author is a significant author of. */
    files: number;
    /** Files of the city this author is the main owner of. */
    owned: number;
}

export interface ForecastTruckFactor {
    /** Active authors to remove before more than half of the files have no active significant author. */
    value: number;
    /** Those authors, in removal order (indices into `authors`). */
    authors: number[];
    /** Share of files orphaned once they are gone. */
    orphanedShare: number;
    /** Avelino et al.'s truck factor on all authors, active or not. */
    classic: { value: number; authors: number[] };
}

export interface ForecastKnowledge {
    model: 'doa-recency';
    /** An author with no commit in this many trailing windows is inactive. */
    inactiveWindows: number;
    /** Half-life of a commit's weight, in windows. */
    halfLifeWindows: number;
    /** Normalised DOA a significant author needs. */
    threshold: number;
    /** Author time of the first commit of the activity span (ms), or null. */
    activeSince: number | null;
    /** Sorted by files owned (the palette follows this order). */
    authors: ForecastAuthor[];
    files: number;
    orphaned: number;
    /** Files exactly one active person knows. */
    singleOwner: number;
    truckFactor: ForecastTruckFactor;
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

/**
 * One window of the health timeline (#654): the project's health as it was at
 * the end of that window, replayed from the forecast's own mining (no second
 * Git walk). Knowledge figures use only the commits up to the window's end;
 * `storms` comes from a fix model trained on the windows before it (null for
 * the first two, which have nothing to train on).
 */
export interface ForecastHealthWindow {
    /** 0 = oldest. */
    window: number;
    /** Author time of the window's first and last commit (ms). */
    startAt: number | null;
    endAt: number | null;
    /** Hash of the window's last commit. */
    endCommit: string | null;
    /** Source files alive at the window's end. */
    files: number;
    /** Truck factor with inactive authors counted as gone, and the classic (everyone present) value. */
    truckFactor: number;
    truckFactorClassic: number;
    /** Files no active significant author knows. */
    orphaned: number;
    /** Files exactly one active person knows, and their share of `files`. */
    singleOwner: number;
    singleOwnerShare: number;
    /** Files the fix model of that time would have called a storm, or null. */
    storms: number | null;
}

/** The health timeline (#654); absent in datasets built before it. */
export interface ForecastHealth {
    model: 'replay-v1';
    windows: ForecastHealthWindow[];
    /** The headline trend over the last 6 windows ("Truck factor went 3 -> 1 in the last 6 windows (worse)"), for the scene. */
    trend?: string | null;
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
    /** How fix commits were recognised (#626; absent means 'subject'). */
    fixLabels?: ForecastFixLabels;
    /** Who knows the files and the truck factor (#640); absent in older datasets. */
    knowledge?: ForecastKnowledge;
    /** The project's health per window of history (#654); absent in older datasets. */
    health?: ForecastHealth;
    /** One sky per district from failure risk, knowledge and tests (#988); absent in older datasets. */
    climate?: ForecastClimate;
    /** The fine-tuned failure predictor (#1038); absent unless one was trained on this project. */
    learned?: ForecastLearned;
}

/** The room entity the runtime follows. */
export interface ForecastEntity {
    entityKind: 'forecast';
    entityId: 'main';
    status: 'idle' | 'loading' | 'ready' | 'error';
    revision: number;
    datasetUrl: string | null;
    /**
     * The Project briefing (#646) built on this revision, for the scene's
     * Briefing tour; absent until the host attached one (forecastBriefing.ts).
     */
    briefingUrl?: string | null;
    /**
     * Team ghosts (#1009): the team history of this revision
     * (`team-<rev>.json`, Spanish twin `team-<rev>.es.json`), for the Team
     * layer and the newcomer tour; null when the forecast has no city.
     */
    teamUrl?: string | null;
    message?: string;
}

/** The folder under the static root the datasets are written to. */
export const FORECAST_FOLDER = 'forecast';
