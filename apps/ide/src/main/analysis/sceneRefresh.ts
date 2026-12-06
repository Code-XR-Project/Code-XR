/**
 * Following the core's re-analysis of an open scene (AF8 #273, AF9 #274).
 *
 * The core already re-analyses a project scene when its files change on disk,
 * whoever wrote them (the editor, a terminal, an agent's CLI): every launch
 * starts a session watcher (`fs.watch` per folder of the project), whose
 * changes go through the core's `analysisRefreshCoordinator`, which runs one
 * refresh at a time per mode and once more if changes arrived meanwhile. So
 * the IDE does not watch the folder itself. What it needs is to know when a
 * refresh finished (to tell the renderer) and to wait for the analysis to
 * catch up with the disk (to measure an agent's turn). Both read the
 * coordinator's view state, through this pure, host-free module.
 */

import type { SceneLoadState, SceneRefreshState } from '../../shared/api.ts';

export type { SceneUpdatedEvent } from '../../shared/api.ts';

/** The fields of the core's `AnalysisViewState` this module reads. */
export interface RefreshView {
    readonly mode: string;
    readonly status: string;
    readonly sourceRevision: number;
    readonly appliedRevision: Readonly<Partial<Record<string, number>>>;
    readonly modeRevision: Readonly<Partial<Record<string, number>>>;
}

/**
 * - `settled`: `data.json` reflects every change the core has seen;
 * - `pending`: a refresh is running or queued;
 * - `paused`: the scene shows another mode (dependency graph, history,
 *   evolution, the mode menu), where the core leaves `data.json` alone until
 *   the classic view comes back, so waiting would not help.
 */
export type RefreshState = SceneRefreshState;

/** `data.json` is the classic view's dataset, the coordinator's `single` mode. */
const DATA_MODE = 'single';

export function refreshState(view: RefreshView): RefreshState {
    if (view.mode !== DATA_MODE) {
        return 'paused';
    }
    if (view.status === 'error') {
        // A failed refresh keeps its changes pending and waits for the next one: nothing to wait for now.
        return 'settled';
    }
    const applied = view.appliedRevision[DATA_MODE] ?? 0;
    return applied >= view.sourceRevision && view.status !== 'updating' && view.status !== 'loading' ? 'settled' : 'pending';
}

/** The classic view's refresh count, which the core bumps once per finished refresh. */
export function dataRevision(view: RefreshView): number {
    return view.modeRevision[DATA_MODE] ?? 0;
}

/** How the IDE reaches one session's refresh state (the core in the app, a fake in the tests). */
export interface RefreshPort {
    view(): RefreshView;
    /** Calls `listener` on every state change; returns the function that stops it. */
    onChange(listener: () => void): () => void;
}

export type SettleResult = RefreshState | 'timeout';

/**
 * Resolves once the session is no longer `pending` (settled or paused), or
 * with `timeout` after `timeoutMs`. Never rejects.
 */
export function waitUntilSettled(port: RefreshPort, timeoutMs: number): Promise<SettleResult> {
    return new Promise((resolve) => {
        let done = false;
        let stop: () => void = () => undefined;
        let timer: NodeJS.Timeout | undefined;
        const finish = (result: SettleResult): void => {
            if (done) {
                return;
            }
            done = true;
            stop();
            if (timer) {
                clearTimeout(timer);
            }
            resolve(result);
        };
        const check = (): void => {
            const state = refreshState(port.view());
            if (state !== 'pending') {
                finish(state);
            }
        };
        stop = port.onChange(check);
        timer = setTimeout(() => finish('timeout'), timeoutMs);
        check();
    });
}

/**
 * Calls `onRefreshed(revision)` each time the classic view finishes a refresh
 * (its revision moves past the last one seen). Returns the function that stops it.
 */
export function followRefreshes(port: RefreshPort, onRefreshed: (revision: number) => void): () => void {
    let last = dataRevision(port.view());
    return port.onChange(() => {
        const revision = dataRevision(port.view());
        if (revision > last) {
            last = revision;
            onRefreshed(revision);
        }
    });
}

/** O10 (#512): what the scene header's freshness chip needs from the core's view state. */
export interface RefreshStatus {
    readonly revision: number;
    readonly refresh: RefreshState;
    readonly mode: string;
}

export function refreshStatus(view: RefreshView): RefreshStatus {
    return { revision: dataRevision(view), refresh: refreshState(view), mode: view.mode };
}

/**
 * O10 (#512): calls `onStatus` with the current status at once, then each
 * time its revision, refresh state or mode changes (the core reports every
 * change of its view state, most of which change none of these). Returns the
 * function that stops it.
 */
export function followRefreshStatus(port: RefreshPort, onStatus: (status: RefreshStatus, previous: RefreshStatus | null) => void): () => void {
    let last = refreshStatus(port.view());
    onStatus(last, null);
    return port.onChange(() => {
        const next = refreshStatus(port.view());
        if (next.revision !== last.revision || next.refresh !== last.refresh || next.mode !== last.mode) {
            const previous = last;
            last = next;
            onStatus(next, previous);
        }
    });
}

/**
 * O10 (#512): how loading a page ended. A Tauri webview reports only a
 * finished load (no failure), so a load that never finishes would leave the
 * caller waiting for ever: after `timeoutMs` it is `timeout`. Never rejects.
 */
export function loadWithin(load: Promise<unknown>, timeoutMs: number): Promise<SceneLoadState> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), timeoutMs);
        load.then(
            () => { clearTimeout(timer); resolve('loaded'); },
            () => { clearTimeout(timer); resolve('failed'); },
        );
    });
}
