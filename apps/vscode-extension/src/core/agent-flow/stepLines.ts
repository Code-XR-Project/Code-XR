/**
 * What each step did to the number of lines, from the diff counts the agent
 * gave: the estimate used where Code-XR measured nothing. A file the session
 * created takes its lines with it when it is removed, so a temporary file
 * adds nothing. Pure.
 */
import { pairMoves } from './agentFlowLifecycle';
import type { MutableStep } from './agentFlowSteps';

export interface StepLines {
    /** Lines the step added minus those it removed. */
    net: number;
    /** The same per file, for the files whose share is known. */
    byFile: Map<string, number>;
    /** The part no single file can be given (a patch over several files). */
    shared?: number;
}

/** The lines of each file the session created, while every write to it is known. */
type KnownLines = Map<string, number>;

/** What Code-XR measured before the session, and when. */
export interface MeasuredBefore {
    baseByPath: ReadonlyMap<string, { loc: number }>;
    baseMeasuredAt: number;
}

/** The lines of the files that were there before, while the session's changes to them are known: a move takes them along. */
class LinesBefore {
    private readonly lines: Map<string, number>;
    /** Where a move left them: whoever measures the project knows only where they were. */
    private readonly arrived = new Set<string>();

    constructor(private readonly measured: MeasuredBefore) {
        this.lines = new Map([...measured.baseByPath].map(([path, { loc }]) => [path, loc]));
    }

    public count(step: MutableStep, counted: StepLines | null): void {
        if (step.at <= this.measured.baseMeasuredAt) { return; }
        if (!counted) { this.bringBack(step); return; }
        for (const path of counted.shared === undefined ? [] : step.paths) { this.lines.delete(path); }
        for (const [path, net] of counted.byFile) {
            const had = this.lines.get(path);
            if (had !== undefined) { this.lines.set(path, had + net); }
        }
    }

    /** A file that Git restored has the lines it had. */
    private bringBack(step: MutableStep): void {
        for (const path of step.createdPaths) {
            const loc = this.measured.baseByPath.get(path)?.loc;
            if (loc !== undefined && !this.lines.has(path)) { this.lines.set(path, loc); }
        }
    }

    /** `path` went away in the step: the lines it takes from there, when they have to be counted. */
    public takeAway(step: MutableStep, path: string, target: string | undefined): number | undefined {
        const had = step.at > this.measured.baseMeasuredAt ? this.lines.get(path) : undefined;
        this.lines.delete(path);
        const moved = this.arrived.delete(path);
        if (had === undefined || target === undefined) { return moved ? had : undefined; }
        this.lines.set(target, had);
        this.arrived.add(target);
        return had;
    }
}

/** The step's own counts: they belong to its file when it names one. */
function countedLines(step: MutableStep, known: KnownLines): StepLines | null {
    if (step.kind !== 'write' || (step.added === undefined && step.removed === undefined)) { return null; }
    const net = (step.added ?? 0) - (step.removed ?? 0);
    const named = [...new Set([...step.paths, ...step.createdPaths, ...step.deletedPaths])];
    if (named.length !== 1) {
        for (const path of named) { known.delete(path); }
        return { net, byFile: new Map(), shared: net };
    }
    const [path] = named;
    const before = known.get(path);
    if (before !== undefined) { known.set(path, before + net); }
    return { net, byFile: new Map([[path, net]]) };
}

/** `path` went away in the step: to `target` when it was moved. */
function takeAway(path: string, target: string | undefined, lines: StepLines, known: KnownLines, before: number | undefined): boolean {
    const own = known.get(path);
    const had = own ?? before;
    known.delete(path);
    if (target !== undefined) { known.delete(target); }
    if (had === undefined) { return false; }
    lines.byFile.set(path, (lines.byFile.get(path) ?? 0) - had);
    if (target === undefined) {
        lines.net -= had;
    } else {
        lines.byFile.set(target, (lines.byFile.get(target) ?? 0) + had);
        if (own !== undefined) { known.set(target, own); }
    }
    return true;
}

/** `path` was created again over `had` lines of its own. */
function replaceLines(path: string, had: number, lines: StepLines): void {
    lines.net -= had;
    lines.byFile.set(path, (lines.byFile.get(path) ?? 0) - had);
}

