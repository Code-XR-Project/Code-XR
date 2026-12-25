import { ANALYSIS_KIND_INFO, sceneKindLabel, type AnalysisKind } from '../shared/analysisKinds.ts';
import { SCENE_LOAD_TIMEOUT_MS, type EnterXrResult, type SceneInfo, type SceneLoadEvent, type SceneLoadState, type SceneShareState, type SceneShareStatus, type SceneUpdatedEvent } from '../shared/api.ts';
import { t, type MessageKey } from '../shared/i18n/i18n.ts';

/**
 * Pure state of the scene's header (#155): what ran, where it is served, and
 * whether it is shared through a Cloudflare tunnel. Kept free of the DOM so it
 * is unit-tested; `scenePanel.ts` draws it.
 */

/** What ran, as the header names it (#155, the table in `analysisKinds.ts`). */
export function analysisKindLabel(kind: AnalysisKind): string {
    return sceneKindLabel(kind);
}

/**
 * An address as the header shows it: the origin when the path is just `/`
 * (`http://127.0.0.1:3000`), the whole URL otherwise. Anything that does not
 * parse is shown as given.
 */
export function displayAddress(url: string): string {
    try {
        const parsed = new URL(url);
        return parsed.pathname === '/' && parsed.search === '' && parsed.hash === '' ? parsed.origin : parsed.href;
    } catch {
        return url;
    }
}

export interface ShareView {
    readonly status: SceneShareStatus;
    readonly publicUrl?: string | undefined;
    readonly error?: string | undefined;
    /** A request of this window is running: the buttons wait for it. */
    readonly busy: boolean;
}

export type ShareAction =
    /** A scene opened, with the state the main process reported. */
    | { readonly type: 'reset'; readonly share: SceneShareState }
    /** The person clicked Share. */
    | { readonly type: 'share' }
    /** The person clicked Stop sharing. */
    | { readonly type: 'stop' }
    /** The main process reported a state (an event, or the answer to a request). */
    | { readonly type: 'update'; readonly share: SceneShareState }
    /** A request was rejected. */
    | { readonly type: 'failed'; readonly message: string };

export const INITIAL_SHARE_VIEW: ShareView = { status: 'stopped', busy: false };

export function reduceShare(view: ShareView, action: ShareAction): ShareView {
    switch (action.type) {
        case 'reset':
        case 'update':
            return {
                status: action.share.status,
                publicUrl: action.share.status === 'shared' ? action.share.publicUrl : undefined,
                error: action.share.status === 'error' ? action.share.error : undefined,
                busy: action.share.status === 'starting',
            };
        case 'share':
            return view.busy ? view : { status: 'starting', busy: true };
        case 'stop':
            return view.busy ? view : { ...view, busy: true };
        case 'failed':
            return { status: 'error', error: action.message, busy: false };
    }
}

/** What the header's sharing controls show for a state. */
export interface ShareControls {
    readonly shareVisible: boolean;
    readonly shareLabel: string;
    readonly shareDisabled: boolean;
    readonly stopVisible: boolean;
    readonly stopDisabled: boolean;
    /** The public address row, while shared. */
    readonly publicUrl: string | null;
    readonly error: string | null;
}

export function shareControls(view: ShareView): ShareControls {
    const shared = view.status === 'shared' && typeof view.publicUrl === 'string';
    return {
        shareVisible: !shared,
        shareLabel: view.status === 'starting' ? 'Starting tunnel…' : 'Share through Cloudflare',
        shareDisabled: view.busy || view.status === 'starting',
        stopVisible: shared,
        stopDisabled: view.busy,
        publicUrl: shared ? view.publicUrl ?? null : null,
        error: view.status === 'error' ? view.error ?? 'The remote connection failed.' : null,
    };
}

