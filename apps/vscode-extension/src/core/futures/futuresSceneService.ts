/**
 * The XR `futures` mode on one analysed folder (#1006): finds the futures
 * sessions of the folder's repository, builds the scene dataset
 * (futuresScene.ts) over the classic analysis of the folder, writes it under
 * the static root and keeps the `futures` room entity current. The session
 * file is the source of truth: the folder is watched (debounced) so the
 * scene follows the futures while they run, and an adopt or a discard made
 * here is written to that same file, where the hosts' panels pick it up.
 * vscode-free: the IDE runs the same service through the shared core.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { MergeResult } from '../worktrees/worktreeManager';
import { isFutureActive, type FuturesSession } from './futuresModels';
import { FuturesController, worktreeWorkspaces, type FuturesPorts } from './futuresOrchestrator';
import { isFuturesId } from './futuresPlan';
import { buildFuturesScene, FUTURES_NONE_MESSAGE, FUTURES_SCENE_FOLDER, type FuturesBaseFile, type FuturesSceneDataset } from './futuresScene';
import { listFuturesSessions, resolveFuturesDir } from './futuresStore';

const MAX_DATA_JSON_BYTES = 64 * 1024 * 1024;
/** Session writes come in bursts (one per status change of every future): rebuild once they settle. */
export const FUTURES_WATCH_DEBOUNCE_MS = 300;
/** How long after a watch starts it is trusted (FSEvents on macOS starts late). */
const FUTURES_WATCH_SETTLE_MS = 1000;
export const FUTURES_NO_GIT_MESSAGE = 'Alternative futures compare versions of a Git repository, and this folder is not inside one. Start Alternative futures from the IDE or VS Code in a Git project.';
export const FUTURES_RUNNING_MESSAGE = 'Futures are still running: wait for them to finish (or cancel them in the host that runs them) before adopting or discarding.';

export type FuturesEntityStatus = 'idle' | 'loading' | 'ready' | 'none' | 'error';

export interface FuturesEntity {
    readonly entityKind: 'futures';
    readonly entityId: 'main';
    readonly status: FuturesEntityStatus;
    readonly revision: number;
    readonly datasetUrl: string | null;
    readonly sessionId: string | null;
    readonly message?: string;
}

export interface FuturesSceneServiceOptions {
    /** The analysed folder. */
    readonly root: string;
    readonly staticRoot: string;
    /** Where the sessions live; defaults to the repository's futures folder (tests replace it). */
    readonly resolveDir?: (root: string) => Promise<string | null>;
    /** The adopt / discard controller (tests replace it). */
    readonly openController?: (session: FuturesSession, dir: string) => Pick<FuturesController, 'adopt' | 'discard'>;
    readonly debounceMs?: number;
}

/** One classic analysis row as a base file (path relative to the root), or null. */
export function baseFileOf(row: unknown, root: string): FuturesBaseFile | null {
    if (!row || typeof row !== 'object') { return null; }
    const record = row as Record<string, unknown>;
    const raw = [record.relativePath, record.filePath].find((value) => typeof value === 'string') as string | undefined;
    if (!raw) { return null; }
    const relative = (path.isAbsolute(raw) ? path.relative(root, raw) : raw).replace(/\\/g, '/').replace(/^\.?\/+/, '');
    if (!relative || relative.startsWith('../')) { return null; }
    const loc = [record.codeLines, record.totalLines].find((value) => typeof value === 'number') as number | undefined;
    return { path: relative, loc: loc ?? 0, complexity: totalComplexity(record) };
}

/**
 * The file's total cyclomatic complexity, the scale the futures' reports use
 * (the sum over its functions): the analysis row carries the average per
 * function and the function count.
 */
function totalComplexity(record: Record<string, unknown>): number | null {
    const average = record.cyclomaticComplexityNumber;
    const functions = record.functionCount;
    if (typeof average === 'number' && typeof functions === 'number') {
        return Math.round(average * functions);
    }
    const plain = [record.complexity, record.maxComplexity].find((value) => typeof value === 'number') as number | undefined;
    return plain ?? null;
}

/** The classic analysis of the folder (`<staticRoot>/data.json`), one entry per file. */
export function readBaseFiles(staticRoot: string, root: string): FuturesBaseFile[] {
    const file = path.join(staticRoot, 'data.json');
    let rows: unknown;
    try {
        if (fs.statSync(file).size > MAX_DATA_JSON_BYTES) { return []; }
        rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return [];
    }
    const byPath = new Map<string, FuturesBaseFile>();
    for (const row of Array.isArray(rows) ? rows : []) {
        const entry = baseFileOf(row, root);
        if (entry) { byPath.set(entry.path, entry); }
    }
    return [...byPath.values()];
}

