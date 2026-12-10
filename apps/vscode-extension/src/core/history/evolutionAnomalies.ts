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

export function detectEvolutionAnomalies(
    frames: ReadonlyArray<EvolutionAnomalyFrameInput>,
    options: EvolutionAnomalyOptions = {},
): EvolutionAnomaly[] {
    const threshold = positive(options.threshold, EVOLUTION_ANOMALY_DEFAULTS.threshold);
    const minTransitions = Math.max(2, Math.floor(positive(options.minTransitions, EVOLUTION_ANOMALY_DEFAULTS.minTransitions)));
    const maxAnomalies = Math.max(1, Math.floor(positive(options.maxAnomalies, EVOLUTION_ANOMALY_DEFAULTS.maxAnomalies)));
    const maxFiles = Math.max(1, Math.floor(positive(options.maxFiles, EVOLUTION_ANOMALY_DEFAULTS.maxFiles)));
    if (!Array.isArray(frames) || frames.length - 1 < minTransitions) {
        return [];
    }

    const snapshots = frames.map((frame) => snapshotOf(frame?.rows));
    const transitions: Transition[] = [];
    for (let index = 1; index < snapshots.length; index += 1) {
        transitions.push(compare(index, String(frames[index]?.commit || ''), snapshots[index - 1], snapshots[index]));
    }

    const churn = robustScale(transitions.map((t) => t.churn));
    const complexity = robustScale(transitions.map((t) => t.complexityDelta));
    const addedCount = robustScale(transitions.map((t) => t.added.length));
    const removedCount = robustScale(transitions.map((t) => t.removed.length));
    const movedCount = robustScale(transitions.map((t) => t.moved.length));
    // The biggest single-file growth of each transition, so a file growing is
    // measured against how much the biggest file usually grows in one frame:
    // the same frame-level scale as the other signals, not the population of
    // every file edit (mostly tiny, which made any real growth look extreme).
    const largestGrowth = (t: Transition) => t.growth.reduce((most, g) => Math.max(most, g.after - g.before), 0);
    const growth = robustScale(transitions.map(largestGrowth));

    const found: EvolutionAnomaly[] = [];
    const push = (t: Transition, kind: EvolutionAnomalyKind, z: number, files: string[], explanation: string) => {
        const severity = Math.min(99, Math.round(z * 10) / 10);
        found.push({
            frameIndex: t.frameIndex,
            commit: t.commit,
            kind,
            severity,
            level: severity >= 8 ? 'extreme' : severity >= 5 ? 'strong' : 'notable',
            files: files.slice(0, maxFiles),
            explanation,
        });
    };

    for (const t of transitions) {
        const churnZ = passes(t.churn, churn, threshold, FLOORS.churnLines);
        if (churnZ !== null) {
            // Only the files that carry the burst, not every small edit that
            // happened to land in the same frame.
            const touched = topKeys(t.churnByFile, (value) => value)
                .filter((key) => (t.churnByFile.get(key) || 0) >= Math.max(FLOORS.churnLines / 5, t.churn * SHARE_OF_CHANGE));
            push(t, 'churn-burst', churnZ, touched,
                `+${formatInt(t.linesAdded)} / -${formatInt(t.linesRemoved)} LOC across ${plural(t.churnByFile.size, 'file')}${ratioText(t.churn, churn.typical, 'frame')}`);
        }

        const complexityZ = passes(t.complexityDelta, complexity, threshold, FLOORS.complexity);
        if (complexityZ !== null) {
            const risers = topKeys(t.complexityByFile, (value) => value)
                .filter((file) => (t.complexityByFile.get(file) || 0) >= Math.max(1, t.complexityDelta * SHARE_OF_CHANGE));
            push(t, 'complexity-spike', complexityZ, risers,
                `Complexity +${formatInt(t.complexityDelta)}, mostly in ${plural(risers.length, 'file')}`
                + (risers.length ? ` (top: ${baseName(risers[0])})` : '')
                + ratioText(t.complexityDelta, complexity.typical, 'rise'));
        }

        const growthZ = passes(largestGrowth(t), growth, threshold, FLOORS.growthLines);
        const grown = growthZ === null ? [] : t.growth
            .map((entry) => ({ ...entry, delta: entry.after - entry.before }))
            .filter((entry) => entry.delta >= Math.max(FLOORS.growthLines, growth.typical * MIN_RATIO)
                && entry.after >= entry.before * MIN_GROWTH_FACTOR)
            .sort((a, b) => b.delta - a.delta || compareText(a.path, b.path));
        if (growthZ !== null && grown.length) {
            const top = grown[0];
            push(t, 'file-growth', growthZ, grown.map((entry) => entry.path),
                `${baseName(top.path)} grew ${formatInt(top.before)} -> ${formatInt(top.after)} LOC (+${formatInt(top.delta)})`
                + (grown.length > 1 ? `, and ${plural(grown.length - 1, 'more file')}` : ''));
        }

        const addedZ = passes(t.added.length, addedCount, threshold, FLOORS.fileCount);
        if (addedZ !== null) {
            const added = [...t.added].sort((a, b) => (t.after.get(b)?.lines || 0) - (t.after.get(a)?.lines || 0) || compareText(a, b));
            push(t, 'file-count-jump', addedZ, added,
                `+${plural(t.added.length, 'new file')} (${formatInt(t.filesBefore)} -> ${formatInt(t.filesAfter)} in total)${ratioText(t.added.length, addedCount.typical, 'frame')}`);
        }

        const removedZ = passes(t.removed.length, removedCount, threshold, FLOORS.fileCount);
        if (removedZ !== null) {
            const removed = [...t.removed].sort((a, b) => (t.before.get(b)?.lines || 0) - (t.before.get(a)?.lines || 0) || compareText(a, b));
            const lines = removed.reduce((sum, file) => sum + (t.before.get(file)?.lines || 0), 0);
            push(t, 'mass-delete', removedZ, removed,
                `${plural(t.removed.length, 'file')} deleted (-${formatInt(lines)} LOC)`);
        }

        const movedZ = passes(t.moved.length, movedCount, threshold, FLOORS.fileCount);
        if (movedZ !== null) {
            const example = t.moved[0];
            push(t, 'mass-rename', movedZ, t.moved.map((move) => move.to),
                `${plural(t.moved.length, 'file')} moved or renamed (e.g. ${describeMove(example.from, example.to)})`);
        }
    }

    return found
        .sort((a, b) => b.severity - a.severity || a.frameIndex - b.frameIndex || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
        .slice(0, maxAnomalies)
        .sort((a, b) => a.frameIndex - b.frameIndex || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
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
        if (!row || typeof row !== 'object') {
            continue;
        }
        const key = String(row.filePath || row.relativePath || row.fileName || '');
        if (!key) {
            continue;
        }
        const lines = num(row.totalLines) || num(row.lineCount) || num(row.codeLines);
        // The backend's cyclomaticComplexityNumber is the file's MEAN per
        // function, so mean x functions approximates the file's total.
        const meanComplexity = num(row.cyclomaticComplexityNumber);
        const complexity = meanComplexity
            ? meanComplexity * Math.max(1, num(row.functionCount))
            : num(row.complexity) || num(row.maxComplexity);
        const entry = files.get(key) || { lines: 0, complexity: 0 };
        entry.lines += lines;
        entry.complexity += complexity;
        files.set(key, entry);
    }
    return files;
}

function compare(frameIndex: number, commit: string, before: Map<string, FileMetrics>, after: Map<string, FileMetrics>): Transition {
    const added: string[] = [];
    const removed: string[] = [];
    for (const key of after.keys()) {
        if (!before.has(key)) { added.push(key); }
    }
    for (const key of before.keys()) {
        if (!after.has(key)) { removed.push(key); }
    }
    added.sort(compareText);
    removed.sort(compareText);

    // A removed file and an added one with the same name and about the same
    // size are one file that moved: a directory rename is not a mass delete
    // plus a burst of new files.
    const moved: Array<{ from: string; to: string }> = [];
    const removedByName = new Map<string, string[]>();
    for (const file of removed) {
        const name = baseName(file);
        removedByName.set(name, [...(removedByName.get(name) || []), file]);
    }
    const movedFrom = new Set<string>();
    const movedTo = new Set<string>();
    for (const file of added) {
        const candidates = removedByName.get(baseName(file)) || [];
        const size = after.get(file)?.lines || 0;
        const match = candidates.find((candidate) => {
            if (movedFrom.has(candidate)) { return false; }
            const previous = before.get(candidate)?.lines || 0;
            return Math.abs(previous - size) <= Math.max(5, 0.2 * Math.max(previous, size));
        });
        if (match) {
            moved.push({ from: match, to: file });
            movedFrom.add(match);
            movedTo.add(file);
        }
    }

    const churnByFile = new Map<string, number>();
    const complexityByFile = new Map<string, number>();
    const growth: Transition['growth'] = [];
    let linesAdded = 0;
    let linesRemoved = 0;
    const record = (file: string, previous: FileMetrics | undefined, next: FileMetrics | undefined) => {
        const delta = (next?.lines || 0) - (previous?.lines || 0);
        if (delta > 0) { linesAdded += delta; }
        if (delta < 0) { linesRemoved -= delta; }
        if (delta !== 0) { churnByFile.set(file, Math.abs(delta)); }
        const complexityDelta = (next?.complexity || 0) - (previous?.complexity || 0);
        if (complexityDelta !== 0) { complexityByFile.set(file, complexityDelta); }
        if (previous && next && previous.lines > 0 && next.lines > previous.lines) {
            growth.push({ path: file, before: previous.lines, after: next.lines });
        }
    };
    for (const [file, next] of after) {
        if (before.has(file)) {
            record(file, before.get(file), next);
        } else if (movedTo.has(file)) {
            const origin = moved.find((move) => move.to === file)?.from as string;
            record(file, before.get(origin), next);
        } else {
            record(file, undefined, next);
        }
    }
    for (const file of removed) {
        if (!movedFrom.has(file)) {
            record(file, before.get(file), undefined);
        }
    }

    const complexityDelta = sum(after) - sum(before);
    return {
        frameIndex,
        commit,
        linesAdded,
        linesRemoved,
        churn: linesAdded + linesRemoved,
        churnByFile,
        complexityDelta: Math.round(complexityDelta * 10) / 10,
        complexityByFile,
        added: added.filter((file) => !movedTo.has(file)),
        removed: removed.filter((file) => !movedFrom.has(file)),
        moved,
        growth,
        filesBefore: before.size,
        filesAfter: after.size,
        after,
        before,
    };
}

function sum(files: Map<string, FileMetrics>): number {
    let total = 0;
    for (const entry of files.values()) { total += entry.complexity; }
    return total;
}

function topKeys(values: Map<string, number>, weight: (value: number) => number): string[] {
    return [...values.entries()]
        .sort((a, b) => weight(b[1]) - weight(a[1]) || compareText(a[0], b[0]))
        .map(([key]) => key);
}

function ratioText(value: number, typical: number, noun: string): string {
    if (!(typical > 0)) { return ''; }
    const ratio = value / typical;
    return ratio >= 1.5 ? `, ${ratio.toFixed(1)}x the usual ${noun}` : '';
}

function num(value: unknown): number {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function positive(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** 1240 -> "1,240", independent of the host's locale. */
export function formatInt(value: number): string {
    const rounded = Math.round(Math.abs(value));
    const digits = String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return value < 0 && rounded ? `-${digits}` : digits;
}

function plural(count: number, noun: string): string {
    return `${formatInt(count)} ${noun}${count === 1 ? '' : 's'}`;
}

function baseName(file: string): string {
    const parts = String(file).split('/');
    return parts[parts.length - 1] || file;
}

/**
 * "code_analysis/commands/.../a.ts -> features/commands/.../a.ts": up to two
 * folders where the paths differ, then the file name (the shared folders in
 * between collapse to "...").
 */
function describeMove(from: string, to: string): string {
    const a = String(from).split('/').filter(Boolean);
    const b = String(to).split('/').filter(Boolean);
    let shared = 1;
    while (shared < a.length && shared < b.length && a[a.length - 1 - shared] === b[b.length - 1 - shared]) {
        shared += 1;
    }
    const side = (parts: string[]) => {
        const differing = parts.slice(0, parts.length - shared).slice(-2);
        return differing.concat(shared > 1 ? ['...'] : [], parts.slice(-1)).join('/');
    };
    return `${side(a)} -> ${side(b)}`;
}

function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
