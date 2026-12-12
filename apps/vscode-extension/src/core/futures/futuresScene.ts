import type { BranchFileDelta, FileSideMetrics } from '../metrics/branchMetricsDelta';
import { compareFutures, futureStatusText, type CriterionResult, type FutureRow, type FuturesSuggestion } from './futuresCompare';
import { layoutFuturesCity, type FuturesDistrict, type FuturesLot } from './futuresLayout';
import type { FutureRecord, FutureStatus, FuturesSession, FuturesSessionStatus } from './futuresModels';

/**
 * The XR `futures` mode (#1006): the scene dataset that sets a futures
 * session's alternatives side by side on the analysis table. The base city
 * is the classic analysis of the folder; each future is the same ground plan
 * with every file drawn as that future leaves it: added files appear, edited
 * files are coloured by what they did to complexity, deleted files stand as
 * ghosts. One layout is computed over the union of every city's paths, so a
 * file stands on the same lot in every city and the eye compares like for
 * like. Pure (no I/O): futuresSceneService.ts reads the files and writes the
 * dataset; the browser runtime only draws it.
 */

/** 2: a future's unchanged and pending files are a shorthand string (see FuturesBuildingShorthand). */
export const FUTURES_SCENE_SCHEMA_VERSION = 2;
/** Where the datasets are written, under the analysis server's static root. */
export const FUTURES_SCENE_FOLDER = 'futures';
export const FUTURES_NONE_MESSAGE = 'No alternative futures for this repository yet. Start Alternative futures from the IDE or VS Code.';
/** A complexity growth this large in one file is drawn in the strong warning colour. */
export const FUTURES_MUCH_WORSE_DELTA = 5;
/** At most this many sessions are listed for the session picker. */
export const FUTURES_SCENE_MAX_SESSIONS = 10;

/**
 * Okabe & Ito (colour-blind safe, the palette of the forecast's Knowledge
 * layer): amber and vermillion for more complexity, sky blue for less,
 * bluish green for new files; slate greys for what did not change.
 */
export const FUTURES_COLORS = Object.freeze({
    base: '#7b8ba3',
    unchanged: '#3e4a5c',
    pending: '#2c3646',
    same: '#b8c2cf',
    worse: '#E69F00',
    muchWorse: '#D55E00',
    better: '#56B4E9',
    added: '#009E73',
    deleted: '#dbe4f0',
});

export type FuturesBuildingState = 'base' | 'unchanged' | 'pending' | 'added' | 'modified' | 'renamed' | 'deleted';
export type FuturesBuildingTone = 'base' | 'unchanged' | 'pending' | 'same' | 'worse' | 'much-worse' | 'better' | 'new' | 'gone';

const TONE_COLOR: Readonly<Record<FuturesBuildingTone, string>> = Object.freeze({
    base: FUTURES_COLORS.base,
    unchanged: FUTURES_COLORS.unchanged,
    pending: FUTURES_COLORS.pending,
    same: FUTURES_COLORS.same,
    worse: FUTURES_COLORS.worse,
    'much-worse': FUTURES_COLORS.muchWorse,
    better: FUTURES_COLORS.better,
    new: FUTURES_COLORS.added,
    gone: FUTURES_COLORS.deleted,
});

export const FUTURES_LEGEND: readonly { readonly tone: FuturesBuildingTone; readonly color: string; readonly label: string }[] = Object.freeze([
    { tone: 'new', color: FUTURES_COLORS.added, label: 'New file' },
    { tone: 'worse', color: FUTURES_COLORS.worse, label: 'More complex' },
    { tone: 'much-worse', color: FUTURES_COLORS.muchWorse, label: `+${FUTURES_MUCH_WORSE_DELTA} or more` },
    { tone: 'better', color: FUTURES_COLORS.better, label: 'Simpler' },
    { tone: 'same', color: FUTURES_COLORS.same, label: 'Edited, same complexity' },
    { tone: 'gone', color: FUTURES_COLORS.deleted, label: 'Deleted (ghost)' },
]);

/** One file of the classic analysis, its path relative to the analysed folder. */
export interface FuturesBaseFile {
    readonly path: string;
    readonly loc: number;
    readonly complexity: number | null;
}

/**
 * A file a future did not touch (`unchanged`) or has not been measured yet
 * (`pending`): it stands on its lot exactly as in the base city (height and
 * metrics), drawn in `shorthandColors[state]`. Most files of a large
 * project are untouched by every future, so spelling them out once per
 * future made the dataset grow with project size times futures (2,000
 * files and three futures: 1.9 MB a revision, re-fetched on every change).
 */
