import { SerialQueue } from '../common/serialTasks';
import { foldersOf, mergeFileMetrics, parseFunctionMetrics, type FileFunctionMetrics, type FunctionMetricsSnapshot } from './functionMetrics';

/**
 * Runs the backend's `functions` mode: over a folder (`directory`, recursive)
 * or one file (`file`, its path reported relative to `root`). Each host
 * supplies its own: the extension goes through ExecutePython, the IDE through
 * its Python environment service, which can also cancel a run.
 */
export type FunctionMetricsRunner = (target: string, kind: 'directory' | 'file', root: string, signal?: AbortSignal) => Promise<unknown>;

export interface FunctionMetricsTrackerHooks {
    /** The metrics changed; null when they were dropped. */
    onChange(snapshot: FunctionMetricsSnapshot | null): void;
    /**
     * The files behind paths that changed on disk, at most a few more than
     * `limit`, and the paths that are gone (core/analysis/watchers/changedSources).
     */
    readChanges?(root: string, paths: readonly string[], limit: number): Promise<{
        readonly files: readonly { readonly relativePath: string; readonly absolutePath: string }[];
        readonly gone: readonly string[];
    }>;
    onLog?(level: 'info' | 'warn', message: string): void;
}

/** A burst of saves costs one run per file. */
const SAVE_DEBOUNCE_MS = 400;

/** Past this, one run over the folder costs less than a run per file: a branch switch, a formatter over the project. */
const MAX_SINGLE_FILES = 20;

/**
 * The per-function metrics of one folder (#173, #178), for one window of the
 * IDE or one VS Code window. Each analysis of a folder measures every
 * function under it; each save, or change on disk, of a file re-measures
 * that file alone. The checks and lenses are computed from the snapshot by
 * each host, so changing a limit needs no new run.
 */
export class FunctionMetricsTracker {
    private readonly runner: FunctionMetricsRunner;
    private readonly hooks: FunctionMetricsTrackerHooks;
    private root: string | null = null;
    private files: FileFunctionMetrics[] = [];
    private run: AbortController | null = null;
    /** Many files changed while the folder was measured: once more when it ends. */
    private again = false;
    /** The files changed since the last measure, by relative path. */
    private readonly changed = new Map<string, string>();
    /** The paths another program added, changed or took away since then. */
    private readonly changedOnDisk = new Set<string>();
    private changedTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly remeasures = new SerialQueue();
    /** Bumped whenever the folder changes, so a late answer for the old one is dropped. */
    private generation = 0;
    /** Order in which the runs started: a run that started earlier never replaces the answer of a later one. */
    private clock = 0;
    private folderStamp = 0;
    /** Files measured on their own since the last folder run, with their answer. */
    private readonly measured = new Map<string, { stamp: number; files: FileFunctionMetrics[] }>();
    /** Files and folders found gone while something was measured, and when: a run that started before may have read them. */
    private readonly gone = new Map<string, number>();
    private measuringFiles = 0;

    constructor(runner: FunctionMetricsRunner, hooks: FunctionMetricsTrackerHooks) {
        this.runner = runner;
        this.hooks = hooks;
    }

    get snapshot(): FunctionMetricsSnapshot | null {
        return this.root === null ? null : { root: this.root, files: this.files };
    }

    /** Whether a run over the whole folder is going on. */
    get measuringFolder(): boolean {
        return this.run !== null;
    }

    /** An analysis of `root` ran: measure every function under it. */
    analyse(root: string): void {
        if (this.root !== root) {
            this.reset();
            this.root = root;
        }
        this.run?.abort();
        const run = new AbortController();
        this.run = run;
        this.again = false;
        const generation = this.generation;
        const stamp = ++this.clock;
        const started = Date.now();
        this.runner(root, 'directory', root, run.signal).then((payload) => {
            if (run.signal.aborted || generation !== this.generation) {
                return;
            }
            this.run = null;
            this.files = parseFunctionMetrics(payload).filter((file) => file.functions.length > 0 && !this.wentAfter(file.path, stamp));
            this.folderStamp = stamp;
            this.keepLaterFiles(stamp);
            const functions = this.files.reduce((sum, file) => sum + file.functions.length, 0);
            this.hooks.onLog?.('info', `Function metrics: ${functions} functions in ${this.files.length} files of ${root} (${Date.now() - started} ms).`);
            this.hooks.onChange(this.snapshot);
            this.analyseAgain(root);
        }, (error: unknown) => {
            if (!run.signal.aborted && generation === this.generation) {
                this.run = null;
                this.hooks.onLog?.('warn', `Could not measure the functions of ${root}: ${error instanceof Error ? error.message : String(error)}`);
                this.analyseAgain(root);
            }
        });
    }

