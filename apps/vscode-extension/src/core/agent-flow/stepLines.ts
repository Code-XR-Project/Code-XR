/**
 * What each step did to the number of lines, from the diff counts the agent
 * gave: the estimate used where Code-XR measured nothing. A file the session
 * created takes its lines with it when it is removed, so a temporary file
 * adds nothing. Pure.
 */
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

/** Per step seq, what it did to the lines; only the steps that say or show it. */
export function stepLineNets(steps: ReadonlyArray<MutableStep>): Map<number, StepLines> {
    const nets = new Map<number, StepLines>();
    const known: KnownLines = new Map();
    for (const step of steps) {
        for (const path of step.createdPaths) { known.set(path, 0); }
        const counted = countedLines(step, known);
        const lines = counted ?? { net: 0, byFile: new Map<string, number>() };
        const moved = step.deletedPaths.length === step.createdPaths.length;
        const away = step.deletedPaths.map((path, i) => takeAway(path, moved ? step.createdPaths[i] : undefined, lines, known));
        if (counted || away.includes(true)) { nets.set(step.seq, lines); }
    }
    return nets;
}
