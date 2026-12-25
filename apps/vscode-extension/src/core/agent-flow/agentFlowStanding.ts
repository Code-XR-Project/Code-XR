/**
 * What the steps say of files, against the ones that were there: a shell line
 * alone cannot tell whether the file it wrote was new. Pure.
 */
import type { MutableStep } from './agentFlowSteps';
import { scratchNames } from './shellCommandClassifier';

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** `cat > t.mjs ...; node t.mjs; rm t.mjs`: a file nobody saw before the line, nor after it, is no file of the city. */
function dropScratch(step: MutableStep, seen: ReadonlySet<string>): void {
    if (!step.command || step.deletedPaths.every((path) => seen.has(path))) { return; }
    const scratch = scratchNames(step.command);
    const kept = (path: string): boolean => seen.has(path) || !step.deletedPaths.includes(path) || !scratch.has(baseName(path));
    // Both lists follow the first answer: `kept` reads the list it changes.
    const [paths, deletedPaths] = [step.paths.filter(kept), step.deletedPaths.filter(kept)];
    step.paths = paths;
    step.deletedPaths = deletedPaths;
}

/**
 * Settles each step against the files the analysis had measured by then
 * (`measuredAt`) and those the steps before it named. Returns the files that
 * stood before the session although a step says that it made them
 * (`grep -v x a.ts > t.ts && mv t.ts a.ts`).
 */
export function settleStanding(steps: MutableStep[], base: Iterable<string>, measuredAt: number | undefined): Set<string> {
    const seen = new Set(base);
    const measured = new Set(measuredAt === undefined ? [] : seen);
    const stood = new Set<string>();
    for (const step of steps) {
        if (step.noEffect) { continue; }
        dropScratch(step, seen);
        if (measuredAt !== undefined && step.at > measuredAt) {
            const replaced = step.createdPaths.filter((path) => measured.has(path));
            replaced.forEach((path) => stood.add(path));
            // With a file taken away, the step is still the move it says.
            if (step.deletedPaths.length === 0) { step.createdPaths = step.createdPaths.filter((path) => !measured.has(path)); }
        }
        step.paths.forEach((path) => seen.add(path));
        for (const path of step.deletedPaths) { seen.delete(path); measured.delete(path); }
    }
    return stood;
}