export type FuturesBuildingShorthand = 'unchanged' | 'pending';

export interface FuturesSceneMetrics {
    readonly loc: number;
    readonly complexity: number | null;
}

export interface FuturesSceneBuilding {
    readonly state: FuturesBuildingState;
    readonly tone: FuturesBuildingTone;
    readonly color: string;
    /** Normalised height in [0, 1] (the runtime maps it to the table's height range). */
    readonly height: number;
    /** Deleted files: drawn as translucent ghosts at their base height. */
    readonly ghost: boolean;
    readonly before: FuturesSceneMetrics | null;
    readonly after: FuturesSceneMetrics | null;
    readonly additions: number;
    readonly deletions: number;
    /** The old path of a renamed file. */
    readonly oldPath: string | null;
}

export interface FuturesScenePlaque {
    readonly title: string;
    readonly status: string;
    readonly lines: readonly string[];
    /** `pass`, `fail` or `none`: drawn as a coloured mark beside the tests line. */
    readonly tests: 'pass' | 'fail' | 'none';
}

export interface FuturesSceneCity {
    /** `base`, or the future's letter. */
    readonly id: string;
    readonly kind: 'base' | 'future';
    readonly label: string;
    readonly status: FutureStatus | 'base';
    readonly measured: boolean;
    readonly adoptable: boolean;
    readonly suggested: boolean;
    readonly row: FutureRow | null;
    readonly plaque: FuturesScenePlaque;
    readonly activity: string | null;
    readonly error: string | null;
    /** Aligned with `paths`; null where the file does not exist in this city; a shorthand where it stands as in the base. */
    readonly buildings: readonly (FuturesSceneBuilding | FuturesBuildingShorthand | null)[];
}

export interface FuturesSessionSummary {
    readonly id: string;
    readonly task: string;
    readonly status: FuturesSessionStatus;
    readonly createdAt: number;
    readonly futures: number;
}

export interface FuturesSceneDataset {
    readonly schemaVersion: typeof FUTURES_SCENE_SCHEMA_VERSION;
    /** `none`: the repository has no futures session (the base city alone is drawn). */
    readonly status: 'ready' | 'none';
    readonly message: string;
    readonly rootName: string;
    revision: number;
    readonly session: {
        readonly id: string;
        readonly task: string;
        readonly status: FuturesSessionStatus;
        readonly baseCommit: string;
        readonly baseBranch: string | null;
        readonly testCommand: string | null;
        readonly adoptedFutureId: string | null;
        readonly createdAt: number;
        readonly updatedAt: number;
    } | null;
    readonly sessions: readonly FuturesSessionSummary[];
    readonly heightMetric: 'complexity' | 'loc';
    readonly paths: readonly string[];
    readonly lots: readonly FuturesLot[];
    readonly districts: readonly FuturesDistrict[];
    readonly cities: readonly FuturesSceneCity[];
    readonly criteria: readonly CriterionResult[];
    readonly tradeoffs: readonly string[];
    readonly suggestion: FuturesSuggestion | null;
    readonly legend: typeof FUTURES_LEGEND;
    /** The colour of each shorthand building. */
    readonly shorthandColors: Readonly<Record<FuturesBuildingShorthand, string>>;
}

export interface FuturesSceneInput {
    readonly rootName: string;
    readonly baseFiles: readonly FuturesBaseFile[];
    /** Null when the repository has no futures session. */
    readonly session: FuturesSession | null;
    readonly sessions?: readonly FuturesSession[];
    /**
     * A report path (relative to the session's project folder) as a path
     * relative to the analysed folder; null when the file lies outside it.
     */
    readonly mapPath?: (reportPath: string) => string | null;
    readonly revision?: number;
}

// ---- buildings -----------------------------------------------------------------

/** The file changes of one future, keyed by their path in the analysed folder. */
interface FutureChanges {
    readonly byPath: Map<string, BranchFileDelta>;
    /** Old paths of renamed files: ghosts in this future. */
    readonly renamedFrom: Set<string>;
}

function changesOf(future: FutureRecord, mapPath: (reportPath: string) => string | null): FutureChanges {
    const byPath = new Map<string, BranchFileDelta>();
    const renamedFrom = new Set<string>();
    for (const file of future.report?.files ?? []) {
        const mapped = mapPath(file.path);
        if (mapped) {
            byPath.set(mapped, file);
        }
        const old = file.status === 'renamed' && file.oldPath ? mapPath(file.oldPath) : null;
        if (old) {
            renamedFrom.add(old);
        }
    }
    return { byPath, renamedFrom };
}

