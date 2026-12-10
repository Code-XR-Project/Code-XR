/**
 * Turns a project's history into training samples (docs/forecast/README.md).
 *
 * The commits (oldest first) are cut into K windows of equal commit count;
 * whatever precedes them is warm-up history. At the end of every window each
 * living file gets a feature vector computed ONLY from commits up to that
 * point, and the label of that sample is what happened to the file in the
 * NEXT window (changed at all / touched by a bug-fix commit). Renames carry a
 * file's history to its new path; deletions take it out of the city.
 */
import type { ForecastCommit, ForecastFileChange } from './forecastModels';
import { isFixMessage } from './forecastGitLog';

export interface ForecastMinerOptions {
    /** Windows wanted (fewer when the history is short). */
    targetWindows?: number;
    /** The smallest window, in commits. */
    minWindowSize?: number;
    /** A commit touching more files than this is a bulk move or reformat: renames apply, nothing counts. */
    bulkThreshold?: number;
    /** Which repository paths are part of the city (scope + code files). */
    include?: (path: string) => boolean;
}

export const FORECAST_MINER_DEFAULTS = Object.freeze({
    targetWindows: 10,
    minWindowSize: 15,
    bulkThreshold: 100,
});

/** Co-change counts per commit are capped here: a 90-file commit says little about any one pair. */
const COUPLING_CAP = 30;

/** Per-file history, followed through renames. Labels live here so a rename never loses one. */
export interface ForecastFileState {
    path: string;
    first: number;
    last: number;
    changesAll: number;
    fixesAll: number;
    net: number;
    binary: boolean;
    /** Window slots: 0 is the warm-up, slot w+1 is window w. */
    changes: number[];
    churn: number[];
    fixes: number[];
    coupling: number[];
    authors: Array<Set<string> | undefined>;
    changedIn: Set<number>;
    fixedIn: Set<number>;
}

export interface ForecastSampleRow {
    path: string;
    state: ForecastFileState;
    /** Raw feature values (counts), model order. */
    raw: number[];
    /** log1p of the raw values: what the model sees before standardisation. */
    x: number[];
}

export interface ForecastMining {
    windows: number;
    windowSize: number;
    warmup: number;
    windowedCommits: number;
    bulkCommits: number;
    fixCommits: number;
    authors: number;
    /** snapshots[t]: features at the end of window t. */
    snapshots: ForecastSampleRow[][];
}

/** How many windows of what size a history of `count` commits allows (0 windows: too short). */
export function planWindows(count: number, options: ForecastMinerOptions = {}): { windows: number; windowSize: number; warmup: number } {
    const target = options.targetWindows ?? FORECAST_MINER_DEFAULTS.targetWindows;
    const minSize = options.minWindowSize ?? FORECAST_MINER_DEFAULTS.minWindowSize;
    // One window's worth of warm-up, so the first snapshot already has a past.
    const windows = Math.max(0, Math.min(target, Math.floor(count / minSize) - 1));
    if (windows === 0) {
        return { windows: 0, windowSize: 0, warmup: count };
    }
    const windowSize = Math.floor(count / (windows + 1));
    return { windows, windowSize, warmup: count - windows * windowSize };
}

function newState(path: string, index: number, slots: number): ForecastFileState {
    const zeros = () => new Array<number>(slots).fill(0);
    return {
        path, first: index, last: index, changesAll: 0, fixesAll: 0, net: 0, binary: false,
        changes: zeros(), churn: zeros(), fixes: zeros(), coupling: zeros(), authors: new Array(slots),
        changedIn: new Set(), fixedIn: new Set(),
    };
}

function sumSlots(values: number[], from: number, to: number): number {
    let total = 0;
    for (let slot = Math.max(0, from); slot <= to; slot += 1) {
        total += values[slot];
    }
    return total;
}

/** The raw feature vector of a file at the end of window t (commit index `end`). Model order (FORECAST_FEATURES). */
export function featuresAt(state: ForecastFileState, window: number, end: number): number[] {
    const slot = window + 1;
    const authors = new Set<string>();
    for (let s = Math.max(0, slot - 2); s <= slot; s += 1) {
        state.authors[s]?.forEach((author) => authors.add(author));
    }
    return [
        state.changes[slot],
        sumSlots(state.changes, slot - 2, slot),
        sumSlots(state.churn, slot - 2, slot),
        authors.size,
        sumSlots(state.fixes, slot - 2, slot),
        state.fixesAll,
        state.changesAll,
        Math.max(0, end - state.first),
        Math.max(0, end - state.last),
        Math.max(0, state.net),
        sumSlots(state.coupling, slot - 2, slot),
    ];
}

