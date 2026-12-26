import * as fs from 'fs';
import { defaultControllerView } from './analysisViewModes';
import { getLogger } from '../../../platform/logging/sink';
import { getFileStatSnapshot, isUntouched, type FileStatSnapshot } from '../watchers/directorySnapshot';

const logger = getLogger('ANALYSIS_REFRESH_COORDINATOR');

export type AnalysisRefreshMode = 'single' | 'historical-compare' | 'project-evolution' | 'dependency-graph' | 'agent-flow' | 'drill-down' | 'forecast' | 'futures';
export type AnalysisViewMode = AnalysisRefreshMode | 'selection';

export interface AnalysisSourceChangeBatch {
    sessionId: string;
    sourceRevision: number;
    changedFiles: string[];
    addedFiles: string[];
    removedFiles: string[];
    forceRefresh: boolean;
}

export interface AnalysisViewState {
    [key: string]: unknown;
    entityKind: 'analysis-view';
    entityId: 'main';
    mode: AnalysisViewMode;
    controllerView: string;
    viewRevision: number;
    status: 'selecting' | 'loading' | 'updating' | 'ready' | 'error';
    hasUsableSnapshot: boolean;
    sourceRevision: number;
    appliedRevision: Partial<Record<AnalysisRefreshMode, number>>;
    modeRevision: Record<AnalysisRefreshMode, number>;
}

type RefreshHandler = (batch: AnalysisSourceChangeBatch) => Promise<void>;
type PathChangeKind = 'changed' | 'added' | 'removed';

type Looks = ReadonlyMap<string, FileStatSnapshot | null>;
/** Whether what a refresh read of a file may not be what it had when `known` was taken of it. */
export type MayHaveMisread = (filePath: string, known: Omit<FileStatSnapshot, 'filePath'> | null) => boolean;

/** What a refresh read: the files as they were when it began and when it ended, or null for all of them. */
interface RefreshRead {
    before: Promise<Looks> | null;
    after?: Promise<Looks>;
    endedAt: number;
}

async function lookAt(filePaths: readonly string[]): Promise<Looks> {
    const looks = filePaths.map(async (filePath) => [filePath, await getFileStatSnapshot(filePath)] as const);
    return new Map(await Promise.all(looks));
}

interface SessionRefreshState {
    activeMode: AnalysisViewMode;
    controllerView: string;
    controllerViewByMode: Record<AnalysisViewMode, string>;
    viewRevision: number;
    sourceRevision: number;
    appliedRevision: Record<AnalysisRefreshMode, number>;
    modeRevision: Record<AnalysisRefreshMode, number>;
    snapshotAvailable: Record<AnalysisRefreshMode, boolean>;
    errors: Partial<Record<AnalysisRefreshMode, string>>;
    pending: Record<AnalysisRefreshMode, Map<string, PathChangeKind>>;
    handlers: Partial<Record<AnalysisRefreshMode, RefreshHandler>>;
    running: Partial<Record<AnalysisRefreshMode, Promise<void>>>;
    /** The changed files each running refresh took. */
    inProgress: Partial<Record<AnalysisRefreshMode, Map<string, PathChangeKind>>>;
    reads: RefreshRead[];
    /** The files that runs over the whole folder found, until the watcher compares them with the disk. */
    readInFull: string[];
    fullReadListeners: Set<() => void>;
    rerunRequested: Set<AnalysisRefreshMode>;
    stateListeners: Set<(state: AnalysisViewState) => void>;
    exportWaiters: Set<() => void>;
    refreshEnabled: Record<AnalysisRefreshMode, boolean>;
    // Modes that refresh on every source change even while another mode is active
    // (e.g. LivePanel keeps its dependency graph in lockstep with the classic view).
    backgroundModes: Set<AnalysisRefreshMode>;
}

const MODES: AnalysisRefreshMode[] = ['single', 'historical-compare', 'project-evolution', 'dependency-graph', 'agent-flow', 'drill-down', 'forecast', 'futures'];