function toneOfDelta(delta: FileSideMetrics | null): FuturesBuildingTone {
    const grown = delta?.complexity ?? 0;
    if (grown >= FUTURES_MUCH_WORSE_DELTA) { return 'much-worse'; }
    if (grown > 0) { return 'worse'; }
    if (grown < 0) { return 'better'; }
    return 'same';
}

function baseMetrics(file: FuturesBaseFile | undefined): FuturesSceneMetrics | null {
    return file ? { loc: file.loc, complexity: file.complexity } : null;
}

/** The base metrics moved by the measured delta (so a future's numbers share the base city's scale). */
function shifted(base: FuturesSceneMetrics | null, change: BranchFileDelta): FuturesSceneMetrics {
    const delta = change.delta;
    if (base && delta) {
        return { loc: Math.max(0, base.loc + delta.codeLines), complexity: base.complexity === null ? change.after?.complexity ?? null : Math.max(0, base.complexity + delta.complexity) };
    }
    if (change.after) {
        return { loc: change.after.codeLines, complexity: change.after.complexity };
    }
    return base ?? { loc: change.additions, complexity: null };
}

interface BuildingDraft {
    readonly state: FuturesBuildingState;
    readonly tone: FuturesBuildingTone;
    readonly before: FuturesSceneMetrics | null;
    readonly after: FuturesSceneMetrics | null;
    readonly additions?: number;
    readonly deletions?: number;
    readonly oldPath?: string | null;
}

function changedDraft(change: BranchFileDelta, base: FuturesSceneMetrics | null): BuildingDraft {
    const counts = { additions: change.additions, deletions: change.deletions };
    if (change.status === 'deleted') {
        return { state: 'deleted', tone: 'gone', before: base, after: null, ...counts };
    }
    if (change.status === 'added') {
        return { state: 'added', tone: 'new', before: null, after: shifted(null, change), ...counts };
    }
    const state: FuturesBuildingState = change.status === 'renamed' ? 'renamed' : 'modified';
    return { state, tone: toneOfDelta(change.delta), before: base, after: shifted(base, change), oldPath: change.oldPath, ...counts };
}

/** What one file looks like in one future (null: it does not exist there). */
function futureDraft(filePath: string, base: FuturesBaseFile | undefined, changes: FutureChanges | null): BuildingDraft | null {
    const before = baseMetrics(base);
    if (!changes) {
        return before ? { state: 'pending', tone: 'pending', before, after: before } : null;
    }
    const change = changes.byPath.get(filePath);
    if (change) {
        return changedDraft(change, before);
    }
    if (changes.renamedFrom.has(filePath)) {
        return { state: 'deleted', tone: 'gone', before, after: null };
    }
    return before ? { state: 'unchanged', tone: 'unchanged', before, after: before } : null;
}

type HeightScale = (metrics: FuturesSceneMetrics | null) => number;

function metricOf(metrics: FuturesSceneMetrics | null, metric: 'complexity' | 'loc'): number {
    if (!metrics) { return 0; }
    return Math.max(0, metric === 'complexity' ? metrics.complexity ?? 0 : metrics.loc);
}

function heightScale(metric: 'complexity' | 'loc', drafts: readonly (BuildingDraft | null)[]): HeightScale {
    let max = 0;
    for (const draft of drafts) {
        max = Math.max(max, Math.log1p(metricOf(draft?.after ?? draft?.before ?? null, metric)));
    }
    const top = max || 1;
    return (metrics) => Math.pow(Math.log1p(metricOf(metrics, metric)) / top, 1.35);
}

const SHORTHAND_COLORS: Readonly<Record<FuturesBuildingShorthand, string>> = Object.freeze({
    unchanged: FUTURES_COLORS.unchanged,
    pending: FUTURES_COLORS.pending,
});

/** Unchanged and pending files always carry the base metrics (futureDraft), so the base building describes them. */
function shorthandOf(draft: BuildingDraft): FuturesBuildingShorthand | null {
    return draft.state === 'unchanged' || draft.state === 'pending' ? draft.state : null;
}

/** Lots and districts in the unit square: four decimals are a tenth of a millimetre on a 1 m table. */
function roundedLot<T extends FuturesLot>(lot: T): T {
    const round = (value: number): number => Math.round(value * 1e4) / 1e4;
    return { ...lot, x: round(lot.x), z: round(lot.z), w: round(lot.w), d: round(lot.d) };
}

