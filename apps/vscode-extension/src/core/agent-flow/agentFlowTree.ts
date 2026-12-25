/**
 * The files of the project while a session runs: each step's removals, moves,
 * copies and what Git brings back are done one after the other on the files
 * there are at that moment. That is what tells a folder from a name that is
 * nothing (`rm -rf src`, `rm -rf build`), and where `mv lib core` leaves each
 * file. Pure.
 */
import type { MutableStep } from './agentFlowSteps';
import type { TreeOp } from './shellFileEffects';

/** Files of removed, moved or copied folders that a step names, the largest first: enough to see it happen. */
const FOLDER_FILES_MAX = 300;

/** A path outside the project starts with this: what leaves it can come back. */
export const OUTSIDE = '\0';

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const inFolder = (path: string, folder: string): boolean => folder === '' ? !path.startsWith(OUTSIDE) : path.startsWith(`${folder}/`);
const unique = (paths: string[]): string[] => [...new Set(paths)];

function foldersOf(path: string): string[] {
    const folders: string[] = [];
    for (let end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1)) { folders.push(path.slice(0, end)); }
    return folders;
}

/** The files there are now, and how many each folder has. */
class StandingFiles {
    private readonly files = new Set<string>();
    private readonly folders = new Map<string, number>();
    private readonly made = new Set<string>();
    /** On Windows `SRC` is `src`: the first spelling wins. */
    private readonly spellings: Map<string, string> | null;

    constructor(paths: Iterable<string>, windows: boolean) {
        this.spellings = windows ? new Map() : null;
        for (const path of paths) { this.add(path); }
    }

    public has(path: string): boolean { return this.files.has(path); }
    public holdsFiles(folder: string): boolean { return folder === '' ? this.files.size > 0 : (this.folders.get(folder) ?? 0) > 0; }
    public isFolder(path: string): boolean { return path === '' || this.made.has(path) || this.holdsFiles(path); }
    /** A folder there was, and is not. */
    public isGoneFolder(path: string): boolean { return this.folders.has(path) && !this.isFolder(path); }
    public inside(folder: string): string[] { return this.holdsFiles(folder) ? [...this.files].filter((path) => inFolder(path, folder)) : []; }
    public spelled(path: string): string { return this.spellings?.get(path.toLowerCase()) ?? path; }

    public make(folder: string): void { this.made.add(folder); }
    public unmake(folder: string): void {
        for (const path of this.made) { if (path === folder || inFolder(path, folder)) { this.made.delete(path); } }
    }

    public add(path: string): void {
        if (this.files.has(path)) { return; }
        this.files.add(path);
        this.learn(path);
        for (const folder of foldersOf(path)) { this.folders.set(folder, (this.folders.get(folder) ?? 0) + 1); this.learn(folder); }
    }

    public delete(path: string): void {
        if (!this.files.delete(path)) { return; }
        for (const folder of foldersOf(path)) { this.folders.set(folder, (this.folders.get(folder) ?? 1) - 1); }
    }

    private learn(path: string): void {
        if (this.spellings && !this.spellings.has(path.toLowerCase())) { this.spellings.set(path.toLowerCase(), path); }
    }
}

/** What Git can bring back: the files it knows that the session removed. */
class GitFiles {
    /** The removed ones; true when Git was told, and only a commit still has them. */
    private readonly gone = new Map<string, boolean>();
    private readonly tracked = new Set<string>();
    private readonly fresh = new Set<string>();

    constructor(private readonly base: { has(path: string): boolean }) {}

    public removed(path: string): void {
        if ((this.base.has(path) || this.tracked.has(path)) && !this.gone.has(path)) { this.gone.set(path, false); }
        this.fresh.delete(path);
    }

    public stands(path: string): void {
        this.gone.delete(path);
        if (!this.base.has(path) && !this.tracked.has(path)) { this.fresh.add(path); }
    }

    public stage(place: string): void {
        const isIn = (path: string): boolean => path === place || inFolder(path, place);
        for (const path of this.gone.keys()) { if (isIn(path)) { this.gone.set(path, true); } }
        for (const path of this.fresh) { if (isIn(path)) { this.tracked.add(path); this.fresh.delete(path); } }
    }