function emptyPending(): Record<AnalysisRefreshMode, Map<string, PathChangeKind>> {
        return {
            single: new Map(),
            'historical-compare': new Map(),
            'project-evolution': new Map(),
            'dependency-graph': new Map(),
            'agent-flow': new Map(),
            'drill-down': new Map(),
            forecast: new Map(),
            futures: new Map(),
        };
}

export class AnalysisRefreshCoordinator {
    private static readonly instance = new AnalysisRefreshCoordinator();
    private readonly sessions = new Map<string, SessionRefreshState>();
    /** Counts what happens, in order: no clock goes back in it. */
    private ticks = 0;

    public static getInstance(): AnalysisRefreshCoordinator {
        return AnalysisRefreshCoordinator.instance;
    }

    public registerHandler(
        sessionId: string,
        mode: AnalysisRefreshMode,
        handler: RefreshHandler,
    ): () => void {
        const state = this.getOrCreateState(sessionId);
        state.handlers[mode] = handler;
        void this.runIfNeeded(sessionId, mode);
        return () => {
            const current = this.sessions.get(sessionId);
            if (current?.handlers[mode] === handler) {
                delete current.handlers[mode];
            }
        };
    }

    public onStateChanged(
        sessionId: string,
        listener: (state: AnalysisViewState) => void,
    ): () => void {
        const state = this.getOrCreateState(sessionId);
        state.stateListeners.add(listener);
        return () => state.stateListeners.delete(listener);
    }

    public publishChanges(
        sessionId: string,
        changes: Omit<AnalysisSourceChangeBatch, 'sessionId' | 'sourceRevision' | 'forceRefresh'>,
    ): number {
        const state = this.getOrCreateState(sessionId);
        state.sourceRevision += 1;
        for (const mode of MODES) {
            this.mergeChanges(state.pending[mode], changes);
        }
        this.emitState(sessionId, state);
        if (state.activeMode !== 'selection') {
            void this.runIfNeeded(sessionId, state.activeMode);
        }
        // Background modes refresh on every change regardless of the active view.
        for (const backgroundMode of state.backgroundModes) {
            if (backgroundMode !== state.activeMode) {
                void this.runIfNeeded(sessionId, backgroundMode, false, true);
            }
        }
        return state.sourceRevision;
    }

    /**
     * Mark a mode as a background refresh: it recomputes on every source change
     * even when it is not the active view. Used by LivePanel so its dependency
     * summary stays in lockstep with the classic (incremental) re-analysis.
     */
    public setBackgroundRefresh(
        sessionId: string,
        mode: AnalysisRefreshMode,
        enabled: boolean,
    ): void {
        const state = this.getOrCreateState(sessionId);
        if (enabled) {
            state.backgroundModes.add(mode);
        } else {
            state.backgroundModes.delete(mode);
        }
    }

    /**
     * Canonical analysis-view ownership transition.
     *
     * The outgoing controller view is retained per mode. viewRevision is the
     * visual-ownership epoch: it advances only when ownership actually moves
     * to another mode. Refining the panel route inside the same mode must not
     * invalidate a frame/comparison that started under the same owner.
     */
    public changeActiveMode(
        sessionId: string,
        mode: AnalysisViewMode,
        controllerView?: string,
    ): AnalysisViewState {
        const state = this.getOrCreateState(sessionId);
        state.controllerViewByMode[state.activeMode] =
            state.controllerView || defaultControllerView(state.activeMode);
        const ownerChanged = state.activeMode !== mode;
        state.activeMode = mode;
        state.controllerView =
            controllerView
            || state.controllerViewByMode[mode]
            || defaultControllerView(mode);
        state.controllerViewByMode[mode] = state.controllerView;
        if (ownerChanged) {
            state.viewRevision += 1;
        }
        this.emitState(sessionId, state);
        if (mode !== 'selection') {
            void this.runIfNeeded(sessionId, mode);
        }
        return this.getViewState(sessionId);
    }

