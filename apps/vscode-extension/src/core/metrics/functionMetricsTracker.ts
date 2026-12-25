import { SerialQueue } from '../common/serialTasks';
import { mergeFileMetrics, parseFunctionMetrics, type FileFunctionMetrics, type FunctionMetricsSnapshot } from './functionMetrics';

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
    /** The files changed since the last measure, by relative path. */
    private readonly changed = new Map<string, string>();
    private changedTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly remeasures = new SerialQueue();
    /** Bumped whenever the folder changes, so a late answer for the old one is dropped. */
    private generation = 0;
    /** Order in which the runs started: a run that started earlier never replaces the answer of a later one. */
    private clock = 0;
    private folderStamp = 0;
    /** Files measured on their own since the last folder run, with their answer. */
    private readonly measured = new Map<string, { stamp: number; files: FileFunctionMetrics[] }>();

    constructor(runner: FunctionMetricsRunner, hooks: FunctionMetricsTrackerHooks) {
        this.runner = runner;
        this.hooks = hooks;
    }

    get snapshot(): FunctionMetricsSnapshot | null {
        return this.root === null ? null : { root: this.root, files: this.files };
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
        const generation = this.generation;
        const stamp = ++this.clock;
        const started = Date.now();
        this.runner(root, 'directory', root, run.signal).then((payload) => {
            if (run.signal.aborted || generation !== this.generation) {
                return;
            }
            this.run = null;
            this.files = parseFunctionMetrics(payload).filter((file) => file.functions.length > 0);
            this.folderStamp = stamp;
            this.keepLaterFiles(stamp);
            const functions = this.files.reduce((sum, file) => sum + file.functions.length, 0);
            this.hooks.onLog?.('info', `Function metrics: ${functions} functions in ${this.files.length} files of ${root} (${Date.now() - started} ms).`);
            this.hooks.onChange(this.snapshot);
        }, (error: unknown) => {
            if (!run.signal.aborted && generation === this.generation) {
                this.run = null;
                this.hooks.onLog?.('warn', `Could not measure the functions of ${root}: ${error instanceof Error ? error.message : String(error)}`);
            }
        });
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
        clearTimeout(this.changedTimer);
        this.changedTimer = setTimeout(() => this.measureChanged(root), SAVE_DEBOUNCE_MS);
    }

    private measureChanged(root: string): void {
        const files = [...this.changed].map(([relativePath, absolutePath]) => ({ relativePath, absolutePath }));
        this.changed.clear();
        if (files.length > MAX_SINGLE_FILES) {
            this.analyse(root);
        } else {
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
        await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, files.length)) }, worker));
        if (signal?.aborted || generation !== this.generation) {
            return null;
        }
        if (done.length > 0) {
            done.forEach((entry) => this.applyFile(entry.path, entry.stamp, entry.fresh));
            this.hooks.onChange(this.snapshot);
        }
        return this.snapshot;
    }

    /** Puts one file's answer in, unless a run that started later has already answered. */
    private applyFile(path: string, stamp: number, fresh: FileFunctionMetrics[]): boolean {
        if (stamp < this.folderStamp || stamp < (this.measured.get(path)?.stamp ?? 0)) {
            return false;
        }
        this.measured.set(path, { stamp, files: fresh });
        this.files = mergeFileMetrics(this.files, fresh, [path]);
        return true;
    }

    /** A folder run ended: the files measured after it started keep their own answer. */
    private keepLaterFiles(stamp: number): void {
        for (const [path, answer] of this.measured) {
            if (answer.stamp > stamp) {
                this.files = mergeFileMetrics(this.files, answer.files, [path]);
            } else {
                this.measured.delete(path);
            }
        }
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
        this.measured.clear();
        this.root = null;
        this.files = [];
    }
}