/** The lines a step that writes a whole file finds in it already (0 for a new one): they are not there any more. */
function linesReplaced(step: MutableStep, written: boolean, known: KnownLines): number {
    const had = written && step.createdPaths.length === 1 ? known.get(step.createdPaths[0]) ?? 0 : 0;
    for (const path of step.createdPaths) { if (written || !known.has(path)) { known.set(path, 0); } }
    return had;
}

/** Where each file a step takes away went. */
function newPlaces({ createdPaths, deletedPaths, movedPaths }: MutableStep): Map<string, string> {
    return new Map(pairMoves(createdPaths, deletedPaths, (path) => path, movedPaths));
}

/** Per step seq, what it did to the lines; only the steps that say or show it. */
export function stepLineNets(steps: ReadonlyArray<MutableStep>, measured: MeasuredBefore): Map<number, StepLines> {
    const nets = new Map<number, StepLines>();
    const known: KnownLines = new Map();
    const before = new LinesBefore(measured);
    for (const step of steps) {
        const written = step.kind === 'write' && step.added !== undefined;
        const replaced = linesReplaced(step, written, known);
        const counted = countedLines(step, known);
        const lines = counted ?? { net: 0, byFile: new Map<string, number>() };
        if (replaced) { replaceLines(step.createdPaths[0], replaced, lines); }
        before.count(step, counted);
        const target = newPlaces(step);
        const away = step.deletedPaths.map((path) => takeAway(path, target.get(path), lines, known, before.takeAway(step, path, target.get(path))));
        if (counted || away.includes(true)) { nets.set(step.seq, lines); }
    }
    return nets;
}

/** Edits longer than this are counted by which lines appear on each side, not in what order. */
const MAX_EDIT_LENGTH = 2000;

function linesOf(text: string): string[] {
    return text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/);
}

/** `a` and `b` without the lines they start and end with alike. */
function differingMiddle(a: string[], b: string[]): [string[], string[]] {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) { start += 1; }
    let end = 0;
    while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) { end += 1; }
    return [a.slice(start, a.length - end), b.slice(start, b.length - end)];
}

/** From line `x` of `a` on diagonal `k`, the first line that is not alike in `b`. */
function pastAlike(a: string[], b: string[], x: number, k: number): number {
    let at = x;
    while (at < a.length && at - k < b.length && a[at] === b[at - k]) { at += 1; }
    return at;
}

/** The fewest lines to remove and add that turn `a` into `b`; null when they are more than the limit. */
function editLength(a: string[], b: string[]): number | null {
    const limit = Math.min(a.length + b.length, MAX_EDIT_LENGTH);
    // Per diagonal (x - y), how far along `a` the best edit so far gets.
    const reach = new Int32Array(2 * limit + 3);
    for (let edits = 0; edits <= limit; edits += 1) {
        for (let k = -edits; k <= edits; k += 2) {
            const at = limit + 1 + k;
            // One line added to the edit of the diagonal above, or one removed from the one below.
            const added = k === -edits || (k !== edits && reach[at - 1] < reach[at + 1]);
            const x = pastAlike(a, b, added ? reach[at + 1] : reach[at - 1] + 1, k);
            reach[at] = x;
            if (x >= a.length && x - k >= b.length) { return edits; }
        }
    }
    return null;
}

/** Lines of `b` that `a` has no copy of. */
function linesOnlyIn(b: string[], a: string[]): number {
    const left = new Map<string, number>();
    for (const line of a) { left.set(line, (left.get(line) ?? 0) + 1); }
    let count = 0;
    for (const line of b) {
        const copies = left.get(line) ?? 0;
        if (copies > 0) { left.set(line, copies - 1); } else { count += 1; }
    }
    return count;
}

/**
 * How many lines an edit adds and removes, from the text before and after it.
 * Only the counts, so a change of a few lines in a file of thousands costs
 * little (Myers' greedy diff: the shortest edit, not where it is).
 */
export function changedLineCounts(before: string, after: string): { added: number; removed: number } {
    const [a, b] = differingMiddle(linesOf(before), linesOf(after));
    const edits = editLength(a, b);
    if (edits === null) { return { added: linesOnlyIn(b, a), removed: linesOnlyIn(a, b) }; }
    return { added: (edits + b.length - a.length) / 2, removed: (edits + a.length - b.length) / 2 };
}
