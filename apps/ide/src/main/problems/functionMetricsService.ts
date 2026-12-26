import type { WebContents } from '../host/desktop.ts';
import { FunctionMetricsTracker } from '@codexr/core/metrics/functionMetricsTracker';
import { parseFunctionMetrics, type FileFunctionMetrics, type FunctionMetricsSnapshot } from '@codexr/core/metrics/functionMetrics';
import { changedSources } from '@codexr/core/analysis/watchers/changedSources';
import type { FunctionDelta } from '@codexr/core/metrics/functionMetricsDelta';
import { IPC_EVENTS } from '../../shared/api.ts';
import { channelLog } from '../log.ts';
import type { PythonEnvironmentService } from '../python/pythonEnvironment.ts';
import { errorText } from '../../shared/errorText.ts';

const log = channelLog('core');

/**
 * The per-function metrics behind the Problems panel (#173) and the editor's
 * lenses (#178), one tracker per window. The tracker (core/metrics, shared
 * with the VS Code extension) runs the backend's functions mode after each
 * analysis of the window's folder and re-measures a file when it is saved or
 * changes on disk; this service only gives it the IDE's Python runner and
 * forwards its snapshots to the window.
 */
export class FunctionMetricsService {
    private readonly python: PythonEnvironmentService;
    private readonly windows = new Map<number, FunctionMetricsTracker>();
    /** #520: per window, the functions its last agent turn changed (lenses quote them until kept or undone). */
    private readonly turns = new Map<number, { readonly root: string; readonly deltas: readonly FunctionDelta[] }>();
    /** O22 (#524): who hears each new snapshot of a window (the agents' Code-XR MCP server's file). */
    private readonly snapshotListeners = new Set<(contents: WebContents, snapshot: FunctionMetricsSnapshot | null) => void>();

    constructor(python: PythonEnvironmentService) {
        this.python = python;
    }

    /** O22 (#524): `listener` hears each new snapshot of a window's metrics; returns the function that stops it. */
    onSnapshot(listener: (contents: WebContents, snapshot: FunctionMetricsSnapshot | null) => void): () => void {
        this.snapshotListeners.add(listener);
        return () => this.snapshotListeners.delete(listener);
    }

    /** The window's metrics, with the last turn's function deltas (#520) when they are about the same folder. */
    snapshot(contents: WebContents): FunctionMetricsSnapshot | null {
        return this.withTurn(contents, this.windows.get(contents.id)?.snapshot ?? null);
    }

    /** #520: the window's metrics as measured, without the turn deltas (the baseline of an agent turn). */
    measured(contents: WebContents): FunctionMetricsSnapshot | null {
        return this.windows.get(contents.id)?.snapshot ?? null;
    }

    /**
     * #520: re-measures the files an agent turn changed, now, and resolves
     * with the window's metrics after them; null when the window has no
     * metrics of `root` or `signal` aborted first.
     */
    remeasure(contents: WebContents, root: string, files: readonly { readonly relativePath: string; readonly absolutePath: string; readonly deleted?: boolean }[], signal?: AbortSignal): Promise<FunctionMetricsSnapshot | null> {
        const tracker = this.windows.get(contents.id);
        return tracker ? tracker.remeasure(root, files, signal) : Promise.resolve(null);
    }

    /**
     * #946: one run of the backend on exactly these files (absolute, under
     * `target`), reported relative to `target`: the two versions of the files
     * a branch changed (core/metrics/fileVersionMeasure). Not tracked.
     */
    measureFiles(target: string, files: readonly string[], signal?: AbortSignal): Promise<unknown> {
        return this.python.functionMetrics(target, 'directory', target, signal, files);
    }

    /** #520: the functions the window's last agent turn changed in `root` (replacing the previous turn's). */
    setTurnDeltas(contents: WebContents, root: string, deltas: readonly FunctionDelta[]): void {
        if (deltas.length === 0 && !this.turns.has(contents.id)) {
            return;
        }
        if (deltas.length === 0) {
            this.turns.delete(contents.id);
        } else {
            this.turns.set(contents.id, { root, deltas });
        }
        this.resend(contents);
    }

