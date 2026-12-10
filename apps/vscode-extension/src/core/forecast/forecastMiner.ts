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
import type { ForecastCommit, ForecastFileChange, ForecastFixLabels } from './forecastModels';
import { isFixCommit, isFixMessage } from './forecastGitLog';

export interface ForecastMinerOptions {
    /** Windows wanted (fewer when the history is short). */
    targetWindows?: number;
    /** The smallest window, in commits. */
    minWindowSize?: number;
    /**
     * A fixed window size in commits (the evaluation's short horizon). Unset:
     * the history is split into `targetWindows` equal windows (the product).
     */
    windowSize?: number;
    /** A commit touching more files than this is a bulk move or reformat: renames apply, nothing counts. */
    bulkThreshold?: number;
    /** Which repository paths are part of the city (scope + code files). */
    include?: (path: string) => boolean;
    /** How fix commits are recognised: subject keywords (v1) or those plus reverts (v2, the default). */
    fixLabels?: ForecastFixLabels;
}

export const FORECAST_MINER_DEFAULTS = Object.freeze({
    targetWindows: 10,
    minWindowSize: 15,
    bulkThreshold: 100,
});

/** Co-change counts per commit are capped here: a 90-file commit says little about any one pair. */
const COUPLING_CAP = 30;
/** A co-change pair needs this many shared commits before it predicts anything. */
const MIN_PAIR_SUPPORT = 2;
const TEST_PATH = /(^|\/)(tests?|__tests__|spec|specs|testing)\/|(^|[/._-])(test|spec)s?[._-][^/]*$|[._-](test|spec)s?\.[^/.]+$/i;

/** Whether a path names a test file (directory or file-name convention). */
export function isTestPath(path: string): boolean {
    return TEST_PATH.test(path);
}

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
    /** Stable through renames: the key of the co-change graph. */
    id: number;
    /** Commits per author, ever (v2 ownership). */
    authorCommits: Map<string, number>;
    /** Exponentially decayed commit count, as of commit `decayAt`. */
    decay: number;
    decayAt: number;
    /** Who created the file (author identity, see `authorIdentity`): the Knowledge layer's first authorship (#640). */
    creator: string;
    /** Every counted change, in order: commit index and author identity (Knowledge layer, #640). */
    touchIndex: number[];
    touchWho: string[];
}

/** The identity the Knowledge layer tracks: email and name, so aliases can be merged later (#640). */
export function authorIdentity(commit: ForecastCommit): string {
    return commit.name === undefined ? commit.author : `${commit.author}\u001f${commit.name}`;
}

export interface ForecastSampleRow {
    path: string;
    state: ForecastFileState;
    /** Raw feature values (counts), model order. */
    raw: number[];
    /** log1p of the raw values: what the model sees before standardisation. */
    x: number[];
    /** The v2 feature values (FORECAST_FEATURES_V2 order), raw for display. */
    rawV2: number[];
    /** The v2 values the models see (counts log1p, ratios and flags as they are). */
    xV2: number[];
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
    if (options.windowSize && options.windowSize >= minSize) {
        const fixed = Math.floor(options.windowSize);
        const windows = Math.max(0, Math.min(target, Math.floor(count / fixed) - 1));
        return windows ? { windows, windowSize: fixed, warmup: count - windows * fixed } : { windows: 0, windowSize: 0, warmup: count };
    }
    // One window's worth of warm-up, so the first snapshot already has a past.
    const windows = Math.max(0, Math.min(target, Math.floor(count / minSize) - 1));
    if (windows === 0) {
        return { windows: 0, windowSize: 0, warmup: count };
    }
    const windowSize = Math.floor(count / (windows + 1));
    return { windows, windowSize, warmup: count - windows * windowSize };
}