function finishBuilding(draft: BuildingDraft, scale: HeightScale): FuturesSceneBuilding {
    const ghost = draft.state === 'deleted';
    return {
        state: draft.state,
        tone: draft.tone,
        color: TONE_COLOR[draft.tone],
        height: Math.round(scale(ghost ? draft.before : draft.after) * 1e4) / 1e4,
        ghost,
        before: draft.before,
        after: draft.after,
        additions: draft.additions ?? 0,
        deletions: draft.deletions ?? 0,
        oldPath: draft.oldPath ?? null,
    };
}

// ---- plaques -------------------------------------------------------------------

function signedNumber(value: number): string {
    return value > 0 ? `+${value}` : String(value);
}

function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function testsMark(row: FutureRow): FuturesScenePlaque['tests'] {
    if (row.tests === 'passed') { return 'pass'; }
    return row.tests === 'failed' ? 'fail' : 'none';
}

/** The plaque over one future's city: its numbers once measured, else what it is doing. */
export function futurePlaque(future: FutureRecord, row: FutureRow): FuturesScenePlaque {
    const title = `${future.id} · ${future.strategy.label}`;
    const status = futureStatusText(future.status);
    if (!row.measured) {
        const waiting = future.error ? `Error: ${future.error}` : future.activity ?? 'Not measured yet';
        return { title, status, lines: [waiting], tests: 'none' };
    }
    const tests = testsMark(row);
    const testsLine = tests === 'pass' ? 'Tests pass' : tests === 'fail' ? 'Tests FAIL' : 'No tests run';
    return {
        title,
        status,
        lines: [
            `Complexity ${signedNumber(row.complexityDelta)}${row.testComplexityDelta !== 0 ? ` (tests ${signedNumber(row.testComplexityDelta)})` : ''}`,
            `LOC ${signedNumber(row.codeLinesDelta)}`,
            `${plural(row.filesChanged, 'file')} changed${row.filesAdded > 0 ? `, ${row.filesAdded} new` : ''}`,
            `+${row.additions} / -${row.deletions} lines`,
            testsLine,
        ],
        tests,
    };
}

function basePlaque(session: FuturesSession | null, files: number): FuturesScenePlaque {
    const lines = [plural(files, 'file')];
    if (session) {
        lines.push(`Commit ${session.baseCommit.slice(0, 10)}${session.baseBranch ? ` on ${session.baseBranch}` : ''}`);
    }
    return { title: 'Base', status: session ? 'where every future starts' : 'the project today', lines, tests: 'none' };
}

// ---- the dataset ----------------------------------------------------------------

function sessionInfo(session: FuturesSession): NonNullable<FuturesSceneDataset['session']> {
    return {
        id: session.id,
        task: session.task,
        status: session.status,
        baseCommit: session.baseCommit,
        baseBranch: session.baseBranch,
        testCommand: session.testCommand,
        adoptedFutureId: session.adoptedFutureId,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
    };
}

function summaryOf(session: FuturesSession): FuturesSessionSummary {
    return { id: session.id, task: session.task.split(/\r?\n/)[0]?.slice(0, 200) ?? '', status: session.status, createdAt: session.createdAt, futures: session.futures.length };
}

/** Every path any city draws: the base files, then each future's new files, sorted. */
function unionPaths(baseFiles: readonly FuturesBaseFile[], changes: readonly (FutureChanges | null)[]): string[] {
    const paths = new Set(baseFiles.map((file) => file.path));
    for (const entry of changes) {
        for (const filePath of entry?.byPath.keys() ?? []) {
            paths.add(filePath);
        }
    }
    return [...paths].sort();
}

function heightMetricOf(baseFiles: readonly FuturesBaseFile[]): 'complexity' | 'loc' {
    const withComplexity = baseFiles.filter((file) => file.complexity !== null && file.complexity > 0).length;
    return baseFiles.length > 0 && withComplexity >= baseFiles.length * 0.5 ? 'complexity' : 'loc';
}

/** Lot weight: the largest size the file has in any city, so a file added in one future still gets room. */
function lotWeights(drafts: readonly (readonly (BuildingDraft | null)[])[], count: number): number[] {
    const weights: number[] = [];
    for (let index = 0; index < count; index += 1) {
        let loc = 0;
        for (const city of drafts) {
            const draft = city[index];
            loc = Math.max(loc, draft?.after?.loc ?? 0, draft?.before?.loc ?? 0);
        }
        weights.push(Math.sqrt(Math.max(12, loc)));
    }
    return weights;
}

