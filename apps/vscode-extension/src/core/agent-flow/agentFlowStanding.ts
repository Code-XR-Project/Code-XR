/**
 * What the steps say of files, against the ones that were there: a shell line
 * alone cannot tell whether the file it wrote was new. Pure.
 */
import type { MutableStep } from './agentFlowSteps';
import { scratchNames } from './shellCommandClassifier';

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * `cat > t.mjs ...; node t.mjs; rm t.mjs`: a file nobody saw before the line,
 * nor after it, is no file of the city. The step is then what else it did.
 */
function dropScratch(step: MutableStep, seen: ReadonlySet<string>): void {
    if (!step.command || step.deletedPaths.every((path) => seen.has(path))) { return; }
    const scratch = scratchNames(step.command);
    const dropped = new Set(step.deletedPaths.filter((path) => !seen.has(path) && scratch.has(baseName(path))));
    step.paths = step.paths.filter((path) => !dropped.has(path));
    step.deletedPaths = step.deletedPaths.filter((path) => !dropped.has(path));
    if (step.kind === 'write' && step.paths.length === 0) { step.kind = 'execute'; }
}

/** The files a step says it made although the analysis had measured them before (`grep -v x a.ts > t.ts && mv t.ts a.ts`). */
function replacedBy(step: MutableStep, measured: ReadonlySet<string>, measuredAt: number): string[] {
    const replaced = step.at > measuredAt ? step.createdPaths.filter((path) => measured.has(path)) : [];
    // With a file taken away, the step is still the move it says.
    if (step.deletedPaths.length === 0) { step.createdPaths = step.createdPaths.filter((path) => !replaced.includes(path)); }
    return replaced;
}

/**
 * Settles each step against the files the analysis had measured by then
 * (`measuredAt`) and those the steps before it named. Returns the files that
 * stood before the session although a step says that it made them.
 */
export function settleStanding(steps: MutableStep[], base: Iterable<string>, measuredAt = Infinity): Set<string> {
    const seen = new Set(base);
    /** The measured ones that no step had made: those were there before the session. */
    const measured = new Set(seen);
    const stood = new Set<string>();
    for (const step of steps) {
        if (step.noEffect) { continue; }
        dropScratch(step, seen);
        if (step.deletedPaths.length > 0 && step.kind !== 'write') {
            step.kind = 'write';
            step.paths = [...new Set([...step.paths, ...step.deletedPaths])];
        }
        for (const path of replacedBy(step, measured, measuredAt)) { stood.add(path); }
        for (const path of step.paths) { seen.add(path); }
        for (const path of step.createdPaths) { measured.delete(path); }
        for (const path of step.deletedPaths) { seen.delete(path); measured.delete(path); }
    }
    return stood;
}