    private analyseAgain(root: string): void {
        if (this.again) {
            this.analyse(root);
        }
    }

    /** Whether the metrics include this file of `root` (a change on disk then re-measures it). */
    knows(root: string, relativePath: string): boolean {
        return this.root === root && this.files.some((file) => file.path === relativePath);
    }

    /** A file of `root` was saved or changed: re-measure it, once the metrics describe that folder. */
    fileChanged(root: string, relativePath: string, absolutePath: string): void {
        if (this.root !== root) {
            return;
        }
        this.changed.set(relativePath, absolutePath);
        this.measureSoon(root);
    }

    /**
     * Another program did something to a path of `root`: a file is measured if
     * a full analysis would read it, also a new one; of a new folder, its
     * files; and what is gone loses its metrics.
     */
    pathChanged(root: string, relativePath: string): void {
        if (this.root === root) {
            this.changedOnDisk.add(relativePath);
            this.measureSoon(root);
        }
    }

    private measureSoon(root: string): void {
        clearTimeout(this.changedTimer);
        this.changedTimer = setTimeout(() => void this.measureChanged(root), SAVE_DEBOUNCE_MS);
    }

    /** Puts the changes on disk among the changed files; false when the folder went meanwhile. */
    private async readChangesOnDisk(root: string): Promise<boolean> {
        const generation = this.generation;
        const stamp = ++this.clock;
        const paths = [...this.changedOnDisk];
        this.changedOnDisk.clear();
        const nothing = { files: [], gone: [] };
        const { files, gone } = await this.hooks.readChanges?.(root, paths, MAX_SINGLE_FILES).catch((error: unknown) => {
            // The folder went away while it was read: the files that were saved are measured all the same.
            this.hooks.onLog?.('warn', `Could not read what changed in ${root}: ${error instanceof Error ? error.message : String(error)}`);
            return nothing;
        }) ?? nothing;
        if (generation !== this.generation) {
            return false;
        }
        files.forEach((file) => this.changed.set(file.relativePath, file.absolutePath));
        if (this.run || this.measuringFiles > 0) {
            gone.forEach((name) => this.gone.set(name, stamp));
        }
        const measured = new Set(this.files.map((file) => file.path));
        const lost = gone.filter((name) => measured.has(name));
        if (lost.length > 0) {
            void this.remeasure(root, lost.map((name) => ({ relativePath: name, absolutePath: name, deleted: true })));
        }
        const folders = foldersOf(gone.length > 0 ? this.files : []);
        if (gone.some((name) => folders.has(name))) {
            // A folder that is not there now may be in one that nobody watches.
            this.analyseWhenFree(root);
        }
        return true;
    }

    /** Whether this file, or a folder over it, was found gone after a run that started then. */
    private wentAfter(path: string, stamp: number): boolean {
        for (let end = path.length; this.gone.size > 0 && end > 0; end = path.lastIndexOf('/', end - 1)) {
            if ((this.gone.get(path.slice(0, end)) ?? 0) > stamp) {
                return true;
            }
        }
        return false;
    }

    /** One run over the folder at a time: the extension cannot stop one that has started. */
    private analyseWhenFree(root: string): void {
        if (this.run) {
            this.again = true;
        } else {
            this.analyse(root);
        }
    }