    /**
     * Compare-and-set controller routing for async mode work.
     *
     * Returns null when the user has changed mode (or left and re-entered it)
     * since the operation started. This is deliberately the only safe way for
     * a delayed generation/clear/comparison to refine the active view.
     */
    public updateActiveViewIfCurrent(
        sessionId: string,
        expectedMode: AnalysisViewMode,
        expectedViewRevision: number,
        controllerView: string,
    ): AnalysisViewState | null {
        const state = this.getOrCreateState(sessionId);
        if (
            state.activeMode !== expectedMode
            || state.viewRevision !== expectedViewRevision
        ) {
            return null;
        }
        state.controllerView = controllerView || defaultControllerView(expectedMode);
        state.controllerViewByMode[expectedMode] = state.controllerView;
        this.emitState(sessionId, state);
        return this.getViewState(sessionId);
    }

    public requestRefresh(sessionId: string, mode?: AnalysisRefreshMode): void {
        const state = this.getOrCreateState(sessionId);
        const requestedMode = mode || (state.activeMode === 'selection' ? null : state.activeMode);
        if (!requestedMode) {
            return;
        }
        if (state.running[requestedMode]) {
            return;
        }
        state.appliedRevision[requestedMode] = Math.min(
            state.appliedRevision[requestedMode],
            state.sourceRevision - 1,
        );
        void this.runIfNeeded(sessionId, requestedMode, true);
    }

    /** Brings the data of a mode up to date, waiting also for a run that is already making it; `timeoutMs`: rejects when that takes longer. */
    public async refreshMode(sessionId: string, mode: AnalysisRefreshMode, timeoutMs?: number): Promise<void> {
        const refreshed = this.bringUpToDate(sessionId, mode);
        if (timeoutMs === undefined) {
            return refreshed;
        }
        let timeout: NodeJS.Timeout | undefined;
        try {
            await Promise.race([refreshed, new Promise<never>((_resolve, reject) => {
                timeout = setTimeout(() => reject(new Error(`Timed out waiting for the ${mode} data.`)), Math.max(1, timeoutMs));
                // Who cancelled is not waiting for it.
                timeout.unref();
            })]);
        } finally {
            clearTimeout(timeout);
        }
    }

    private async bringUpToDate(sessionId: string, mode: AnalysisRefreshMode): Promise<void> {
        const state = this.sessions.get(sessionId);
        const wanted = state?.sourceRevision ?? 0;
        while (state?.running[mode] && state.appliedRevision[mode] < wanted) {
            await state.running[mode].catch(() => undefined);
        }
        await this.runIfNeeded(sessionId, mode, false, true);
    }

    public async forceRefreshMode(sessionId: string, mode: AnalysisRefreshMode): Promise<void> {
        await this.runIfNeeded(sessionId, mode, true);
    }

