/**
 * Anomaly detection over a project-evolution movie (#622).
 *
 * Pure and vscode-free: it reads the per-frame payloads the movie is made of
 * (one row per analysed file, the same JSON as `dataN.json`) and returns the
 * transitions where something unusual happened. It runs on the host once,
 * when the movie is written, and the result ships inside the movie's
 * manifest — the scene only draws it, so there is one implementation.
 *
 * Every signal is measured on the transition INTO a frame (frame i against
 * frame i - 1), so frame 0 never carries an anomaly. A transition is unusual
 * when its value is far from the movie's own typical transition, measured
 * with a robust z-score: (x - median) / (1.4826 * MAD). The median and the
 * median absolute deviation ignore the spikes they are looking for, unlike a
 * mean and a standard deviation, which a single big commit drags along.
 * When more than half of the transitions are identical (MAD = 0, common for
 * counts such as "files deleted"), the mean absolute deviation stands in
 * (scaled by 1.2533, the same normal-consistency factor), and a series with
 * no spread at all yields no anomaly.
 *
 * A z-score alone would flag "+6 lines" in a movie where nothing else ever
 * changes, so each signal also has an absolute floor and must be at least
 * twice the typical (median absolute) transition.
 */

export type EvolutionAnomalyKind =
    | 'churn-burst'
    | 'complexity-spike'
    | 'file-growth'
    | 'file-count-jump'
    | 'mass-delete'
    | 'mass-rename';

export type EvolutionAnomalyLevel = 'notable' | 'strong' | 'extreme';

export interface EvolutionAnomaly {
    /** Index of the frame the anomaly lands on (the "after" side of the transition). */
    frameIndex: number;
    /** Commit SHA (or the source label) of that frame. */
    commit: string;
    kind: EvolutionAnomalyKind;
    /** Robust z-score of the transition, one decimal, capped at 99. */
    severity: number;
    level: EvolutionAnomalyLevel;
    /** The files responsible, most responsible first, as the frame's `filePath`. */
    files: string[];
    /** One English line, e.g. "+1,240 / -310 LOC across 14 files, 6.1x the usual frame". */
    explanation: string;
}

export interface EvolutionAnomalyFrameInput {
    /** Commit SHA or label of the frame. */
    commit?: string;
    /** The frame's payload rows (one per file, or one per function). */
    rows: ReadonlyArray<Record<string, unknown>>;
}

export interface EvolutionAnomalyOptions {
    /** Robust z-score a transition must reach. Default 3.5 (Iglewicz & Hoaglin). */
    threshold?: number;
    /** Fewer transitions than this give no statistics worth trusting. Default 4. */
    minTransitions?: number;
    /** Most anomalies returned, strongest kept. Default 24. */
    maxAnomalies?: number;
    /** Most files listed per anomaly. Default 8. */
    maxFiles?: number;
}

import { baseName, compareText, describeMove, formatInt, plural, ratioText } from './evolutionAnomalyText';

export { formatInt } from './evolutionAnomalyText';

export const EVOLUTION_ANOMALY_DEFAULTS = Object.freeze({
    threshold: 3.5,
    minTransitions: 4,
    maxAnomalies: 24,
    maxFiles: 8,
});

/** Absolute floors: below these a change is never "unusual", whatever its z-score. */
const FLOORS = Object.freeze({
    churnLines: 50,
    complexity: 10,
    fileCount: 3,
    growthLines: 80,
});
/** A signal must also be this many times the typical (median absolute) transition. */
const MIN_RATIO = 2;
/** A grown file must end at least this many times its previous size. */
const MIN_GROWTH_FACTOR = 1.5;
/** A file is "responsible" for a burst when it carries at least this share of it. */
const SHARE_OF_CHANGE = 0.02;
const KIND_ORDER: EvolutionAnomalyKind[] = [
    'churn-burst',
    'complexity-spike',
    'file-growth',
    'file-count-jump',
    'mass-delete',
    'mass-rename',
];

interface FileMetrics {
    lines: number;
    complexity: number;
}

interface Transition {
    frameIndex: number;
    commit: string;
    linesAdded: number;
    linesRemoved: number;
    churn: number;
    churnByFile: Map<string, number>;
    complexityDelta: number;
    complexityByFile: Map<string, number>;
    added: string[];
    removed: string[];
    moved: Array<{ from: string; to: string }>;
    growth: Array<{ path: string; before: number; after: number }>;
    filesBefore: number;
    filesAfter: number;
    after: Map<string, FileMetrics>;
    before: Map<string, FileMetrics>;
}

interface RobustScale {
    median: number;
    scale: number;
    typical: number;
}

interface Finding {
    files: string[];
    explanation: string;
}

/**
 * One signal: its value per transition, its absolute floor, and how a
 * transition that passed is explained. `stats` is that signal's robust scale
 * over the whole movie.
 */