    public broughtBack(place: string, fromCommit: boolean): string[] {
        return [...this.gone].filter(([path, told]) => (path === place || inFolder(path, place)) && (fromCommit || !told)).map(([path]) => path);
    }
}

/** One step, done on the standing files. */
class StepReplay {
    /** Whether each file the step changed was there before it. */
    private readonly before = new Map<string, boolean>();
    /** Where what was moved stood before the step, by where it is now. */
    private readonly origins = new Map<string, string>();
    /** Written, or put in place of another one. */
    private readonly touched = new Set<string>();
    private readonly arrived = new Set<string>();
    /** The step did what its command alone cannot say, so what the command said is replaced by what happened. */
    public known = false;

    constructor(private readonly files: StandingFiles, private readonly git: GitFiles) {}

    public run(raw: TreeOp): void {
        const path = this.files.spelled(raw.path);
        switch (raw.op) {
            case 'remove': this.remove(path, raw.sure); return;
            case 'move': case 'copy': this.transfer({ ...raw, path, to: this.files.spelled(raw.to) }); return;
            case 'folder': this.files.make(path); return;
            case 'stage': this.git.stage(path); return;
            case 'restore': this.restore(path, raw.fromCommit); return;
            default: this.touched.add(path); this.set(path, true);
        }
    }

    private set(path: string, stands: boolean): void {
        if (!this.before.has(path)) { this.before.set(path, this.files.has(path)); }
        if (stands) { this.files.add(path); this.git.stands(path); } else { this.files.delete(path); this.git.removed(path); }
    }

    /** A file nobody had named before was there if the step takes it away. */
    private isFile(path: string, sure: boolean): boolean {
        if (this.files.has(path)) { return true; }
        if (!sure || this.files.isFolder(path) || this.before.has(path)) { return false; }
        // It failed, or did nothing: what the command alone says of it is wrong.
        if (this.files.isGoneFolder(path)) { this.known = true; return false; }
        this.before.set(path, true);
        return true;
    }

    private remove(path: string, sure: boolean): void {
        const files = this.files.inside(path);
        if (files.length > 0 && path !== '') {
            this.known = true;
            files.forEach((file) => this.takeAway(file));
        } else if (this.isFile(path, sure)) {
            this.known ||= !sure;
            this.takeAway(path);
        }
        this.files.unmake(path);
    }

    private takeAway(path: string): void {
        this.origins.delete(path);
        this.set(path, false);
    }

    private transfer({ op, path, to, into, sure }: Extract<TreeOp, { op: 'move' | 'copy' }>): void {
        const files = this.files.inside(path);
        if (path === '' || files.length === 0 && !this.isFile(path, sure)) { return; }
        const target = this.targetOf(path, to, into, files.length > 0);
        // Only its letters' case changed: the building is the same.
        if (target === path) { this.known = true; this.touched.add(path); return; }
        if (target.startsWith(`${path}/`)) { this.known = true; return; }
        this.known ||= files.length > 0 || !sure || [path, to].some((one) => one.startsWith(OUTSIDE));
        (files.length > 0 ? files : [path]).forEach((file) => this.carry(file, target + file.slice(path.length), op === 'copy'));
        this.carryFolder(path, target, files.length > 0, op === 'copy');
    }

    /** `mv a.ts lib`, with no file of lib in sight, goes into it all the same; `mv Makefile GNUmakefile` is a new name. */
    private targetOf(path: string, to: string, into: boolean, isFolder: boolean): string {
        const reads = !isFolder && baseName(path).includes('.') && !baseName(to).includes('.');
        if (!into && !reads && !this.files.isFolder(to)) { return to; }
        return to === '' ? baseName(path) : `${to}/${baseName(path)}`;
    }

    private carryFolder(from: string, to: string, isFolder: boolean, copy: boolean): void {
        if (isFolder) { this.files.make(to); }
        if (!copy) { this.files.unmake(from); }
    }

    private carry(from: string, to: string, copy: boolean): void {
        const origin = this.origins.get(from) ?? (this.before.get(from) ?? this.files.has(from) ? from : undefined);
        if (!copy) { this.takeAway(from); }
        this.set(to, true);
        this.arrived.add(to);
        this.origins.delete(to);
        if (!copy && origin !== undefined) { this.origins.set(to, origin); }
    }