export function transformFeatures(raw: number[]): number[] {
    return raw.map((value) => Math.log1p(Math.max(0, value)));
}

interface ChangeEvent {
    index: number;
    slot: number;
    window: number;
    bulk: boolean;
    fix: boolean;
    author: string;
    partners: number;
}

/** One file of one commit: follow a rename, then count the change (unless the commit is bulk). */
function followRename(files: Map<string, ForecastFileState>, change: ForecastFileChange): void {
    const renamed = change.previousPath ? files.get(change.previousPath) : undefined;
    if (renamed && change.previousPath !== change.path) {
        files.delete(change.previousPath!);
        renamed.path = change.path;
        files.set(change.path, renamed);
    }
}

function recordChange(files: Map<string, ForecastFileState>, change: ForecastFileChange, event: ChangeEvent, slots: number): void {
    followRename(files, change);
    const state = files.get(change.path) ?? newState(change.path, event.index, slots);
    files.set(change.path, state);
    state.binary = state.binary || change.binary;
    state.net += change.added - change.deleted;
    if (event.bulk) {
        return;
    }
    const slot = event.slot;
    state.changesAll += 1;
    state.last = event.index;
    state.changes[slot] += 1;
    state.churn[slot] += change.added + change.deleted;
    state.coupling[slot] += event.partners;
    (state.authors[slot] ??= new Set()).add(event.author);
    if (event.fix) {
        state.fixesAll += 1;
        state.fixes[slot] += 1;
    }
    if (event.window >= 0) {
        state.changedIn.add(event.window);
        if (event.fix) { state.fixedIn.add(event.window); }
    }
}

export function mineForecastHistory(commits: ReadonlyArray<ForecastCommit>, options: ForecastMinerOptions = {}): ForecastMining {
    const plan = planWindows(commits.length, options);
    const bulkThreshold = options.bulkThreshold ?? FORECAST_MINER_DEFAULTS.bulkThreshold;
    const include = options.include ?? (() => true);
    const slots = plan.windows + 1;
    const files = new Map<string, ForecastFileState>();
    const snapshots: ForecastSampleRow[][] = [];
    const authors = new Set<string>();
    let bulkCommits = 0;
    let fixCommits = 0;

    const windowOf = (index: number): number => (index < plan.warmup
        ? -1
        : Math.min(plan.windows - 1, Math.floor((index - plan.warmup) / Math.max(1, plan.windowSize))));

    const snapshot = (window: number, end: number): void => {
        const rows: ForecastSampleRow[] = [];
        for (const [path, state] of files) {
            if (state.binary || !include(path)) {
                continue;
            }
            const raw = featuresAt(state, window, end);
            rows.push({ path, state, raw, x: transformFeatures(raw) });
        }
        rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        snapshots.push(rows);
    };

    commits.forEach((commit, index) => {
        const window = windowOf(index);
        const slot = window + 1;
        const bulk = commit.files.length > bulkThreshold;
        const fix = isFixMessage(commit.subject);
        if (bulk) { bulkCommits += 1; }
        if (fix && !bulk) { fixCommits += 1; }
        authors.add(commit.author);
        const event: ChangeEvent = { index, slot, window, bulk, fix, author: commit.author, partners: Math.min(commit.files.length, COUPLING_CAP) - 1 };
        for (const change of commit.files) {
            recordChange(files, change, event, slots);
        }
        for (const gone of commit.deleted) {
            files.delete(gone);
        }
        const closesWindow = window >= 0 && (index === commits.length - 1 || windowOf(index + 1) !== window);
        if (closesWindow) {
            snapshot(window, index);
        }
    });

    return {
        windows: plan.windows,
        windowSize: plan.windowSize,
        warmup: plan.warmup,
        windowedCommits: plan.windows * plan.windowSize,
        bulkCommits,
        fixCommits,
        authors: authors.size,
        snapshots,
    };
}

/** Training pairs: features at the end of window t, label from window t+1. */
export function samplesFor(
    mining: ForecastMining,
    windows: ReadonlyArray<number>,
    target: 'change' | 'fix',
): { rows: ForecastSampleRow[]; y: number[] } {
    const rows: ForecastSampleRow[] = [];
    const y: number[] = [];
    for (const t of windows) {
        for (const row of mining.snapshots[t] ?? []) {
            rows.push(row);
            const labels = target === 'change' ? row.state.changedIn : row.state.fixedIn;
            y.push(labels.has(t + 1) ? 1 : 0);
        }
    }
    return { rows, y };
}