function cityOf(future: FutureRecord, row: FutureRow, suggestion: FuturesSuggestion | null, buildings: (FuturesSceneBuilding | FuturesBuildingShorthand | null)[]): FuturesSceneCity {
    return {
        id: future.id,
        kind: 'future',
        label: future.strategy.label,
        status: future.status,
        measured: row.measured,
        adoptable: future.status === 'ready' && future.branch !== null && future.commit !== null,
        suggested: suggestion?.futureId === future.id,
        row,
        plaque: futurePlaque(future, row),
        activity: future.activity,
        error: future.error,
        buildings,
    };
}

/** The whole scene dataset: the shared ground plan, the base city and one city per future. */
export function buildFuturesScene(input: FuturesSceneInput): FuturesSceneDataset {
    const mapPath = input.mapPath ?? ((reportPath: string) => reportPath);
    const session = input.session;
    const futures = session?.futures ?? [];
    const changes = futures.map((future) => (future.report ? changesOf(future, mapPath) : null));
    const paths = unionPaths(input.baseFiles, changes);
    const baseByPath = new Map(input.baseFiles.map((file) => [file.path, file]));
    const baseDrafts = paths.map((filePath): BuildingDraft | null => {
        const before = baseMetrics(baseByPath.get(filePath));
        return before ? { state: 'base', tone: 'base', before, after: before } : null;
    });
    const futureDrafts = futures.map((_, index) => paths.map((filePath) => futureDraft(filePath, baseByPath.get(filePath), changes[index] ?? null)));
    const metric = heightMetricOf(input.baseFiles);
    const scale = heightScale(metric, [...baseDrafts, ...futureDrafts.flat()]);
    const finish = (drafts: readonly (BuildingDraft | null)[]): (FuturesSceneBuilding | null)[] => drafts.map((draft) => (draft ? finishBuilding(draft, scale) : null));
    const finishFuture = (drafts: readonly (BuildingDraft | null)[]): (FuturesSceneBuilding | FuturesBuildingShorthand | null)[] => drafts.map((draft) => (draft ? shorthandOf(draft) ?? finishBuilding(draft, scale) : null));
    const comparison = session ? compareFutures(session) : { rows: [], criteria: [], tradeoffs: [], suggestion: null };
    const layout = layoutFuturesCity(paths, lotWeights([baseDrafts, ...futureDrafts], paths.length));
    const baseCity: FuturesSceneCity = {
        id: 'base', kind: 'base', label: 'Base', status: 'base', measured: true, adoptable: false, suggested: false, row: null,
        plaque: basePlaque(session, input.baseFiles.length), activity: null, error: null, buildings: finish(baseDrafts),
    };
    return {
        schemaVersion: FUTURES_SCENE_SCHEMA_VERSION,
        status: session ? 'ready' : 'none',
        message: session ? '' : FUTURES_NONE_MESSAGE,
        rootName: input.rootName,
        revision: input.revision ?? 0,
        session: session ? sessionInfo(session) : null,
        sessions: (input.sessions ?? (session ? [session] : [])).slice(0, FUTURES_SCENE_MAX_SESSIONS).map(summaryOf),
        heightMetric: metric,
        paths,
        lots: layout.lots.map(roundedLot),
        districts: layout.districts.map(roundedLot),
        cities: [baseCity, ...futures.map((future, index) => cityOf(future, comparison.rows[index] as FutureRow, comparison.suggestion, finishFuture(futureDrafts[index] ?? [])))],
        criteria: comparison.criteria,
        tradeoffs: comparison.tradeoffs,
        suggestion: comparison.suggestion,
        legend: FUTURES_LEGEND,
        shorthandColors: SHORTHAND_COLORS,
    };
}

/**
 * A city's building at a path index, the shorthand spelled out against the
 * base city: what the browser runtime draws (it does the same on load).
 */
export function resolveFuturesBuilding(dataset: Pick<FuturesSceneDataset, 'cities' | 'shorthandColors'>, cityId: string, index: number): FuturesSceneBuilding | null {
    const raw = dataset.cities.find((city) => city.id === cityId)?.buildings[index] ?? null;
    if (typeof raw !== 'string') {
        return raw;
    }
    const base = dataset.cities.find((city) => city.kind === 'base')?.buildings[index];
    if (!base || typeof base === 'string') {
        return null;
    }
    return { ...base, state: raw, tone: raw, color: dataset.shorthandColors[raw], after: base.before };
}