/** #203: the header's file count, `1 file`, `870 files`; empty while unknown. */
export function analysedFilesLabel(count: number | undefined): string {
    if (count === undefined || !Number.isFinite(count) || count < 0) {
        return '';
    }
    return `${Math.round(count).toLocaleString('en')} ${count === 1 ? 'file' : 'files'}`;
}

/**
 * #19, #483: whether a scene's Enter XR button shows, and the note it starts
 * with. A LivePanel is a 2D page: nothing to enter. Where the IDE can never
 * enter XR (a system webview without WebXR) the button goes and the note says
 * which paths are left, so no button is dead.
 */
export function enterXrState(scene: Pick<SceneInfo, 'kind' | 'xrUnavailable'>): { readonly visible: boolean; readonly note: string } {
    // Kinds are `<target>-livepanel...`: the mode says it (the old `startsWith('livepanel')` never matched).
    if (ANALYSIS_KIND_INFO[scene.kind].mode === 'LivePanel') {
        return { visible: false, note: '' };
    }
    return scene.xrUnavailable ? { visible: false, note: scene.xrUnavailable } : { visible: true, note: '' };
}

/** What the note says after Enter XR answered. */
export function enterXrNote(result: EnterXrResult): string {
    return result.ok ? result.message ?? '' : result.message;
}

/**
 * O10 (#512): the scene header's freshness chip. Where the scene's analysis
 * stands against the disk, from the last `SceneUpdatedEvent`, in order of
 * what matters most: not following changes at all, showing another analysis
 * (the classic view's data waits), a refresh running, else when it last
 * caught up. Pure: `now` and `updatedAt` are milliseconds.
 */
export type SceneFreshness =
    | { readonly kind: 'not-following' }
    | { readonly kind: 'paused'; readonly mode: string }
    | { readonly kind: 'updating' }
    | { readonly kind: 'updated'; readonly seconds: number };

/** How often the chip's "Updated 12 s ago" is redrawn. */
export const SCENE_STATUS_TICK_MS = 15_000;

export function sceneFreshness(status: Pick<SceneUpdatedEvent, 'refresh' | 'mode' | 'following'>, updatedAt: number, now: number): SceneFreshness {
    if (!status.following) {
        return { kind: 'not-following' };
    }
    if (status.refresh === 'paused') {
        return { kind: 'paused', mode: status.mode };
    }
    if (status.refresh === 'pending') {
        return { kind: 'updating' };
    }
    return { kind: 'updated', seconds: Math.max(0, Math.floor((now - updatedAt) / 1000)) };
}

const MODE_NAME_KEYS: Readonly<Record<string, MessageKey>> = {
    'dependency-graph': 'scene.mode.dependencyGraph',
    'historical-compare': 'scene.mode.historicalCompare',
    'project-evolution': 'scene.mode.projectEvolution',
    'agent-flow': 'scene.mode.agentFlow',
    'drill-down': 'scene.mode.drillDown',
    forecast: 'scene.mode.forecast',
    selection: 'scene.mode.selection',
};

/** "dependency graph": what the scene shows instead of the classic view. */
export function sceneModeName(mode: string): string {
    const key = MODE_NAME_KEYS[mode];
    return key ? t(key) : t('scene.mode.other');
}

/** "12 s", "3 min", "2 h", "4 d". */
export function elapsedLabel(seconds: number): string {
    const whole = Math.max(0, Math.floor(seconds));
    if (whole < 60) {
        return t('scene.elapsed.seconds', { count: String(whole) });
    }
    if (whole < 3600) {
        return t('scene.elapsed.minutes', { count: String(Math.floor(whole / 60)) });
    }
    if (whole < 86_400) {
        return t('scene.elapsed.hours', { count: String(Math.floor(whole / 3600)) });
    }
    return t('scene.elapsed.days', { count: String(Math.floor(whole / 86_400)) });
}