    /** #520: the person kept or undid files (or all of them) of `root`: their lenses stop quoting the turn. */
    turnReviewed(contents: WebContents, root: string, paths: readonly string[] | 'all'): void {
        const turn = this.turns.get(contents.id);
        if (!turn || turn.root !== root) {
            return;
        }
        const reviewed = paths === 'all' ? null : new Set(paths.map((path) => path.replace(/\\/g, '/')));
        const deltas = reviewed ? turn.deltas.filter((delta) => !reviewed.has(delta.path)) : [];
        if (deltas.length === turn.deltas.length) {
            return;
        }
        this.setTurnDeltas(contents, root, deltas);
    }

    private withTurn(contents: WebContents, snapshot: FunctionMetricsSnapshot | null): FunctionMetricsSnapshot | null {
        const turn = this.turns.get(contents.id);
        return snapshot && turn && turn.root === snapshot.root ? { ...snapshot, turnDeltas: turn.deltas } : snapshot;
    }

    private resend(contents: WebContents): void {
        const snapshot = this.snapshot(contents);
        if (snapshot && !contents.isDestroyed()) {
            contents.send(IPC_EVENTS.metricsChanged, snapshot);
        }
    }

    /** An analysis of `root` opened its scene in this window: measure every function under it. */
    analyse(contents: WebContents, root: string): void {
        this.trackerOf(contents).analyse(root);
    }

    /**
     * #172: one file's functions for its outline: the window's metrics when
     * they cover it, else a run of the backend on that file alone (it does not
     * join the metrics, so the Problems panel still shows only analysed folders).
     * Null when the file cannot be measured (Python not set up, an unreadable file).
     */
    async fileFunctions(contents: WebContents, root: string, relativePath: string, absolutePath: string): Promise<FileFunctionMetrics | null> {
        const snapshot = this.snapshot(contents);
        const known = snapshot?.root === root ? snapshot.files.find((file) => file.path === relativePath) : undefined;
        if (known) {
            return known;
        }
        try {
            const [file] = parseFunctionMetrics(await this.python.functionMetrics(absolutePath, 'file', root));
            return file ? { path: relativePath, functions: file.functions } : null;
        } catch (error) {
            log.info(`Outline: could not measure ${relativePath}: ${errorText(error)}`);
            return null;
        }
    }

    /**
     * What the watcher (src-tauri/src/watcher.rs) saw change, by workspace path. With each
     * entry it names the folder that lists it, which is not a new folder itself.
     */
    pathsChanged(contents: WebContents, root: string, paths: readonly string[]): void {
        const listings = new Set(paths.map((path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))));
        for (const path of paths) {
            if (path !== '' && !listings.has(path)) {
                this.windows.get(contents.id)?.pathChanged(root, path);
            }
        }
    }

    /** A file was written: re-measure it when this window has metrics for its folder. */
    fileSaved(contents: WebContents, root: string, relativePath: string, absolutePath: string): void {
        const tracker = this.windows.get(contents.id);
        if (tracker?.knows(root, relativePath)) {
            tracker.fileChanged(root, relativePath, absolutePath);
        } else {
            // A new file, or one in a folder that no analysis reads.
            tracker?.pathChanged(root, relativePath);
        }
    }

    /** The window's folder changed (or the window went): its metrics describe nothing any more. */
    folderChanged(contents: WebContents, root: string | null): void {
        const tracker = this.windows.get(contents.id);
        if (this.turns.get(contents.id)?.root !== root) {
            this.turns.delete(contents.id);
        }
        if (!tracker || tracker.snapshot?.root === root) {
            return;
        }
        if (contents.isDestroyed()) {
            tracker.dispose();
            this.windows.delete(contents.id);
        } else {
            tracker.clear();
        }
    }

    private trackerOf(contents: WebContents): FunctionMetricsTracker {
        let tracker = this.windows.get(contents.id);
        if (!tracker) {
            tracker = new FunctionMetricsTracker(
                (target, kind, root, signal) => this.python.functionMetrics(target, kind, root, signal),
                {
                    onChange: (snapshot) => {
                        if (!contents.isDestroyed()) {
                            contents.send(IPC_EVENTS.metricsChanged, this.withTurn(contents, snapshot));
                        }
                        for (const listener of this.snapshotListeners) {
                            listener(contents, snapshot);
                        }
                    },
                    readChanges: changedSources,
                    onLog: (level, message) => log[level](message),
                },
            );
            this.windows.set(contents.id, tracker);
        }
        return tracker;
    }
}
