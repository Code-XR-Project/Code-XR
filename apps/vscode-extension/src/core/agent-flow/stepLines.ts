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
function takeAway(path: string, target: string | undefined, lines: StepLines, known: KnownLines): boolean {
    const had = known.get(path);
    known.delete(path);
    if (had === undefined) {
        if (target !== undefined) { known.delete(target); }
        return false;
    }
    lines.byFile.set(path, (lines.byFile.get(path) ?? 0) - had);
    if (target === undefined) {
        lines.net -= had;
    } else {
        lines.byFile.set(target, (lines.byFile.get(target) ?? 0) + had);
        known.set(target, had);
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

/** Where each file a step takes away went. Several renamed in one command (`mv a b && mv c d`) go in the order they are named. */
function newPlaces({ createdPaths, deletedPaths }: MutableStep): Map<string, string> {
    const places = new Map(pairMoves(createdPaths, deletedPaths, (path) => path));
    if (createdPaths.length !== deletedPaths.length) { return places; }
    const taken = new Set(places.values());
    const free = createdPaths.filter((path) => !taken.has(path));
    deletedPaths.filter((path) => !places.has(path)).forEach((path, index) => places.set(path, free[index]));
    return places;
}

/** Per step seq, what it did to the lines; only the steps that say or show it. */
export function stepLineNets(steps: ReadonlyArray<MutableStep>): Map<number, StepLines> {
    const nets = new Map<number, StepLines>();
    const known: KnownLines = new Map();
    for (const step of steps) {
        const written = step.kind === 'write' && step.added !== undefined;
        const replaced = linesReplaced(step, written, known);
        const counted = countedLines(step, known);
        const lines = counted ?? { net: 0, byFile: new Map<string, number>() };
        if (replaced) { replaceLines(step.createdPaths[0], replaced, lines); }
        const target = newPlaces(step);
        const away = step.deletedPaths.map((path) => takeAway(path, target.get(path), lines, known));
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