interface SignalDetector {
    kind: EvolutionAnomalyKind;
    floor: number;
    value: (t: Transition) => number;
    describe: (t: Transition, stats: RobustScale) => Finding | null;
}

const byLines = (files: Map<string, FileMetrics>) => (a: string, b: string) =>
    (files.get(b)?.lines ?? 0) - (files.get(a)?.lines ?? 0) || compareText(a, b);

// The biggest single-file growth of a transition: a file growing is measured
// against how much the biggest file usually grows in one frame — the same
// frame-level scale as the other signals, not the population of every file
// edit (mostly tiny, which made any real growth look extreme).
const largestGrowth = (t: Transition) => t.growth.reduce((most, g) => Math.max(most, g.after - g.before), 0);

const DETECTORS: SignalDetector[] = [
    {
        kind: 'churn-burst',
        floor: FLOORS.churnLines,
        value: (t) => t.churn,
        describe: (t, stats) => ({
            // Only the files that carry the burst, not every small edit that
            // happened to land in the same frame.
            files: topKeys(t.churnByFile)
                .filter((key) => (t.churnByFile.get(key) ?? 0) >= Math.max(FLOORS.churnLines / 5, t.churn * SHARE_OF_CHANGE)),
            explanation: `+${formatInt(t.linesAdded)} / -${formatInt(t.linesRemoved)} LOC across `
                + `${plural(t.churnByFile.size, 'file')}${ratioText(t.churn, stats.typical, 'frame')}`,
        }),
    },
    {
        kind: 'complexity-spike',
        floor: FLOORS.complexity,
        value: (t) => t.complexityDelta,
        describe: (t, stats) => {
            const risers = topKeys(t.complexityByFile)
                .filter((file) => (t.complexityByFile.get(file) ?? 0) >= Math.max(1, t.complexityDelta * SHARE_OF_CHANGE));
            const top = risers.length ? ` (top: ${baseName(risers[0])})` : '';
            return {
                files: risers,
                explanation: `Complexity +${formatInt(t.complexityDelta)}, mostly in ${plural(risers.length, 'file')}${top}${
                    ratioText(t.complexityDelta, stats.typical, 'rise')}`,
            };
        },
    },
    {
        kind: 'file-growth',
        floor: FLOORS.growthLines,
        value: largestGrowth,
        describe: (t, stats) => {
            const grown = t.growth
                .map((entry) => ({ ...entry, delta: entry.after - entry.before }))
                .filter((entry) => entry.delta >= Math.max(FLOORS.growthLines, stats.typical * MIN_RATIO)
                    && entry.after >= entry.before * MIN_GROWTH_FACTOR)
                .sort((a, b) => b.delta - a.delta || compareText(a.path, b.path));
            if (!grown.length) {
                return null;
            }
            const top = grown[0];
            const more = grown.length > 1 ? `, and ${plural(grown.length - 1, 'more file')}` : '';
            return {
                files: grown.map((entry) => entry.path),
                explanation: `${baseName(top.path)} grew ${formatInt(top.before)} -> ${formatInt(top.after)} LOC (+${formatInt(top.delta)})${more}`,
            };
        },
    },
    {
        kind: 'file-count-jump',
        floor: FLOORS.fileCount,
        value: (t) => t.added.length,
        describe: (t, stats) => ({
            files: [...t.added].sort(byLines(t.after)),
            explanation: `+${plural(t.added.length, 'new file')} (${formatInt(t.filesBefore)} -> ${formatInt(t.filesAfter)} in total)${
                ratioText(t.added.length, stats.typical, 'frame')}`,
        }),
    },
    {
        kind: 'mass-delete',
        floor: FLOORS.fileCount,
        value: (t) => t.removed.length,
        describe: (t) => {
            const removed = [...t.removed].sort(byLines(t.before));
            const lines = removed.reduce((total, file) => total + (t.before.get(file)?.lines ?? 0), 0);
            return { files: removed, explanation: `${plural(removed.length, 'file')} deleted (-${formatInt(lines)} LOC)` };
        },
    },
    {
        kind: 'mass-rename',
        floor: FLOORS.fileCount,
        value: (t) => t.moved.length,
        describe: (t) => ({
            files: t.moved.map((move) => move.to),
            explanation: `${plural(t.moved.length, 'file')} moved or renamed (e.g. ${describeMove(t.moved[0].from, t.moved[0].to)})`,
        }),
    },
];