    /**
     * Export-safe refresh. forceRefreshMode() preserves the non-blocking
     * runtime contract when a mode is already running; an export instead needs
     * a concrete dataset before it copies the folder. This method waits for a
     * successful mode revision that covers the source revision visible at the
     * start of the call.
     */
    public async forceRefreshModeAndWait(
        sessionId: string,
        mode: AnalysisRefreshMode,
        timeoutMs = 600_000,
    ): Promise<AnalysisViewState> {
        const state = this.getOrCreateState(sessionId);
        if (!state.handlers[mode]) {
            throw new Error(`No refresh handler is registered for ${mode}.`);
        }
        if (!state.refreshEnabled[mode]) {
            throw new Error(`Refresh is disabled for ${mode}.`);
        }
        const requiredSourceRevision = state.sourceRevision;
        const baselineModeRevision = state.modeRevision[mode];
        // Not awaited: a run that hangs is what the limit is for.
        const run = this.runIfNeeded(sessionId, mode, true);

        return new Promise<AnalysisViewState>((resolve, reject) => {
            let settled = false;
            let timeout: NodeJS.Timeout;
            const finish = (error?: Error) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timeout);
                state.exportWaiters.delete(check);
                if (error) {
                    reject(error);
                } else {
                    resolve(this.getViewState(sessionId));
                }
            };
            const check = () => {
                const error = state.errors[mode];
                if (error && !state.running[mode]) {
                    finish(new Error(error));
                    return;
                }
                if (
                    !state.running[mode]
                    && state.modeRevision[mode] > baselineModeRevision
                    && state.appliedRevision[mode] >= requiredSourceRevision
                    && state.snapshotAvailable[mode]
                ) {
                    finish();
                }
            };
            timeout = setTimeout(() => {
                finish(new Error(`Timed out waiting for ${mode} export data.`));
            }, Math.max(1, timeoutMs));
            state.exportWaiters.add(check);
            run.then(check, finish);
        });
    }

    /** The files that changed and that the data of this mode does not show yet. */
    public getUnappliedFiles(sessionId: string, mode: AnalysisRefreshMode): string[] {
        const state = this.sessions.get(sessionId);
        return state ? [...state.pending[mode].keys(), ...(state.inProgress[mode]?.keys() ?? [])] : [];
    }

    /** The moment in which a listing of the files begins, for `filesReadSince`. */
    public now(): number {
        return ++this.ticks;
    }

    /**
     * What the refreshes of any mode read at `moment` or later. A file that was
     * touched since a listing of its folder, and has the hash it had then, may
     * have had other content, or been away, while one of them read it: only one
     * that was as it was `known` when the refresh began and when it ended was
     * read well. Older refreshes are forgotten.
     */
    public async filesReadSince(sessionId: string, moment: number): Promise<MayHaveMisread> {
        const state = this.getOrCreateState(sessionId);
        state.reads = state.reads.filter(({ endedAt }) => endedAt >= moment);
        const reads = await Promise.all(state.reads.map(async ({ before, after }) => ({ before: await before, after: await after })));
        return (filePath, known) => reads.some(({ before, after }) => before === null || (before.has(filePath)
            && !(isUntouched(known, before.get(filePath) ?? null) && isUntouched(known, after?.get(filePath) ?? null))));
    }

    /**
     * A run that listed the folder by itself, as the first dependency graph does,
     * found these files. One that was there only for a moment is in its data and
     * in no listing of the watcher: nobody would ever take it out.
     */
    public noteFullRead(sessionId: string, filePaths: readonly string[]): void {
        const state = this.sessions.get(sessionId);
        if (state) {
            state.readInFull = [...new Set([...state.readInFull, ...filePaths])];
            state.fullReadListeners.forEach((listener) => listener());
        }
    }

    public onFullRead(sessionId: string, listener: () => void): () => void {
        const state = this.getOrCreateState(sessionId);
        state.fullReadListeners.add(listener);
        return () => state.fullReadListeners.delete(listener);
    }

    /** The files of the full runs that are gone and that no listing had: `listed` are those of the last one. One that is there waits for the next. */
    public takeGoneUnseen(sessionId: string, listed: readonly string[]): string[] {
        const state = this.sessions.get(sessionId);
        if (!state?.readInFull.length) {
            return [];
        }
        const known = new Set(listed);
        const unseen = state.readInFull.filter((filePath) => !known.has(filePath));
        state.readInFull = unseen.filter((filePath) => fs.existsSync(filePath));
        const waiting = new Set(state.readInFull);
        return unseen.filter((filePath) => !waiting.has(filePath));
    }

    /** A refresh begins to read its files, or all of them when it is told none; returns what to call when it ends. */
    private beginReading(state: SessionRefreshState, batch: AnalysisSourceChangeBatch): () => void {
        const filePaths = [...batch.changedFiles, ...batch.addedFiles, ...batch.removedFiles];
        const some = !batch.forceRefresh && filePaths.length > 0;
        const read: RefreshRead = { before: some ? lookAt(filePaths) : null, endedAt: Infinity };
        state.reads.push(read);
        return () => {
            read.endedAt = this.now();
            read.after = some ? lookAt(filePaths) : undefined;
        };
    }

    public setSnapshotAvailable(
        sessionId: string,
        mode: AnalysisRefreshMode,
        available: boolean,
    ): void {
        const state = this.getOrCreateState(sessionId);
        state.snapshotAvailable[mode] = available;
        if (available) {
            delete state.errors[mode];
        }
        // The view of another mode did not change. Telling it again just before
        // its own mode opens sends the scene back to it for a moment (#1448).
        if (state.activeMode === mode) {
            this.emitState(sessionId, state);
        } else {
            state.exportWaiters.forEach((check) => check());
        }
    }

    public setRefreshEnabled(
        sessionId: string,
        mode: AnalysisRefreshMode,
        enabled: boolean,
    ): void {
        const state = this.getOrCreateState(sessionId);
        state.refreshEnabled[mode] = enabled;
        if (enabled && state.activeMode === mode) {
            void this.runIfNeeded(sessionId, mode);
        }
    }

    public getViewState(sessionId: string): AnalysisViewState {
        const state = this.getOrCreateState(sessionId);
        const refreshMode = state.activeMode === 'selection' ? null : state.activeMode;
        const hasUsableSnapshot = refreshMode
            ? state.snapshotAvailable[refreshMode]
            : false;
        let status: AnalysisViewState['status'];
        if (!refreshMode) {
            status = 'selecting';
        } else if (state.errors[refreshMode]) {
            status = 'error';
        } else if (state.running[refreshMode] || this.needsRefresh(state, refreshMode)) {
            status = hasUsableSnapshot ? 'updating' : 'loading';
        } else {
            status = hasUsableSnapshot ? 'ready' : 'loading';
        }
        return {
            entityKind: 'analysis-view',
            entityId: 'main',
            mode: state.activeMode,
            controllerView: state.controllerView || defaultControllerView(state.activeMode),
            viewRevision: state.viewRevision,
            status,
            hasUsableSnapshot,
            sourceRevision: state.sourceRevision,
            appliedRevision: { ...state.appliedRevision },
            modeRevision: { ...state.modeRevision },
        };
    }

    public disposeSession(sessionId: string): void {
        this.sessions.delete(sessionId);
    }

    private getOrCreateState(sessionId: string): SessionRefreshState {
        let state = this.sessions.get(sessionId);
        if (!state) {
            state = {
                activeMode: 'single',
                controllerView: 'single.mapping',
                controllerViewByMode: {
                    selection: 'visualization-menu',
                    single: 'single.mapping',
                    'historical-compare': 'historical.selection',
                    'project-evolution': 'project-evolution',
                    'dependency-graph': 'dependency.settings',
                    'agent-flow': 'agent-flow',
                    'drill-down': 'single.mapping',
                    forecast: 'forecast',
                    futures: 'futures',
                },
                viewRevision: 0,
                sourceRevision: 0,
                appliedRevision: {
                    single: 0,
                    'historical-compare': 0,
                    'project-evolution': 0,
                    'dependency-graph': 0,
                    'agent-flow': 0,
                    'drill-down': 0,
                    forecast: 0,
                    futures: 0,
                },
                modeRevision: {
                    single: 0,
                    'historical-compare': 0,
                    'project-evolution': 0,
                    'dependency-graph': 0,
                    'agent-flow': 0,
                    'drill-down': 0,
                    forecast: 0,
                    futures: 0,
                },
                snapshotAvailable: {
                    single: true,
                    'historical-compare': false,
                    'project-evolution': false,
                    'dependency-graph': false,
                    'agent-flow': false,
                    'drill-down': false,
                    forecast: false,
                    futures: false,
                },
                errors: {},
                pending: emptyPending(),
                handlers: {},
                running: {},
                inProgress: {},
                reads: [],
                readInFull: [],
                fullReadListeners: new Set(),
                rerunRequested: new Set(),
                stateListeners: new Set(),
                exportWaiters: new Set(),
                refreshEnabled: {
                    single: true,
                    'historical-compare': true,
                    'project-evolution': true,
                    'dependency-graph': true,
                    'agent-flow': true,
                    'drill-down': true,
                    forecast: true,
                    futures: true,
                },
                backgroundModes: new Set(),
            };
            this.sessions.set(sessionId, state);
        }
        return state;
    }

    private emitState(sessionId: string, state: SessionRefreshState): void {
        const snapshot = this.getViewState(sessionId);
        for (const listener of state.stateListeners) {
            listener(snapshot);
        }
        state.exportWaiters.forEach((check) => check());
    }

    private mergeChanges(
        target: Map<string, PathChangeKind>,
        changes: Pick<AnalysisSourceChangeBatch, 'changedFiles' | 'addedFiles' | 'removedFiles'>,
    ): void {
        for (const filePath of changes.changedFiles) {
            const previous = target.get(filePath);
            if (previous !== 'added' && previous !== 'removed') {
                target.set(filePath, 'changed');
            }
        }
        for (const filePath of changes.addedFiles) {
            const previous = target.get(filePath);
            target.set(filePath, previous === 'removed' ? 'changed' : 'added');
        }
        for (const filePath of changes.removedFiles) {
            // Also one that this mode never read: the classic view and the comparison
            // share data.json, and the other may have added it there.
            target.set(filePath, 'removed');
        }
    }

    private async runIfNeeded(
        sessionId: string,
        mode: AnalysisRefreshMode,
        force = false,
        allowInactive = false,
    ): Promise<void> {
        const state = this.sessions.get(sessionId);
        const handler = state?.handlers[mode];
        if (!state || !handler || !this.canRun(state, mode, force, allowInactive)) {
            return;
        }
        if (state.running[mode]) {
            state.rerunRequested.add(mode);
            return;
        }
        if (!force && !this.needsRefresh(state, mode)) {
            return;
        }

        const pending = state.pending[mode];

        const consumed = new Map(pending);
        pending.clear();
        const targetRevision = state.sourceRevision;
        const batch = this.toBatch(sessionId, targetRevision, consumed, force);
        state.inProgress[mode] = consumed;
        const endReading = this.beginReading(state, batch);
        const job = handler(batch);
        state.running[mode] = job;
        delete state.errors[mode];
        this.emitState(sessionId, state);
        let succeeded = false;
        try {
            await job;
            state.appliedRevision[mode] = Math.max(state.appliedRevision[mode], targetRevision);
            state.modeRevision[mode] += 1;
            state.snapshotAvailable[mode] = true;
            succeeded = true;
        } catch (error) {
            // What arrived during the run comes after what the run had taken.
            const newer = this.toBatch(sessionId, targetRevision, new Map(pending), force);
            pending.clear();
            this.mergeChanges(pending, batch);
            this.mergeChanges(pending, newer);
            state.errors[mode] = error instanceof Error ? error.message : String(error);
            logger.error(`[CodeXR][RefreshCoordinator] ${mode} refresh failed:`, error);
        } finally {
            endReading();
            delete state.running[mode];
            delete state.inProgress[mode];
            this.emitState(sessionId, state);
            const rerun = state.rerunRequested.delete(mode);
            // A failed run is not repeated by itself, but the changes that
            // arrived during it (a run that failed on a half-saved file) get theirs.
            if (succeeded ? rerun || this.needsRefresh(state, mode) : state.sourceRevision > targetRevision) {
                void this.runIfNeeded(sessionId, mode);
            }
        }
    }

    /**
     * A registered mode runs by itself when its refresh is enabled and it is the
     * active mode or a background one. A caller that asks for its data gets it in
     * any case: the comparison of two commits stops the automatic refresh, and the
     * next one can have the working copy.
     */
    private canRun(
        state: SessionRefreshState,
        mode: AnalysisRefreshMode,
        force: boolean,
        allowInactive: boolean,
    ): boolean {
        return allowInactive || (!!state.refreshEnabled[mode]
            && (force || state.activeMode === mode || state.backgroundModes.has(mode)));
    }

    private needsRefresh(state: SessionRefreshState, mode: AnalysisRefreshMode): boolean {
        return state.pending[mode].size > 0 || state.appliedRevision[mode] < state.sourceRevision;
    }

    private toBatch(
        sessionId: string,
        sourceRevision: number,
        changes: Map<string, PathChangeKind>,
        forceRefresh: boolean,
    ): AnalysisSourceChangeBatch {
        const batch: AnalysisSourceChangeBatch = {
            sessionId,
            sourceRevision,
            changedFiles: [],
            addedFiles: [],
            removedFiles: [],
            forceRefresh,
        };
        for (const [filePath, kind] of changes) {
            if (kind === 'added') {
                batch.addedFiles.push(filePath);
            } else if (kind === 'removed') {
                batch.removedFiles.push(filePath);
            } else {
                batch.changedFiles.push(filePath);
            }
        }
        return batch;
    }
}

export const analysisRefreshCoordinator = AnalysisRefreshCoordinator.getInstance();