    private restore(place: string, fromCommit: boolean): void {
        for (const path of this.git.broughtBack(place, fromCommit)) { this.known = true; this.origins.delete(path); this.set(path, true); }
    }

    private changed(was: boolean, stands: boolean): string[] {
        return [...this.before].filter(([path, before]) => before === was && this.files.has(path) === stands && !path.startsWith(OUTSIDE)).map(([path]) => path);
    }

    public moves(): Array<[string, string]> {
        return [...this.origins].filter(([to, from]) => this.files.has(to) && !this.files.has(from) && this.before.get(from) === true)
            .filter((pair) => !pair.some((path) => path.startsWith(OUTSIDE))).map(([to, from]) => [from, to]);
    }

    /** What happened to the files, put in the step. */
    public settle(step: MutableStep, linesOf: (path: string) => number): void {
        const deleted = this.leaveTheSmallest(this.changed(true, false), linesOf);
        const replaced = [...this.arrived].filter((path) => this.before.get(path) === true && this.files.has(path) && !path.startsWith(OUTSIDE));
        const created = [...this.changed(false, true), ...replaced].slice(0, Math.max(FOLDER_FILES_MAX, deleted.length));
        const written = [...this.touched].filter((path) => this.files.has(path) && !path.startsWith(OUTSIDE));
        const paths = unique([...written, ...deleted, ...created]);
        if (paths.length === 0 && step.kind !== 'write') { return; }
        step.kind = paths.length > 0 ? 'write' : 'execute';
        step.createdPaths = created;
        step.deletedPaths = deleted;
        step.paths = paths;
    }

    /** Of a very large folder only the largest files come down: the others stay where they were. */
    private leaveTheSmallest(deleted: string[], linesOf: (path: string) => number): string[] {
        if (deleted.length <= FOLDER_FILES_MAX) { return deleted; }
        const sorted = deleted.sort((a, b) => linesOf(b) - linesOf(a));
        const left = new Set(sorted.slice(FOLDER_FILES_MAX));
        for (const [to, from] of [...this.origins]) { if (left.has(from)) { this.origins.delete(to); this.files.delete(to); } }
        for (const path of left) { this.files.add(path); }
        return sorted.slice(0, FOLDER_FILES_MAX);
    }
}

/** What a step without a shell command says it did (a patch, a tool that deletes). */
function opsSaid(step: MutableStep): TreeOp[] {
    return [
        ...step.deletedPaths.map((path): TreeOp => ({ op: 'remove', path, sure: true })),
        ...step.createdPaths.map((path): TreeOp => ({ op: 'create', path })),
    ];
}

const changesTree = (step: MutableStep): boolean => !step.noEffect && (step.tree !== null || step.deletedPaths.length > 0);

/** What the step wrote stands after it, and what it deleted does not. */
function leaveStanding(step: MutableStep, files: StandingFiles, git: GitFiles): void {
    const deleted = new Set(step.deletedPaths);
    const written = step.kind === 'write' ? step.paths : [];
    for (const path of [...step.createdPaths, ...written].filter((one) => !deleted.has(one))) { files.add(path); git.stands(path); }
    for (const path of step.deletedPaths) { files.delete(path); git.removed(path); }
}

/** Goes through the session on the files of the analysis, and puts in each step the files it really changed. */
export function replayTree(steps: readonly MutableStep[], base: ReadonlyMap<string, { loc: number }>, windows: boolean): void {
    if (!steps.some(changesTree)) { return; }
    const files = new StandingFiles(base.keys(), windows);
    const git = new GitFiles(base);
    for (const step of steps) {
        if (step.noEffect) { continue; }
        if (changesTree(step)) {
            const replay = new StepReplay(files, git);
            for (const op of step.tree ?? opsSaid(step)) { replay.run(op); }
            if (replay.known) { replay.settle(step, (path) => base.get(path)?.loc ?? 0); }
            step.movedPaths.push(...replay.moves());
        }
        leaveStanding(step, files, git);
    }
}