export function detectEvolutionAnomalies(
    frames: ReadonlyArray<EvolutionAnomalyFrameInput>,
    options: EvolutionAnomalyOptions = {},
): EvolutionAnomaly[] {
    const { threshold, minTransitions, maxAnomalies, maxFiles } = resolveOptions(options);
    if (!Array.isArray(frames) || frames.length - 1 < minTransitions) {
        return [];
    }

    const transitions = buildTransitions(frames);
    const found: EvolutionAnomaly[] = [];
    for (const detector of DETECTORS) {
        const stats = robustScale(transitions.map(detector.value));
        for (const t of transitions) {
            const z = passes(detector.value(t), stats, threshold, detector.floor);
            const finding = z === null ? null : detector.describe(t, stats);
            if (z !== null && finding) {
                found.push(toAnomaly(t, detector.kind, z, finding, maxFiles));
            }
        }
    }

    const kindOrder = (anomaly: EvolutionAnomaly) => KIND_ORDER.indexOf(anomaly.kind);
    return found
        .sort((a, b) => b.severity - a.severity || a.frameIndex - b.frameIndex || kindOrder(a) - kindOrder(b))
        .slice(0, maxAnomalies)
        .sort((a, b) => a.frameIndex - b.frameIndex || kindOrder(a) - kindOrder(b));
}

/** Frame i - 1 against frame i, for every i >= 1. */
function buildTransitions(frames: ReadonlyArray<EvolutionAnomalyFrameInput>): Transition[] {
    const snapshots = frames.map((frame) => snapshotOf(frame?.rows));
    return snapshots.slice(1).map((snapshot, offset) =>
        compare(offset + 1, String(frames[offset + 1]?.commit ?? ''), snapshots[offset], snapshot));
}

function resolveOptions(options: EvolutionAnomalyOptions): Required<EvolutionAnomalyOptions> {
    const whole = (value: number | undefined, fallback: number, least: number) => Math.max(least, Math.floor(positive(value, fallback)));
    return {
        threshold: positive(options.threshold, EVOLUTION_ANOMALY_DEFAULTS.threshold),
        minTransitions: whole(options.minTransitions, EVOLUTION_ANOMALY_DEFAULTS.minTransitions, 2),
        maxAnomalies: whole(options.maxAnomalies, EVOLUTION_ANOMALY_DEFAULTS.maxAnomalies, 1),
        maxFiles: whole(options.maxFiles, EVOLUTION_ANOMALY_DEFAULTS.maxFiles, 1),
    };
}

function toAnomaly(t: Transition, kind: EvolutionAnomalyKind, z: number, finding: Finding, maxFiles: number): EvolutionAnomaly {
    const severity = Math.min(99, Math.round(z * 10) / 10);
    let level: EvolutionAnomalyLevel = 'notable';
    if (severity >= 8) {
        level = 'extreme';
    } else if (severity >= 5) {
        level = 'strong';
    }
    return {
        frameIndex: t.frameIndex,
        commit: t.commit,
        kind,
        severity,
        level,
        files: finding.files.slice(0, maxFiles),
        explanation: finding.explanation,
    };
}

/** Median and robust spread of a series, plus its median absolute value. */
export function robustScale(values: ReadonlyArray<number>): RobustScale {
    const clean = values.filter((value) => Number.isFinite(value));
    if (!clean.length) {
        return { median: 0, scale: 0, typical: 0 };
    }
    const middle = median(clean);
    const deviations = clean.map((value) => Math.abs(value - middle));
    const mad = median(deviations);
    let scale = 1.4826 * mad;
    if (!(scale > 0)) {
        const meanDeviation = deviations.reduce((sum, value) => sum + value, 0) / deviations.length;
        scale = 1.2533 * meanDeviation;
    }
    // The usual magnitude of a transition, zeros included: a series that is
    // mostly zero (files deleted per frame) has no "usual" to compare with.
    return { median: middle, scale: scale > 0 ? scale : 0, typical: median(clean.map((value) => Math.abs(value))) };
}

/** Robust z-score of `value` against `stats`, 0 when the series has no spread. */
export function zScore(value: number, stats: RobustScale): number {
    return stats.scale > 0 ? (value - stats.median) / stats.scale : 0;
}

function passes(value: number, stats: RobustScale, threshold: number, floor: number): number | null {
    if (!(value >= floor)) {
        return null;
    }
    if (stats.typical > 0 && value < stats.typical * MIN_RATIO) {
        return null;
    }
    const z = zScore(value, stats);
    return z >= threshold ? z : null;
}

