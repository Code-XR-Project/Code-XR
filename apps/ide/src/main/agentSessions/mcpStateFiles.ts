import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../workspace/atomicWrite.ts';
import { NO_SCENE_STATE, functionsFileOf, type AnalysisLiveState, type AnalysisSceneState, type FunctionFile } from '../agents/tools/analysisState.ts';

/**
 * O22 (#524): the files the agents' Code-XR MCP servers read on every call,
 * one pair per project: `<hash>.json`, the scene state (analysis folder,
 * refresh state, revision), and `<hash>.functions.json`, the per-function
 * metrics. Rewritten atomically (a reader sees the old file or the new one,
 * never half of one), latest first: a write that is waiting is replaced by a
 * newer one instead of queueing behind it.
 */

/** The per-function metrics of a window, as the core's tracker keeps them. */
export interface FunctionMetricsInput {
    /** The folder they describe (absolute); `files[].path` are relative to it. */
    readonly root: string;
    readonly files: readonly FunctionFile[];
}

export interface McpStateFilesOptions {
    readonly dir: string;
    readonly write?: (file: string, data: string) => Promise<unknown>;
    readonly now?: () => Date;
    readonly onError?: (message: string) => void;
}

const sameState = (a: AnalysisSceneState, b: AnalysisSceneState): boolean =>
    a.analysisDir === b.analysisDir && a.refreshState === b.refreshState && a.revision === b.revision && a.following === b.following;

export class McpStateFiles {
    private readonly dir: string;
    private readonly write: (file: string, data: string) => Promise<unknown>;
    private readonly now: () => Date;
    private readonly onError: (message: string) => void;
    /** The last state written per project root. */
    private readonly known = new Map<string, AnalysisSceneState>();
    private readonly queued = new Map<string, string>();
    private readonly running = new Map<string, Promise<void>>();

    constructor(options: McpStateFilesOptions) {
        this.dir = options.dir;
        this.write = options.write ?? ((file, data) => writeFileAtomic(file, data));
        this.now = options.now ?? (() => new Date());
        this.onError = options.onError ?? (() => undefined);
    }

    /** The state file of the project at `root` (absolute). */
    stateFile(root: string): string {
        const id = createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 16);
        return path.join(this.dir, `${id}.json`);
    }

    /** Removes an earlier run's files: their analysis folders belong to servers that are gone. */
    reset(): void {
        try {
            fs.rmSync(this.dir, { recursive: true, force: true });
        } catch (error) {
            this.onError(`Could not clear ${this.dir}: ${String(error)}`);
        }
        this.known.clear();
    }

    /** Writes the scene state of `root` when it changed (null: the project has no scene). */
    update(root: string, state: AnalysisSceneState | null): Promise<void> {
        const next = state ?? NO_SCENE_STATE;
        const previous = this.known.get(root);
        if (previous && sameState(previous, next)) {
            return this.running.get(this.stateFile(root)) ?? Promise.resolve();
        }
        this.known.set(root, next);
        const stamped: AnalysisLiveState = { ...next, updatedAt: this.now().toISOString() };
        return this.schedule(this.stateFile(root), `${JSON.stringify(stamped, null, 2)}\n`);
    }

    /**
     * A chat's MCP server is about to start: makes sure its state file
     * exists and is this run's, written from what the caller knows now when
     * no scene event has been heard for `root` yet.
     */
    ensure(root: string, analysisDir: string | null): Promise<void> {
        if (this.known.has(root)) {
            return this.running.get(this.stateFile(root)) ?? Promise.resolve();
        }
        return this.update(root, { ...NO_SCENE_STATE, analysisDir });
    }

    /** Writes the per-function metrics of the project at `root`, with paths relative to it. */
    updateFunctions(root: string, metrics: FunctionMetricsInput | null): Promise<void> {
        const files: FunctionFile[] = [];
        for (const file of metrics?.files ?? []) {
            const relative = path.relative(root, path.resolve(metrics?.root ?? root, file.path));
            if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
                continue;
            }
            files.push({ path: relative.split(path.sep).join('/'), functions: file.functions });
        }
        return this.schedule(functionsFileOf(this.stateFile(root)), JSON.stringify({ updatedAt: this.now().toISOString(), files }));
    }

    /** Resolves once every write asked for so far is on disk (or failed). */
    async flush(): Promise<void> {
        while (this.running.size > 0) {
            await Promise.all([...this.running.values()]);
        }
    }

    private schedule(file: string, data: string): Promise<void> {
        this.queued.set(file, data);
        let run = this.running.get(file);
        if (!run) {
            run = this.drain(file);
            this.running.set(file, run);
        }
        return run;
    }

    private async drain(file: string): Promise<void> {
        try {
            await fs.promises.mkdir(path.dirname(file), { recursive: true });
            for (let data = this.queued.get(file); data !== undefined; data = this.queued.get(file)) {
                this.queued.delete(file);
                try {
                    await this.write(file, data);
                } catch (error) {
                    this.onError(`Could not write ${file}: ${String(error)}`);
                }
            }
        } catch (error) {
            this.queued.delete(file);
            this.onError(`Could not write ${file}: ${String(error)}`);
        } finally {
            this.running.delete(file);
        }
    }
}
