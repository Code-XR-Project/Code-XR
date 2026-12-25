/**
 * Which files exist at every point of an agent session: the lifecycle the
 * timeline replays. Every action that adds, removes or moves a file reaches
 * the steps as `createdPaths` / `deletedPaths` (Write, apply_patch, ACP
 * diffs and deletes, and the shell commands shellCommandClassifier reads),
 * and this module turns them into per-step indexes, a per-file "existed
 * before the session" flag and the moves (a delete and a create of the same
 * name in one step). A new kind of action only has to fill those two lists.
 * Pure: no fs.
 */

/** A step as the lifecycle needs it. */
export interface LifecycleStepInput {
    seq: number;
    /** The files it touched. One that it only names (a failed read, a permission wait) says nothing about it being there. */
    files: number[];
    createdPaths: string[];
    deletedPaths: string[];
}

export interface StepLifecycle {
    created: number[];
    deleted: number[];
    /** [from, to] file indexes moved by the step. */
    moves: Array<[number, number]>;
}

export interface LifecycleResult {
    /** Per step seq, the files it created, deleted and moved (only steps that change any). */
    steps: Map<number, StepLifecycle>;
    /** Per file index: it existed before the session's first step. */
    existed: boolean[];
}

function indexesOf(paths: ReadonlyArray<string>, indexByPath: ReadonlyMap<string, number>): number[] {
    const out: number[] = [];
    for (const path of paths) {
        const index = indexByPath.get(path);
        if (index !== undefined && !out.includes(index)) { out.push(index); }
    }
    return out;
}

function baseName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
}

/** A step that deletes `a/x.ts` and creates `b/x.ts` (or deletes one file and creates one) moved it. */
export function pairMoves<T>(created: readonly T[], deleted: readonly T[], pathOf: (file: T) => string): Array<[T, T]> {
    if (created.length === 1 && deleted.length === 1) { return [[deleted[0], created[0]]]; }
    const moves: Array<[T, T]> = [];
    for (const from of deleted) {
        const to = created.find((index) => baseName(pathOf(index)) === baseName(pathOf(from)) && !moves.some((move) => move[1] === index));
        if (to !== undefined) { moves.push([from, to]); }
    }
    return moves;
}

export function buildLifecycle(
    steps: ReadonlyArray<LifecycleStepInput>,
    fileCount: number,
    indexByPath: ReadonlyMap<string, number>,
): LifecycleResult {
    const pathByIndex = new Map<number, string>();
    for (const [path, index] of indexByPath) { pathByIndex.set(index, path); }
    const result: LifecycleResult = { steps: new Map(), existed: new Array<boolean>(fileCount).fill(true) };
    // A file's first event decides: created before anything else touched it -> it did not exist yet.
    const decided = new Set<number>();
    for (const step of [...steps].sort((a, b) => a.seq - b.seq)) {
        const created = indexesOf(step.createdPaths, indexByPath);
        const deleted = indexesOf(step.deletedPaths, indexByPath).filter((index) => !created.includes(index));
        for (const index of created) {
            if (!decided.has(index)) { result.existed[index] = false; }
        }
        for (const index of [...created, ...deleted, ...step.files]) { decided.add(index); }
        if (created.length + deleted.length === 0) { continue; }
        result.steps.set(step.seq, { created, deleted, moves: pairMoves(created, deleted, (index) => pathByIndex.get(index) ?? '') });
    }
    return result;
}