function median(values: ReadonlyArray<number>): number {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function snapshotOf(rows: ReadonlyArray<Record<string, unknown>> | undefined): Map<string, FileMetrics> {
    const files = new Map<string, FileMetrics>();
    for (const row of Array.isArray(rows) ? rows : []) {
        const key = row && typeof row === 'object' ? String(row.filePath || row.relativePath || row.fileName || '') : '';
        if (key) {
            const entry = files.get(key) ?? { lines: 0, complexity: 0 };
            entry.lines += rowLines(row);
            entry.complexity += rowComplexity(row);
            files.set(key, entry);
        }
    }
    return files;
}

function rowLines(row: Record<string, unknown>): number {
    return num(row.totalLines) || num(row.lineCount) || num(row.codeLines);
}

/**
 * The backend's cyclomaticComplexityNumber is the file's MEAN per function,
 * so mean x functions approximates the file's total.
 */
function rowComplexity(row: Record<string, unknown>): number {
    const meanComplexity = num(row.cyclomaticComplexityNumber);
    return meanComplexity
        ? meanComplexity * Math.max(1, num(row.functionCount))
        : num(row.complexity) || num(row.maxComplexity);
}

function compare(frameIndex: number, commit: string, before: Map<string, FileMetrics>, after: Map<string, FileMetrics>): Transition {
    const added = [...after.keys()].filter((key) => !before.has(key)).sort(compareText);
    const removed = [...before.keys()].filter((key) => !after.has(key)).sort(compareText);
    const moved = pairMoves(added, removed, before, after);
    const movedFrom = new Set(moved.map((move) => move.from));
    const movedTo = new Map(moved.map((move) => [move.to, move.from]));

    const changes = new ChangeTally();
    for (const [file, next] of after) {
        // A moved file is compared with its old self, not counted as new.
        const origin = before.has(file) ? file : movedTo.get(file);
        changes.record(file, origin === undefined ? undefined : before.get(origin), next);
    }
    for (const file of removed) {
        if (!movedFrom.has(file)) {
            changes.record(file, before.get(file), undefined);
        }
    }

    return {
        frameIndex,
        commit,
        linesAdded: changes.linesAdded,
        linesRemoved: changes.linesRemoved,
        churn: changes.linesAdded + changes.linesRemoved,
        churnByFile: changes.churnByFile,
        complexityDelta: Math.round((sum(after) - sum(before)) * 10) / 10,
        complexityByFile: changes.complexityByFile,
        added: added.filter((file) => !movedTo.has(file)),
        removed: removed.filter((file) => !movedFrom.has(file)),
        moved,
        growth: changes.growth,
        filesBefore: before.size,
        filesAfter: after.size,
        after,
        before,
    };
}

/**
 * A removed file and an added one with the same name and about the same size
 * are one file that moved: a directory rename is not a mass delete plus a
 * burst of new files.
 */
function pairMoves(
    added: string[],
    removed: string[],
    before: Map<string, FileMetrics>,
    after: Map<string, FileMetrics>,
): Array<{ from: string; to: string }> {
    const removedByName = new Map<string, string[]>();
    for (const file of removed) {
        const name = baseName(file);
        removedByName.set(name, [...(removedByName.get(name) ?? []), file]);
    }
    const taken = new Set<string>();
    const moved: Array<{ from: string; to: string }> = [];
    for (const file of added) {
        const size = after.get(file)?.lines ?? 0;
        const match = (removedByName.get(baseName(file)) ?? []).find((candidate) => {
            const previous = before.get(candidate)?.lines ?? 0;
            return !taken.has(candidate) && Math.abs(previous - size) <= Math.max(5, 0.2 * Math.max(previous, size));
        });
        if (match) {
            taken.add(match);
            moved.push({ from: match, to: file });
        }
    }
    return moved;
}

const EMPTY_FILE: FileMetrics = Object.freeze({ lines: 0, complexity: 0 });

/** Per-file line and complexity deltas of one transition. */
class ChangeTally {
    linesAdded = 0;
    linesRemoved = 0;
    readonly churnByFile = new Map<string, number>();
    readonly complexityByFile = new Map<string, number>();
    readonly growth: Transition['growth'] = [];

    record(file: string, previous: FileMetrics | undefined, next: FileMetrics | undefined): void {
        const before = previous ?? EMPTY_FILE;
        const after = next ?? EMPTY_FILE;
        const delta = after.lines - before.lines;
        this.linesAdded += Math.max(0, delta);
        this.linesRemoved += Math.max(0, -delta);
        if (delta !== 0) { this.churnByFile.set(file, Math.abs(delta)); }
        const complexityDelta = after.complexity - before.complexity;
        if (complexityDelta !== 0) { this.complexityByFile.set(file, complexityDelta); }
        if (before.lines > 0 && delta > 0) {
            this.growth.push({ path: file, before: before.lines, after: after.lines });
        }
    }
}

function sum(files: Map<string, FileMetrics>): number {
    let total = 0;
    for (const entry of files.values()) { total += entry.complexity; }
    return total;
}

function topKeys(values: Map<string, number>): string[] {
    return [...values.entries()]
        .sort((a, b) => b[1] - a[1] || compareText(a[0], b[0]))
        .map(([key]) => key);
}

function num(value: unknown): number {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function positive(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