    private async measureChanged(root: string): Promise<void> {
        if (this.changedOnDisk.size > 0 && !await this.readChangesOnDisk(root)) {
            return;
        }
        const files = [...this.changed].map(([relativePath, absolutePath]) => ({ relativePath, absolutePath }));
        this.changed.clear();
        if (files.length > MAX_SINGLE_FILES) {
            this.analyseWhenFree(root);
        } else if (files.length > 0) {
            void this.remeasures.run(() => this.remeasure(root, files));
        }
    }

    /**
     * #520: re-measures these files of `root` now (no debounce) and merges
     * them, a file that is gone or has no functions left dropping out; at
     * most `concurrency` runs at a time. Resolves with the new snapshot once
     * every file was measured or failed, or null when the metrics do not
     * describe `root` (or the folder changed meanwhile, or `signal` aborted).
     */
    async remeasure(root: string, files: readonly { readonly relativePath: string; readonly absolutePath: string; readonly deleted?: boolean }[], signal?: AbortSignal, concurrency = 3): Promise<FunctionMetricsSnapshot | null> {
        if (this.root !== root) {
            return null;
        }
        const generation = this.generation;
        const done: { readonly path: string; readonly stamp: number; readonly fresh: FileFunctionMetrics[] }[] = [];
        const queue = [...files];
        const worker = async (): Promise<void> => {
            for (let file = queue.shift(); file && !signal?.aborted; file = queue.shift()) {
                const { relativePath } = file;
                const stamp = ++this.clock;
                if (file.deleted) {
                    done.push({ path: relativePath, stamp, fresh: [] });
                    continue;
                }
                try {
                    const payload = await this.runner(file.absolutePath, 'file', root, signal);
                    done.push({ path: relativePath, stamp, fresh: parseFunctionMetrics(payload).filter((entry) => entry.path === relativePath) });
                } catch (error) {
                    if (!signal?.aborted) {
                        this.hooks.onLog?.('warn', `Could not re-measure ${file.relativePath}: ${error instanceof Error ? error.message : String(error)}`);
                    }
                }
            }
        };
        this.measuringFiles += 1;
        await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, files.length)) }, worker));
        this.measuringFiles -= 1;
        if (signal?.aborted || generation !== this.generation) {
            return null;
        }
        if (done.length > 0) {
            this.applyFiles(done);
            this.hooks.onChange(this.snapshot);
        }
        return this.snapshot;
    }

    /** Puts these answers in, but none where a run that started later has already answered. */
    private applyFiles(answers: readonly { readonly path: string; readonly stamp: number; readonly fresh: FileFunctionMetrics[] }[]): void {
        const latest = new Map<string, FileFunctionMetrics[]>();
        for (const { path, stamp, fresh } of answers) {
            if (stamp >= this.folderStamp && stamp >= (this.measured.get(path)?.stamp ?? 0)) {
                const files = this.wentAfter(path, stamp) ? [] : fresh;
                this.measured.set(path, { stamp, files });
                latest.set(path, files);
            }
        }
        this.files = mergeFileMetrics(this.files, [...latest.values()].flat(), [...latest.keys()]);
        this.forgetGone();
    }

    /** With nothing being measured, nobody can bring back what is gone. */
    private forgetGone(): void {
        if (!this.run && this.measuringFiles === 0) {
            this.gone.clear();
        }
    }

    /** A folder run ended: the files measured after it started keep their own answer. */
    private keepLaterFiles(stamp: number): void {
        for (const [path, answer] of this.measured) {
            if (answer.stamp < stamp) {
                this.measured.delete(path);
            }
        }
        this.files = mergeFileMetrics(this.files, [...this.measured.values()].flatMap((answer) => answer.files), [...this.measured.keys()]);
        this.forgetGone();
    }

    /** The folder changed (or went): the metrics describe nothing any more. */
    clear(): void {
        if (this.root === null) {
            return;
        }
        this.reset();
        this.hooks.onChange(null);
    }

    dispose(): void {
        this.reset();
    }

    private reset(): void {
        this.generation++;
        this.run?.abort();
        this.run = null;
        clearTimeout(this.changedTimer);
        this.changed.clear();
        this.changedOnDisk.clear();
        this.again = false;
        this.measured.clear();
        this.gone.clear();
        this.root = null;
        this.files = [];
    }
}