/** The dataset as drawn: the revision and the session's save time left out. */
export function sceneFingerprint(dataset: FuturesSceneDataset): string {
    return JSON.stringify({ ...dataset, revision: 0, session: dataset.session ? { ...dataset.session, updatedAt: 0 } : null });
}

/** A report path (relative to the session's project folder) as a path relative to the analysed folder. */
export function scenePathMapper(projectRoot: string, analysedRoot: string): (reportPath: string) => string | null {
    const project = path.resolve(projectRoot);
    const analysed = path.resolve(analysedRoot);
    return (reportPath) => {
        const relative = path.relative(analysed, path.join(project, reportPath)).replace(/\\/g, '/');
        return !relative || relative.startsWith('../') || path.isAbsolute(relative) ? null : relative;
    };
}

function notUsed(): never {
    throw new Error('Not available from the XR scene: futures are started from the IDE or VS Code.');
}

/** A controller that can only adopt or discard (the scene never starts agents). */
export function sceneFuturesController(session: FuturesSession, dir: string): FuturesController {
    const ports: FuturesPorts = {
        agent: notUsed,
        measure: notUsed,
        // Removing and merging only read the worktrees recorded in the session; the storage folder is unused.
        workspaces: worktreeWorkspaces(dir),
    };
    return FuturesController.open(session, dir, ports);
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export class FuturesSceneService {
    private entity: FuturesEntity = { entityKind: 'futures', entityId: 'main', status: 'idle', revision: 0, datasetUrl: null, sessionId: null };
    private readonly listeners = new Set<(entity: FuturesEntity) => void>();
    private dir: string | null | undefined;
    private watcher: fs.FSWatcher | null = null;
    private timer: NodeJS.Timeout | null = null;
    private building: Promise<FuturesEntity> | null = null;
    private rebuildQueued = false;
    private pickedSessionId: string | null = null;
    private revision = 0;
    private busy = false;
    private disposed = false;
    private dataset: FuturesSceneDataset | null = null;
    /** What the last written dataset showed, without its revision and save time (see sameScene). */
    private shown: string | null = null;
    private readonly options: FuturesSceneServiceOptions;

    // A plain field, not a parameter property: core/ stays erasable TypeScript for the IDE.
    public constructor(options: FuturesSceneServiceOptions) {
        this.options = options;
    }

    public getEntity(): FuturesEntity {
        return { ...this.entity };
    }

    public getDataset(): FuturesSceneDataset | null {
        return this.dataset;
    }

    public onEntity(listener: (entity: FuturesEntity) => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    /** Builds the first dataset and starts watching the sessions; later calls return the current entity. */
    public async start(): Promise<FuturesEntity> {
        if (this.entity.status === 'idle' && !this.building) {
            this.setEntity({ status: 'loading', message: 'Reading the alternative futures...' });
            await this.refresh();
            this.watch();
        }
        return this.building ? this.building : this.getEntity();
    }

    /** Shows another stored session (null: the newest again). */
    public async selectSession(sessionId: string | null): Promise<FuturesEntity> {
        if (sessionId !== null && !isFuturesId(sessionId)) {
            throw new Error(`"${String(sessionId)}" is not a futures session id.`);
        }
        this.pickedSessionId = sessionId;
        return this.refresh();
    }

    /** Merges one future into the person's branch (only from this machine: the bridge checks). */
    public adopt(futureId: string): Promise<MergeResult> {
        return this.withSession((controller) => controller.adopt(futureId));
    }

    /** Removes every worktree of the shown session; nothing is merged. */
    public discard(): Promise<void> {
        return this.withSession((controller) => controller.discard());
    }

    /** Rebuilds the dataset now (once at a time: a call during a build queues one more). */
    public refresh(): Promise<FuturesEntity> {
        if (this.building) {
            this.rebuildQueued = true;
            return this.building;
        }
        this.building = this.build().finally(() => {
            this.building = null;
            if (this.rebuildQueued && !this.disposed) {
                this.rebuildQueued = false;
                void this.refresh();
            }
        });
        return this.building;
    }

    public dispose(): void {
        this.disposed = true;
        this.watcher?.close();
        this.watcher = null;
        if (this.timer) { clearTimeout(this.timer); }
        this.timer = null;
        this.listeners.clear();
    }

    // ---- internals ---------------------------------------------------------------

    private setEntity(patch: Partial<FuturesEntity>): FuturesEntity {
        this.entity = { ...this.entity, ...patch };
        if (!this.disposed) {
            for (const listener of this.listeners) { listener(this.getEntity()); }
        }
        return this.getEntity();
    }

    private async futuresDir(): Promise<string | null> {
        if (this.dir === undefined) {
            this.dir = await (this.options.resolveDir ?? resolveFuturesDir)(this.options.root);
        }
        return this.dir;
    }

    private async currentSession(dir: string | null): Promise<{ session: FuturesSession | null; sessions: FuturesSession[] }> {
        const sessions = dir ? await listFuturesSessions(dir) : [];
        const picked = this.pickedSessionId ? sessions.find((entry) => entry.id === this.pickedSessionId) : undefined;
        return { session: picked ?? sessions[0] ?? null, sessions };
    }

    private async build(): Promise<FuturesEntity> {
        try {
            const dir = await this.futuresDir();
            const { session, sessions } = await this.currentSession(dir);
            const root = path.resolve(this.options.root);
            const dataset = buildFuturesScene({
                rootName: path.basename(root),
                baseFiles: readBaseFiles(this.options.staticRoot, root),
                session,
                sessions,
                mapPath: session ? scenePathMapper(session.projectRoot, root) : undefined,
                revision: this.revision + 1,
            });
            if (this.disposed) { return this.getEntity(); }
            // Agents save the session on every tool call; a save that changes
            // nothing drawn (its time stamp) is not worth a new dataset that
            // every headset in the room would fetch again.
            const shown = sceneFingerprint(dataset);
            if (shown === this.shown && this.entity.status !== 'error') { return this.getEntity(); }
            this.shown = shown;
            this.revision += 1;
            const url = await this.write(dataset);
            this.dataset = dataset;
            const message = dir ? (session ? undefined : FUTURES_NONE_MESSAGE) : FUTURES_NO_GIT_MESSAGE;
            return this.setEntity({ status: session ? 'ready' : 'none', revision: this.revision, datasetUrl: url, sessionId: session?.id ?? null, message });
        } catch (error) {
            return this.setEntity({ status: 'error', datasetUrl: null, message: describe(error) });
        }
    }

    private async write(dataset: FuturesSceneDataset): Promise<string> {
        const folder = path.join(this.options.staticRoot, FUTURES_SCENE_FOLDER);
        await fs.promises.mkdir(folder, { recursive: true });
        const name = `futures-${this.revision}.json`;
        const text = JSON.stringify(dataset);
        await fs.promises.writeFile(path.join(folder, name), text);
        // A stable name too, for agents and exports reading the folder.
        await fs.promises.writeFile(path.join(folder, 'futures.json'), text);
        // Keep the last two revisions: a peer may still be fetching the previous one.
        await fs.promises.rm(path.join(folder, `futures-${this.revision - 2}.json`), { force: true }).catch(() => undefined);
        return `/${FUTURES_SCENE_FOLDER}/${name}`;
    }

    /** Watches the futures folder (created if missing: it lives in the git directory, not the project). */
    private watch(): void {
        const dir = this.dir;
        if (!dir || this.watcher || this.disposed) { return; }
        try {
            fs.mkdirSync(dir, { recursive: true });
            this.watcher = fs.watch(dir, { persistent: false }, (_event, name) => {
                if (!name || String(name).endsWith('.json')) { this.schedule(); }
            });
            this.watcher.on('error', () => {
                this.watcher?.close();
                this.watcher = null;
            });
            // macOS (FSEvents) starts a watch asynchronously: a session saved in the first moments is never
            // reported. A read once the watch is up, and one a second later, catch anything written meanwhile.
            this.schedule();
            setTimeout(() => this.schedule(), FUTURES_WATCH_SETTLE_MS).unref?.();
        } catch {
            this.watcher = null;
        }
    }

    private schedule(): void {
        if (this.disposed) { return; }
        if (this.timer) { clearTimeout(this.timer); }
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.refresh();
        }, this.options.debounceMs ?? FUTURES_WATCH_DEBOUNCE_MS);
        this.timer.unref?.();
    }

    /** Runs an adopt or a discard on the stored session the scene shows, once at a time. */
    private async withSession<T>(action: (controller: Pick<FuturesController, 'adopt' | 'discard'>) => Promise<T>): Promise<T> {
        if (this.busy) {
            throw new Error('Another adopt or discard is in progress.');
        }
        this.busy = true;
        try {
            const dir = await this.futuresDir();
            const { session } = await this.currentSession(dir);
            if (!dir || !session) {
                throw new Error(FUTURES_NONE_MESSAGE);
            }
            if (session.futures.some((future) => isFutureActive(future.status))) {
                throw new Error(FUTURES_RUNNING_MESSAGE);
            }
            const controller = (this.options.openController ?? sceneFuturesController)(session, dir);
            const result = await action(controller);
            await this.refresh();
            return result;
        } finally {
            this.busy = false;
        }
    }
}