/** "Updating…", "Updated 12 s ago", "Paused: dependency graph shown", "Not following changes". */
export function sceneStatusLabel(freshness: SceneFreshness): string {
    switch (freshness.kind) {
        case 'not-following':
            return t('scene.status.notFollowing');
        case 'paused':
            return t('scene.status.paused', { mode: sceneModeName(freshness.mode) });
        case 'updating':
            return t('scene.status.updating');
        case 'updated':
            return t('scene.status.updated', { elapsed: elapsedLabel(freshness.seconds) });
    }
}

/** The chip's tooltip: what the state means. */
export function sceneStatusTitle(freshness: SceneFreshness): string {
    switch (freshness.kind) {
        case 'not-following':
            return t('scene.status.notFollowingTitle');
        case 'paused':
            return t('scene.status.pausedTitle');
        case 'updating':
            return t('scene.status.updatingTitle');
        case 'updated':
            return t('scene.status.updatedTitle');
    }
}

/**
 * O10 (#512): the scene slot's placeholder while the page loads, and after it
 * failed. `loading` and `failed` keep the native view hidden, so the
 * placeholder (with Reload and Run again after a failure) is what the slot shows.
 */
export type SceneLoadView =
    | { readonly kind: 'loading' }
    | { readonly kind: 'loaded' }
    | { readonly kind: 'failed'; readonly state: 'failed' | 'timeout' };

export const SCENE_LOADING: SceneLoadView = { kind: 'loading' };

/** The renderer's own backstop, a little after the main process's timeout, should its answer never come. */
export const SCENE_PLACEHOLDER_TIMEOUT_MS = SCENE_LOAD_TIMEOUT_MS + 5_000;

export function sceneLoadView(state: SceneLoadState): SceneLoadView {
    return state === 'loaded' ? { kind: 'loaded' } : { kind: 'failed', state };
}

/**
 * The placeholder a scene starts with when the panel shows it. The main
 * process can report the load before the panel shows the scene (the panel
 * waits for the startup animation, and a local scene loads in well under a
 * second), so a load already reported for the same address wins over
 * `loading`; otherwise the panel would wait for an answer that came already
 * and reveal the scene only at its backstop timeout (#550).
 */
export function initialSceneLoad(sceneUrl: string, reported: SceneLoadEvent | null): SceneLoadView {
    return reported && reported.url === sceneUrl ? sceneLoadView(reported.state) : SCENE_LOADING;
}

/**
 * #576: the freshness a scene starts with when the panel shows it. Like its
 * load (#550), the main process reports the scene's refresh state as soon as
 * the scene is registered, which with the startup animation on is before the
 * panel shows it: a status already reported for the same address is kept, or
 * the chip stayed missing until the first change on disk.
 */
export function initialSceneStatus<T extends { readonly url: string }>(sceneUrl: string, reported: T | null): T | null {
    return reported && reported.url === sceneUrl ? reported : null;
}

/** #576: the chip is about a scene that is shown; a scene that failed to load says so in its slot and has no "Updated … ago". */
export function sceneStatusVisible(status: SceneUpdatedEvent | null, load: SceneLoadView): status is SceneUpdatedEvent {
    return status !== null && load.kind !== 'failed';
}

/** What the placeholder says; empty once loaded. */
export function scenePlaceholderText(view: SceneLoadView): string {
    switch (view.kind) {
        case 'loading':
            return t('scene.placeholder.loading');
        case 'loaded':
            return '';
        case 'failed':
            return view.state === 'timeout' ? t('scene.placeholder.timeout') : t('scene.placeholder.failed');
    }
}

/**
 * What the main process reported of the window's scene before the panel showed
 * it. Each analysis starts from nothing: a new one often gets the address of
 * the one before, whose load and refresh state say nothing about it (#1246).
 */
export class SceneReports {
    /** A scene was opened and has not been closed since: the panel may show it. */
    announced = false;
    load: SceneLoadEvent | null = null;
    status: SceneUpdatedEvent | null = null;

    opened(): void {
        this.announced = true;
        this.load = null;
        this.status = null;
    }

    closed(): void {
        this.announced = false;
    }
}