function newState(path: string, index: number, slots: number, id: number, creator: string): ForecastFileState {
    const zeros = () => new Array<number>(slots).fill(0);
    return {
        path, first: index, last: index, changesAll: 0, fixesAll: 0, net: 0, binary: false,
        changes: zeros(), churn: zeros(), fixes: zeros(), coupling: zeros(), authors: new Array(slots),
        changedIn: new Set(), fixedIn: new Set(),
        id, authorCommits: new Map(), decay: 0, decayAt: index,
        creator, touchIndex: [], touchWho: [],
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

/** What the v2 features need beyond the file's own state, all as of the window boundary. */
export interface ForecastV2Context {
    /** Commit index of the boundary (the window's last commit). */
    end: number;
    /** Decay constant in commits (half-life one window). */
    tau: number;
    /** Changes in the closing window per directory, every file counted. */
    dirChanges: ReadonlyMap<string, number>;
    /** Co-change counts of this file with others (state id -> shared commits). */
    partners: ReadonlyMap<number, number> | undefined;
    /** Living files by state id. */
    alive: ReadonlyMap<number, ForecastFileState>;
}

export function directoryOf(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash < 0 ? '' : path.slice(0, slash);
}

/**
 * The extra v2 features of a file at the end of window t (FORECAST_FEATURES_V2_EXTRA
 * order). Like `featuresAt`, they read only commits up to the boundary.
 */
export function v2ExtraFeaturesAt(state: ForecastFileState, window: number, context: ForecastV2Context): number[] {
    const slot = window + 1;
    let top = 0;
    state.authorCommits.forEach((count) => { top = Math.max(top, count); });
    const ownership = state.changesAll > 0 ? top / state.changesAll : 1;
    const recent = state.churn[slot];
    const before = (sumSlots(state.churn, slot - 2, slot - 1)) / 2;
    let coMax = 0;
    let coPartners = 0;
    context.partners?.forEach((shared, partnerId) => {
        const partner = context.alive.get(partnerId);
        if (!partner || shared < MIN_PAIR_SUPPORT || partner.changes[slot] === 0) { return; }
        coPartners += 1;
        coMax = Math.max(coMax, shared / Math.max(1, partner.changesAll));
    });
    return [
        state.decay * Math.exp(-(context.end - state.decayAt) / context.tau),
        state.fixesAll / (state.changesAll + 1),
        ownership,
        state.authorCommits.size,
        Math.log1p(recent) - Math.log1p(before),
        Math.min(1, coMax),
        coPartners,
        Math.max(0, (context.dirChanges.get(directoryOf(state.path)) ?? 0) - state.changes[slot]),
        isTestPath(state.path) ? 1 : 0,
    ];
}

/** Which v2 extras are counts (log1p before the model) rather than ratios, signed trends or flags. */
const V2_EXTRA_IS_COUNT = [true, false, false, true, false, false, true, true, false];

export function transformV2Extra(raw: number[]): number[] {
    return raw.map((value, j) => (V2_EXTRA_IS_COUNT[j] ? Math.log1p(Math.max(0, value)) : value));
}

interface ChangeEvent {
    index: number;
    slot: number;
    window: number;
    bulk: boolean;
    fix: boolean;
    author: string;
    /** `authorIdentity` of the commit. */
    identity: string;
    partners: number;
    tau: number;
}

/** The co-change graph: state id -> (partner id -> shared commits). Small commits only. */
type CoChange = Map<number, Map<number, number>>;

function recordPairs(coChange: CoChange, ids: number[]): void {
    for (let a = 0; a < ids.length; a += 1) {
        for (let b = 0; b < ids.length; b += 1) {
            if (a === b) { continue; }
            const row = coChange.get(ids[a]) ?? new Map<number, number>();
            coChange.set(ids[a], row);
            row.set(ids[b], (row.get(ids[b]) ?? 0) + 1);
        }
    }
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

function recordChange(files: Map<string, ForecastFileState>, change: ForecastFileChange, event: ChangeEvent, slots: number, ids: { next: number }): ForecastFileState {
    followRename(files, change);
    let state = files.get(change.path);
    if (!state) {
        state = newState(change.path, event.index, slots, ids.next, event.identity);
        ids.next += 1;
        files.set(change.path, state);
    }
    state.binary = state.binary || change.binary;
    state.net += change.added - change.deleted;
    if (event.bulk) {
        return state;
    }
    const slot = event.slot;
    state.changesAll += 1;
    state.last = event.index;
    state.changes[slot] += 1;
    state.churn[slot] += change.added + change.deleted;
    state.coupling[slot] += event.partners;
    (state.authors[slot] ??= new Set()).add(event.author);
    state.authorCommits.set(event.author, (state.authorCommits.get(event.author) ?? 0) + 1);
    state.decay = state.decay * Math.exp(-(event.index - state.decayAt) / event.tau) + 1;
    state.decayAt = event.index;
    state.touchIndex.push(event.index);
    state.touchWho.push(event.identity);
    if (event.fix) {
        state.fixesAll += 1;
        state.fixes[slot] += 1;
    }
    if (event.window >= 0) {
        state.changedIn.add(event.window);
        if (event.fix) { state.fixedIn.add(event.window); }
    }
    return state;
}

/** The miner's running state: every living file, the co-change graph, the snapshots taken so far. */
interface MinerWorld {
    files: Map<string, ForecastFileState>;
    alive: Map<number, ForecastFileState>;
    coChange: CoChange;
    ids: { next: number };
    slots: number;
    tau: number;
    include: (path: string) => boolean;
    snapshots: ForecastSampleRow[][];
}

/** Changes per directory in one window slot, every file counted (sibling activity). */
function directoryChanges(files: ReadonlyMap<string, ForecastFileState>, slot: number): Map<string, number> {
    const dirChanges = new Map<string, number>();
    for (const state of files.values()) {
        const changed = state.changes[slot];
        if (changed) {
            const dir = directoryOf(state.path);
            dirChanges.set(dir, (dirChanges.get(dir) ?? 0) + changed);
        }
    }
    return dirChanges;
}

/** The sample rows of every living source file at the end of a window, sorted by path. */
function takeSnapshot(world: MinerWorld, window: number, end: number): void {
    const rows: ForecastSampleRow[] = [];
    const dirChanges = directoryChanges(world.files, window + 1);
    for (const [path, state] of world.files) {
        if (state.binary || !world.include(path)) {
            continue;
        }
        const raw = featuresAt(state, window, end);
        const extra = v2ExtraFeaturesAt(state, window, { end, tau: world.tau, dirChanges, partners: world.coChange.get(state.id), alive: world.alive });
        const x = transformFeatures(raw);
        rows.push({ path, state, raw, x, rawV2: [...raw, ...extra], xV2: [...x, ...transformV2Extra(extra)] });
    }
    rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    world.snapshots.push(rows);
}

/** Applies one commit: its file changes, its co-change pairs (small commits only) and its deletions. */
function applyCommit(world: MinerWorld, commit: ForecastCommit, event: ChangeEvent): void {
    const touched: number[] = [];
    for (const change of commit.files) {
        const state = recordChange(world.files, change, event, world.slots, world.ids);
        world.alive.set(state.id, state);
        touched.push(state.id);
    }
    if (!event.bulk && touched.length <= COUPLING_CAP) {
        recordPairs(world.coChange, Array.from(new Set(touched)));
    }
    for (const gone of commit.deleted) {
        const state = world.files.get(gone);
        if (state) { world.alive.delete(state.id); }
        world.files.delete(gone);
    }
}

export function mineForecastHistory(commits: ReadonlyArray<ForecastCommit>, options: ForecastMinerOptions = {}): ForecastMining {
    const plan = planWindows(commits.length, options);
    const bulkThreshold = options.bulkThreshold ?? FORECAST_MINER_DEFAULTS.bulkThreshold;
    const isFix = (options.fixLabels ?? 'subject-reverts') === 'subject' ? isFixMessage : isFixCommit;
    const tau = Math.max(1, plan.windowSize) / Math.LN2;
    const world: MinerWorld = {
        files: new Map(), alive: new Map(), coChange: new Map(), ids: { next: 0 }, slots: plan.windows + 1, tau,
        include: options.include ?? (() => true), snapshots: [],
    };
    const authors = new Set<string>();
    let bulkCommits = 0;
    let fixCommits = 0;

    const windowOf = (index: number): number => (index < plan.warmup
        ? -1
        : Math.min(plan.windows - 1, Math.floor((index - plan.warmup) / Math.max(1, plan.windowSize))));

    commits.forEach((commit, index) => {
        const window = windowOf(index);
        const bulk = commit.files.length > bulkThreshold;
        const fix = isFix(commit.subject);
        bulkCommits += bulk ? 1 : 0;
        fixCommits += fix && !bulk ? 1 : 0;
        authors.add(commit.author);
        applyCommit(world, commit, { index, slot: window + 1, window, bulk, fix, author: commit.author, identity: authorIdentity(commit), partners: Math.min(commit.files.length, COUPLING_CAP) - 1, tau });
        const closesWindow = window >= 0 && (index === commits.length - 1 || windowOf(index + 1) !== window);
        if (closesWindow) {
            takeSnapshot(world, window, index);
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
        snapshots: world.snapshots,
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
