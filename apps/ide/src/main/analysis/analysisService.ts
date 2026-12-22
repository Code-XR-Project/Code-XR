import { BrowserWindow, clipboard, webContents, type WebContents } from '../host/desktop.ts';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { AnalysisOrchestrator } from '@codexr/core/analysis/analysisOrchestrator';
import { AnalysisConfigurationStorage } from '@codexr/core/analysis/configuration/analysisConfigurationStorage';
import { analysisRefreshCoordinator } from '@codexr/core/analysis/refresh/analysisRefreshCoordinator';
import { closeActiveAnalysis } from '@codexr/core/analysis/session/activeAnalyses';
import { UnifiedSessionRegistry } from '@codexr/core/analysis/session/sessionRegistry';
import { SessionWatcherManager } from '@codexr/core/analysis/watchers/sessionWatcherManager';
import { CollaborationProfileManager } from '@codexr/core/collaboration/collaborationProfileManager';
import { getHost } from '@codexr/core/host/hostRegistry';
import { EXTENSION_MODE, type CoreContext } from '@codexr/core/host/hostPaths';
import type { HostDisposable } from '@codexr/core/host/codeXRHost';
import { setLaunchNotifier } from '@codexr/core/server/launchNotifier';
import { RemoteAccessManager } from '@codexr/core/remote-access/remoteAccessManager';
import { revealInScene, type RevealInSceneOptions } from '@codexr/core/server/analysis/sceneReveal';
import { highlightInScene, sceneHighlightUnsupportedMode, type SceneHighlightInput } from '@codexr/core/server/analysis/sceneHighlight';
import { activateSceneMode, sceneModesOf } from '@codexr/core/server/analysis/sceneModeControl';
import { drillDownInScenes } from '@codexr/core/server/analysis/sceneDrillDown';
import { placeSceneNote, showSceneNoteMarkers } from '@codexr/core/server/analysis/sceneNotes';
import { checkSceneRefactor, type CheckedRefactor } from '@codexr/core/server/analysis/handsRefactor';
import { SCENE_NOTE_MAX_NOTES, type SceneNoteInput } from '@codexr/core/agent-prompts/sceneNotes';
import { getActiveServerRegistry } from '@codexr/core/server/registry/activeServerRegistry';
import { ServerControl } from '@codexr/core/server/serverControl';
import { ServerSettingsManager } from '@codexr/core/server/serverSettingsManager';
import { ANALYSIS_KIND_INFO, orchestratorArgs, sceneViewName, type AnalysisKind, type OrchestratorArgs } from '../../shared/analysisKinds.ts';
import { finishedAnalysesOf } from './finishedAnalyses.ts';
import { AUTO_START_MODES, IPC_EVENTS, type AnalysisStartResult, type AutoStartMode, type EnterXrResult, type SceneAddress, type SceneInfo, type SceneFilesEvent, type SceneLoadEvent, type SceneLoadState, type SceneShareEvent, type SceneShareState, type SceneUpdatedEvent } from '../../shared/api.ts';
import type { SceneHighlightResult } from '../../shared/sceneHighlight.ts';
import { CODEXR_IPC_EVENTS, type SceneClosedEvent, type SceneModeEvent, type SceneModeResult, type SceneModes, type StopAllResult } from '../../shared/codexr.ts';
import { channelLog } from '../log.ts';
import type { PythonEnvironmentService } from '../python/pythonEnvironment.ts';
import { resolveAnalysisTarget } from './analysisTarget.ts';
import { readAnalysedFileCount, watchAnalysedFileCount } from './analysedFiles.ts';
import { readMetrics, type FileMetrics } from '../agents/tools/analysisQueries.ts';
import type { AnalysisSceneState } from '../agents/tools/analysisState.ts';
import { computeMetricDelta, freshnessOfSettle, type MetricDeltaReport } from './metricDelta.ts';
import { followRefreshStatus, waitUntilSettled, type RefreshPort, type RefreshStatus, type SettleResult } from './sceneRefresh.ts';
import { closeScene, enterSceneXr, sceneSupportsImmersiveXr, showScene } from './sceneView.ts';
import { ENTER_XR_IN_SCENE_MESSAGE, inIdeXrUnavailable, unsupportedXrMessage } from './sceneXrPolicy.ts';
import { sceneTargetToWorkspacePath } from './sceneEditorTarget.ts';
import type { SceneEditorTarget } from '../../shared/sceneBridge.ts';
import { localSceneOrigin, sceneTitle, targetName } from './sceneUrl.ts';
import { isQuickTunnelUrl, sameShareState, SerialQueue, startShareOnce, STOPPED, toSceneShareState } from './sceneShare.ts';

const log = channelLog('core');

/**
 * Runs the extension's analyses from the IDE (#16), through the same core
 * pipeline the extension uses (`AnalysisOrchestrator`), and shows the result
 * in the window that asked, beside the code.
 *
 * The core opens a finished launch through its `LaunchNotifier`; the IDE's
 * shows it in the scene view instead of a browser, which is why the IDE's
 * server settings use the core's `lateralPanel` open mode: the scene is
 * served over plain HTTP on loopback (a secure context, so WebXR still works),
 * with no self-signed certificate to accept.
 */
/** Where the IDE keeps the "analyse a folder when it opens" choice (#139). */
const AUTO_START_KEY = 'ide.analysis.autoStartOnOpen';
const DEFAULT_AUTO_START: AutoStartMode = 'xr-deep';
/**
 * #400: whether scenes may be shared beyond this computer ("Cross-network
 * connections" in the Code-XR view's Settings; on unless turned off). The
 * core's own `remoteAccess.enabled` cannot hold it: in the core it means
 * "share every new server", which the IDE keeps off and turns on only for
 * the duration of one share request (#155, startShareOnce).
 */
const SHARING_ALLOWED_KEY = 'ide.remoteAccess.allowed';

/** AF9: how long a turn's delta waits for the core's re-analysis to catch up with the disk. */
const DEFAULT_SETTLE_TIMEOUT_MS = 60_000;
/**
 * AF9: a change the core's own watcher is still hashing has updated its file
 * tracker but not yet queued its refresh; a short pause after our reconcile
 * lets that refresh be queued before "settled" is read.
 */
const RECONCILE_GRACE_MS = 250;

/** Why a scene could not be brought up to date with the disk. */
export type SceneSettleResult = SettleResult | 'no-scene' | 'not-following';

const NO_WORKSPACE: AnalysisStartResult = { ok: false, reason: 'no-workspace', message: 'Open a folder first.' };

/** A single file's analysis (XR, LivePanel or DOM) records its functions, not files. */
function isFileKind(kind: AnalysisKind): boolean {
    return ANALYSIS_KIND_INFO[kind].target === 'file';
}

/** The analysis a window is showing: its folder, and the core server that serves it. */
interface WindowScene {
    /** The window's open folder when the analysis ran. */
    readonly folder: string;
    readonly kind: AnalysisKind;
    /** What was analysed: the folder itself, one of its folders, or one file. */
    readonly target: string;
    readonly serverId: string;
    /** The core's analysis session behind the server (AF8), when the registry names it. */
    readonly sessionId: string | undefined;
    readonly url: string;
    /** The sharing state last sent to the window (#155), to send changes only. */
    share: SceneShareState;
    /** #16: stops following the analysis's file count. */
    unwatch: () => void;
    /** O10 (#512): sends the window the scene's refresh state again (following changes was turned on or off). */
    republish: () => void;
}

export class AnalysisService {
    private readonly context: CoreContext;
    private readonly ready: Promise<void>;
    /** The window whose request is launching, so its scene opens there. */
    private owner: BrowserWindow | null = null;
    private ownerFolder = '';
    private ownerKind: AnalysisKind = 'project-xr-deep';
    private ownerTarget = '';
    /** #155: analysis launches and share requests never overlap (see `startShareOnce`). */
    private readonly launches = new SerialQueue();
    /** Per window (by webContents id): the scene it last opened. */
    private readonly scenes = new Map<number, WindowScene>();
    private readonly python: PythonEnvironmentService;
    private readonly hooks: { sceneOpened?(contents: WebContents, folder: string): void };
    /** AF8: who hears that a window's scene was re-analysed after a change on disk. */
    private readonly updateListeners = new Set<(contents: WebContents, event: SceneUpdatedEvent) => void>();
    /** O22 (#524): who hears every change of a folder's scene state (opened, refresh state, closed). */
    private readonly stateListeners = new Set<(folder: string, state: AnalysisSceneState | null) => void>();

    constructor(python: PythonEnvironmentService, subscriptions: HostDisposable[], hooks: { sceneOpened?(contents: WebContents, folder: string): void } = {}) {
        this.python = python;
        this.hooks = hooks;
        const host = getHost();
        this.context = {
            extensionPath: host.paths.installRoot,
            extensionMode: host.paths.mode === 'development' ? EXTENSION_MODE.Development : EXTENSION_MODE.Production,
            globalStorageUri: { fsPath: host.paths.globalStorageDir },
            storageUri: undefined,
            globalState: host.globalState,
        };
        AnalysisConfigurationStorage.initialize(this.context);
        CollaborationProfileManager.initialize({ ...this.context, subscriptions });
        // #155: the core's Cloudflare quick tunnels. Disposed with `subscriptions`
        // when the app quits, which stops every tunnel (no orphan cloudflared).
        RemoteAccessManager.initialize({ ...this.context, subscriptions });
        subscriptions.push(getActiveServerRegistry().onRegistryChange((event) => {
            if (event.serverId && (event.type === 'serverUpdated' || event.type === 'serverRemoved')) {
                this.publishShare(event.serverId);
            }
            // #397: a server stopped from the Code-XR view (or anywhere else) takes its scene with it.
            if (event.serverId && event.type === 'serverRemoved') {
                this.forgetScenesOf(event.serverId);
            }
        }));
        ServerControl.initialize(this.context);
        setLaunchNotifier({
            warnHttpsOverriddenForPanel: () => { /* expected: the IDE serves its scenes over HTTP on loopback */ },
            notifyPortChanged: (requested, final) => {
                void host.notifier.notify('info', `Port ${requested} was busy, the analysis server uses ${final}.`);
            },
            handleAutoOpening: (_settings, serverUrl, _html, _mode, serverId) => this.open(serverUrl, serverId),
        });
        this.ready = this.prepareServerSettings();
    }

    private async prepareServerSettings(): Promise<void> {
        const settings = ServerSettingsManager.getInstance(this.context);
        await settings.ensureInitialized();
        const current = settings.getServerSettings();
        if (current.launch.openMode !== 'lateralPanel' || !current.launch.autoOpen) {
            await settings.updateServerSettings({ launch: { ...current.launch, openMode: 'lateralPanel', autoOpen: true } });
        }
        // #155: the core shares every new server on its own while cross-network
        // connections are enabled (its default). In the IDE a scene is shared
        // only from its header's button, so the setting stays off and is turned
        // on only for the duration of that request (startShareOnce).
        if (current.remoteAccess.enabled || !current.remoteAccess.enabledByDefaultApplied) {
            await this.setRemoteAccessEnabled(false);
        }
    }

    private async setRemoteAccessEnabled(enabled: boolean): Promise<void> {
        const settings = ServerSettingsManager.getInstance(this.context);
        const remoteAccess = settings.getServerSettings().remoteAccess;
        await settings.updateServerSettings({ remoteAccess: { ...remoteAccess, enabled, enabledByDefaultApplied: true } });
    }

    /** #400: whether sharing through Cloudflare is allowed (the Settings section's cross-network switch). */
    sharingAllowed(): boolean {
        return getHost().globalState.get<unknown>(SHARING_ALLOWED_KEY) !== false;
    }

    private assertSharingAllowed(): void {
        if (!this.sharingAllowed()) {
            throw new Error('Cross-network connections are off. Turn them on in the Code-XR view\'s Settings to share.');
        }
    }

    /** #400: turning cross-network connections off stops every share and revokes its remote sessions. */
    async setSharingAllowed(allowed: boolean): Promise<void> {
        await getHost().globalState.update(SHARING_ALLOWED_KEY, allowed);
        if (!allowed) {
            await RemoteAccessManager.getInstance()?.stopAll();
        }
    }

    /**
     * #400: the core's server settings back to their defaults, then the IDE's
     * own (#155: scenes beside the code, no automatic sharing), between
     * launches and shares so neither sees a half-reset state.
     */
    async resetServerSettings(): Promise<void> {
        await this.ready;
        await this.launches.run(async () => {
            await ServerSettingsManager.getInstance(this.context).resetSettings();
            await this.prepareServerSettings();
        });
    }

    /** Whether a folder is analysed as soon as it opens (#139). On unless the person turned it off. */
    autoStart(): AutoStartMode {
        const saved = getHost().globalState.get<unknown>(AUTO_START_KEY);
        return (AUTO_START_MODES as readonly unknown[]).includes(saved) ? saved as AutoStartMode : DEFAULT_AUTO_START;
    }

    async setAutoStart(mode: AutoStartMode): Promise<AutoStartMode> {
        await getHost().globalState.update(AUTO_START_KEY, mode);
        return mode;
    }

    /**
     * AF8: whether an open scene follows changes on disk (the core's
     * auto-analysis setting, shared with the extension; on by default). The
     * core reads it on every change, so turning it off takes effect at once;
     * turning it on reaches a scene launched while it was off only when that
     * scene is analysed again (the core starts no watcher for it).
     */
    async followsChanges(): Promise<boolean> {
        return AnalysisConfigurationStorage.getInstance(this.context).getAutoAnalysisEnabled();
    }

    async setFollowsChanges(enabled: boolean): Promise<boolean> {
        await AnalysisConfigurationStorage.getInstance(this.context).setAutoAnalysisEnabled(enabled);
        // O10 (#512): every scene header's freshness chip follows.
        for (const scene of this.scenes.values()) {
            scene.republish();
        }
        return enabled;
    }

    /**
     * O10 (#512): the scene placeholder's Reload: loads the window's scene
     * again, with a new sign-in link (the last one was single use), and tells
     * the window how it ended, as the first load does.
     */
    async reloadScene(win: BrowserWindow): Promise<SceneLoadState> {
        const scene = this.liveScene(win);
        return this.loadScene(win, scene.serverId, scene.url);
    }

    /** O10 (#512): the scene placeholder's Run again: the window's scene's analysis, same kind and target. */
    async rerunScene(win: BrowserWindow, folder: string | undefined): Promise<AnalysisStartResult> {
        const scene = this.scenes.get(win.webContents.id);
        if (!scene) {
            return { ok: false, reason: 'failed', message: 'This window shows no analysis to run again.' };
        }
        const root = folder ?? scene.folder;
        const relative = ANALYSIS_KIND_INFO[scene.kind].target === 'project' ? '' : path.relative(root, scene.target).split(path.sep).join('/');
        return this.analyse(win, folder, scene.kind, relative);
    }

    /** Loads a scene into the window's view and tells the window how it ended (O10, #512). */
    private async loadScene(win: BrowserWindow, serverId: string, serverUrl: string): Promise<SceneLoadState> {
        const contents = win.webContents;
        const state = await showScene(win, authenticatedSceneUrl(serverId, serverUrl));
        if (state !== 'loaded') {
            log.warn(`The scene at ${serverUrl} did not load (${state}).`);
        }
        if (!contents.isDestroyed() && this.scenes.get(contents.id)?.url === serverUrl) {
            contents.send(IPC_EVENTS.analysisSceneLoad, { url: serverUrl, state } satisfies SceneLoadEvent);
        }
        return state;
    }

    /**
     * AF8: `listener` hears each re-analysis of a window's scene that a change
     * on disk caused (the editor's save, a terminal, an agent). Returns the
     * function that stops it.
     */
    onSceneUpdated(listener: (contents: WebContents, event: SceneUpdatedEvent) => void): () => void {
        this.updateListeners.add(listener);
        return () => this.updateListeners.delete(listener);
    }

    /**
     * O22 (#524): `listener` hears each change of the scene state of a folder:
     * its scene opened, a refresh started or finished, following changes was
     * turned on or off (`state`), or its scene went (`null`). The agents' Code-XR
     * MCP server reads it from a file the IDE rewrites on each call.
     */
    onSceneState(listener: (folder: string, state: AnalysisSceneState | null) => void): () => void {
        this.stateListeners.add(listener);
        return () => this.stateListeners.delete(listener);
    }

    private emitSceneState(folder: string, state: AnalysisSceneState | null): void {
        if (!folder) {
            return;
        }
        for (const listener of this.stateListeners) {
            try {
                listener(folder, state);
            } catch (error) {
                log.warn(`A scene state listener failed: ${String(error)}`);
            }
        }
    }

    /**
     * AF9: brings the window's scene up to date with the disk: asks the core
     * to compare the folder with its last analysis now (not waiting for the
     * file watcher), then waits for the refresh it queued. Never throws.
     */
    async settleScene(contents: WebContents, timeoutMs = DEFAULT_SETTLE_TIMEOUT_MS): Promise<SceneSettleResult> {
        const scene = this.scenes.get(contents.id);
        if (!scene?.sessionId || !getActiveServerRegistry().getServer(scene.serverId)) {
            return 'no-scene';
        }
        const { sessionId } = scene;
        try {
            if (!await this.followsChanges()) {
                return 'not-following';
            }
            await SessionWatcherManager.reconcileSession(sessionId);
        } catch (error) {
            log.warn(`Could not reconcile the analysis of ${scene.target}: ${String(error)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, RECONCILE_GRACE_MS));
        return waitUntilSettled(refreshPort(sessionId), timeoutMs);
    }

    /**
     * AF9: the metric records of the window's project scene (one per analysed
     * file), or null without one. Taken at the start of an agent's turn, they
     * are the `before` of `turnMetricDelta`.
     */
    async sceneMetrics(contents: WebContents): Promise<FileMetrics[] | null> {
        const scene = this.scenes.get(contents.id);
        const dir = this.outputDirectory(contents);
        // A single file's analysis records its functions, not files, and a
        // folder's records are not relative to the window's folder: only a
        // project scene has a per-file delta.
        if (!scene || !dir || ANALYSIS_KIND_INFO[scene.kind].target !== 'project') {
            return null;
        }
        try {
            return await readMetrics(dir);
        } catch {
            return null;
        }
    }

    /**
     * AF9: what a turn did to the measurements: waits for the scene to catch
     * up with the disk, then compares its records with `before` (from
     * `sceneMetrics` at the turn's start). `changedPaths` are relative to the
     * window's folder (the folder a project scene analyses). O11 (#513): the
     * report's `freshness` says whether the wait ended on refreshed data.
     */
    async turnMetricDelta(
        contents: WebContents,
        before: readonly FileMetrics[] | null,
        changedPaths?: readonly string[] | null,
        options: { readonly timeoutMs?: number } = {},
    ): Promise<{ readonly settle: SceneSettleResult; readonly report: MetricDeltaReport }> {
        const settle = await this.settleScene(contents, options.timeoutMs);
        return { settle, report: computeMetricDelta(before, await this.sceneMetrics(contents), changedPaths, freshnessOfSettle(settle)) };
    }

    /**
     * #398: runs a kind of the catalogue on a workspace path (see
     * `resolveAnalysisTarget`), through the same core call as the extension's
     * commands. `auto` marks an analysis the person did not click for (#139,
     * a folder just opened): it reuses a scene that is still being served for
     * the same folder. It never asks first, whatever the project's size
     * (#203): the scene's header then says how many files the analysis took.
     */
    async analyse(win: BrowserWindow, folder: string | undefined, kind: AnalysisKind, relativePath: unknown, options: { auto?: boolean } = {}): Promise<AnalysisStartResult> {
        const refused = await this.refusal(folder);
        if (refused || !folder) {
            return refused ?? NO_WORKSPACE;
        }
        const target = await resolveAnalysisTarget(folder, kind, relativePath);
        if (!target.ok) {
            return { ok: false, reason: 'invalid-target', message: target.message };
        }
        const running = this.scenes.get(win.webContents.id);
        if (options.auto && ANALYSIS_KIND_INFO[kind].target === 'project' && running && running.target === folder && getActiveServerRegistry().getServer(running.serverId)) {
            this.setOwner(win, folder, running.kind, folder);
            await this.open(running.url, running.serverId);
            return { ok: true };
        }
        const args = orchestratorArgs(kind, target.absolute);
        return this.launch(win, folder, kind, target.absolute, async (context) => {
            await this.closeFinishedAnalyses(args);
            await AnalysisOrchestrator.orchestrateAnalysis(args.targetPath, args.mode, args.targetType, context, args.deep);
        });
    }

    /**
     * #576: a finished analysis of the same target makes the core refuse a new
     * run ("Analysis already complete"), so Run again and "Analyse this
     * project" with the old server still up never analysed. Asked for a fresh
     * analysis, the IDE closes the finished one first, as Active analyses does.
     */
    private async closeFinishedAnalyses(args: OrchestratorArgs): Promise<void> {
        for (const sessionId of finishedAnalysesOf(UnifiedSessionRegistry.getInstance(this.context).getAllSessions(), args)) {
            if (!await this.closeAnalysis(sessionId)) {
                log.warn(`Could not close the finished analysis ${sessionId} before running it again.`);
            }
        }
    }

    /** Why an analysis cannot start, or null: nothing is queued and nothing is downloaded from here. */
    private async refusal(folder: string | undefined): Promise<AnalysisStartResult | null> {
        if (!folder) {
            return NO_WORKSPACE;
        }
        const status = await this.python.status();
        return status.state === 'ready'
            ? null
            : { ok: false, reason: 'python-not-ready', message: 'Set up the Python environment first (Code-XR view).' };
    }

    private setOwner(win: BrowserWindow, folder: string, kind: AnalysisKind, target: string): void {
        this.owner = win;
        this.ownerFolder = folder;
        this.ownerKind = kind;
        this.ownerTarget = target;
    }

    private async launch(win: BrowserWindow, folder: string, kind: AnalysisKind, target: string, run: (context: CoreContext) => Promise<unknown>): Promise<AnalysisStartResult> {
        try {
            await this.ready;
            await this.launches.run(async () => {
                this.setOwner(win, folder, kind, target);
                await run(this.contextFor(folder));
            });
            return { ok: true };
        } catch (error) {
            log.error('Analysis failed to start', error);
            return { ok: false, reason: 'failed', message: error instanceof Error ? error.message : String(error) };
        }
    }

    /**
     * A window's folder changed (or the window went): the scene of the old
     * folder closes and its server stops, so a project left behind is not
     * served on.
     */
    async folderChanged(contents: WebContents, root: string | null): Promise<void> {
        const previous = this.scenes.get(contents.id);
        if (!previous || previous.folder === root) {
            return;
        }
        this.scenes.delete(contents.id);
        previous.unwatch();
        this.emitSceneState(previous.folder, null);
        const win = contents.isDestroyed() ? null : BrowserWindow.fromWebContents(contents);
        if (win && !win.isDestroyed()) {
            closeScene(win);
        }
        await this.stopTunnel(previous.serverId);
        if (getActiveServerRegistry().getServer(previous.serverId)) {
            await ServerControl.stopServer(previous.serverId, { silent: true }).catch((error: unknown) => log.warn(`Could not stop the analysis server of ${previous.folder}: ${String(error)}`));
        }
    }

    /**
     * Shares the calling window's scene through a Cloudflare quick tunnel
     * (#155). The renderer names no server: the scene is the one this window
     * shows. The core asks before downloading cloudflared, as in the extension.
     */
    async shareScene(win: BrowserWindow): Promise<SceneShareState> {
        const scene = this.liveScene(win);
        const { serverId } = scene;
        this.assertSharingAllowed();
        this.sendShare(win.webContents, scene, { status: 'starting' });
        const state = await this.shareServer(serverId);
        // The scene may have gone while cloudflared started (folder changed,
        // window closed): a tunnel to a server nobody shows is stopped at once.
        if (this.scenes.get(win.webContents.id)?.serverId !== serverId) {
            await this.stopTunnel(serverId);
            return STOPPED;
        }
        return state;
    }

    /**
     * #397: shares one running server through a Cloudflare quick tunnel (the
     * Code-XR view's Servers section), with the same one-request policy as a
     * scene's header (`startShareOnce`). The id comes from a snapshot the main
     * process made; a server that is gone is refused.
     */
    async shareServer(serverId: string): Promise<SceneShareState> {
        const manager = RemoteAccessManager.getInstance();
        if (!manager) {
            throw new Error('Remote access is not available.');
        }
        await this.ready;
        if (!getActiveServerRegistry().getServer(serverId)) {
            throw new Error('This server is no longer running.');
        }
        this.assertSharingAllowed();
        let state: SceneShareState;
        try {
            state = await this.launches.run(() => startShareOnce({
                setEnabled: (enabled) => this.setRemoteAccessEnabled(enabled),
                start: () => manager.startSharing(serverId),
            }));
        } catch (error) {
            this.publishShare(serverId);
            throw error;
        }
        // The server may have stopped while cloudflared started.
        if (!getActiveServerRegistry().getServer(serverId)) {
            await this.stopTunnel(serverId);
            return STOPPED;
        }
        this.publishShare(serverId);
        const advice = getActiveServerRegistry().getServer(serverId)?.remoteAccess?.linkAdvice;
        if (advice) {
            void getHost().notifier.notify('info', advice);
        }
        return state;
    }

    /** #397: stops sharing one server and revokes its remote sessions. */
    async stopSharingServer(serverId: string): Promise<void> {
        await this.stopTunnel(serverId);
        this.publishShare(serverId);
    }

    /** #397: opens a running server's scene in the system browser, signed in as the person (only ever a local Code-XR server). */
    async openServerInBrowser(serverId: string, openExternal: (url: string) => Promise<void>): Promise<void> {
        const server = getActiveServerRegistry().getServer(serverId);
        if (!server) {
            throw new Error('This server is no longer running.');
        }
        if (!localSceneOrigin(server.url)) {
            throw new Error('This server is not served locally.');
        }
        await openExternal(authenticatedSceneUrl(serverId, server.url));
    }

    /**
     * #397: stops one server (its tunnel first, as the extension does). A
     * window showing its scene closes it (`forgetScenesOf`, on the registry's
     * removal). False when it did not shut down cleanly or was already gone.
     */
    async stopServer(serverId: string): Promise<boolean> {
        await this.stopTunnel(serverId);
        if (!getActiveServerRegistry().getServer(serverId)) {
            return false;
        }
        const sessionId = this.sessionOf(serverId);
        const stopped = await ServerControl.stopServer(serverId, { silent: true });
        if (stopped && sessionId) {
            // Its analysis re-runs on saves no more (#399: as closing it from Active analyses does).
            await SessionWatcherManager.stopSession(sessionId);
        }
        return stopped;
    }

    /**
     * #399: closes an analysis session (the core's closeActiveAnalysis): its
     * server stops here, so its tunnel goes first and a window showing its
     * scene closes it.
     */
    async closeAnalysis(sessionId: string): Promise<boolean> {
        return closeActiveAnalysis(sessionId, (serverId) => this.stopServer(serverId));
    }

    /** #399: the analyses this window's scene offers, and the one it shows; null when it shows none. */
    async sceneModes(contents: WebContents): Promise<SceneModes | null> {
        const scene = this.scenes.get(contents.id);
        return scene ? sceneModesOf(scene.serverId) : null;
    }

    /**
     * #399: switches this window's scene to another analysis through the
     * room message its own Analyses menu sends (sceneModeControl.ts), so
     * every participant follows.
     */
    async switchSceneMode(contents: WebContents, mode: string): Promise<SceneModeResult> {
        const scene = this.scenes.get(contents.id);
        if (!scene) {
            return { ok: false, message: 'This window shows no running analysis.' };
        }
        return activateSceneMode(scene.serverId, mode);
    }

    /** #397: "Stop all": every tunnel, then every running server. */
    async stopAllServers(): Promise<StopAllResult> {
        await RemoteAccessManager.getInstance()?.stopAll();
        return ServerControl.stopAllServers();
    }

    /** The windows showing `serverId`'s scene close it: the server is gone. */
    private forgetScenesOf(serverId: string): void {
        for (const [id, scene] of [...this.scenes]) {
            if (scene.serverId !== serverId) {
                continue;
            }
            this.scenes.delete(id);
            scene.unwatch();
            this.emitSceneState(scene.folder, null);
            const contents = webContents.fromId(id);
            if (!contents || contents.isDestroyed()) {
                continue;
            }
            const win = BrowserWindow.fromWebContents(contents);
            if (win && !win.isDestroyed()) {
                closeScene(win);
            }
            contents.send(CODEXR_IPC_EVENTS.codexrSceneClosed, { url: scene.url } satisfies SceneClosedEvent);
        }
    }

    /** The static folder of the scene this window shows (epic #189, A10: read by agents' analysis tools), or null. */
    outputDirectory(contents: WebContents): string | null {
        const scene = this.scenes.get(contents.id);
        const htmlFile = scene ? getActiveServerRegistry().getServer(scene.serverId)?.htmlFile : undefined;
        return htmlFile ? path.dirname(htmlFile) : null;
    }

    async stopSharingScene(win: BrowserWindow): Promise<SceneShareState> {
        const scene = this.scenes.get(win.webContents.id);
        if (scene) {
            await this.stopSharingServer(scene.serverId);
        }
        return STOPPED;
    }

    /**
     * #178: marks a file of the open folder in this window's scene (the same
     * core call as the extension's "Reveal in XR Scene"). False when the
     * window shows no scene, or its analysis does not hold the file.
     */
    revealInScene(contents: WebContents, absolutePath: string, options: RevealInSceneOptions = {}): boolean {
        const scene = this.scenes.get(contents.id);
        // #641: `mode: 'forecast'` (the risk lens' "Show in XR") switches the scene to the Code Forecast first.
        return scene !== undefined && revealInScene(absolutePath, [scene.serverId], options) > 0;
    }

    /**
     * #541 (O38): outlines an agent turn's files in this window's scene (the
     * same core call the extension can make). Refused, with the reason, when
     * the window shows no scene or one without a city (a LivePanel, the DOM,
     * or an analysis other than the classic one or Agent Flow).
     */
    async highlightInScene(contents: WebContents, files: readonly SceneHighlightInput[]): Promise<SceneHighlightResult> {
        const scene = this.scenes.get(contents.id);
        if (!scene) {
            return { ok: false, reason: 'no-scene' };
        }
        if (ANALYSIS_KIND_INFO[scene.kind].mode !== 'XR') {
            return { ok: false, reason: 'unsupported' };
        }
        const modes = await sceneModesOf(scene.serverId).catch(() => null);
        if (sceneHighlightUnsupportedMode(modes?.active) !== null) {
            return { ok: false, reason: 'unsupported' };
        }
        if (files.length === 0 || highlightInScene(files, [scene.serverId]) === 0) {
            return { ok: false, reason: 'no-match' };
        }
        return { ok: true };
    }

    /** #541: clears the outlines; a window without a scene has none. */
    clearSceneHighlight(contents: WebContents): void {
        const scene = this.scenes.get(contents.id);
        if (scene) {
            highlightInScene(null, [scene.serverId]);
        }
    }

    /**
     * #339: switches this window's scene to the analysis of a file or folder,
     * in place (drill-down, #333; the same core call as the extension's
     * "Analyze in XR Scene"). False when the window shows no scene, or the
     * path is outside what its scene can explore.
     */
    analyzeInScene(contents: WebContents, absolutePath: string): boolean {
        const scene = this.scenes.get(contents.id);
        return scene !== undefined && drillDownInScenes(absolutePath, [scene.serverId]) > 0;
    }

    /** Copies an address of the calling window's scene: its local URL, or the tunnel's invitation link. */
    copySceneAddress(win: BrowserWindow, which: SceneAddress): void {
        const scene = this.liveScene(win);
        if (which === 'local') {
            clipboard.writeText(scene.url);
            return;
        }
        const invitation = getActiveServerRegistry().getServer(scene.serverId)?.remoteAccess?.invitationUrl;
        if (!isQuickTunnelUrl(invitation)) {
            throw new Error('This scene is not shared.');
        }
        clipboard.writeText(invitation);
    }

    /**
     * #19: enters the window's scene in XR on a headset tethered to this
     * computer. Without one (the webview sees no XR runtime), says what to do
     * instead rather than failing silently.
     */
    async enterXr(win: BrowserWindow): Promise<EnterXrResult> {
        const scene = this.liveScene(win);
        if (ANALYSIS_KIND_INFO[scene.kind].mode === 'LivePanel') {
            return { ok: false, reason: 'failed', message: 'A LivePanel is a 2D page: analyse in XR to enter a scene.' };
        }
        if (!await sceneSupportsImmersiveXr(win)) {
            return { ok: false, reason: 'unsupported', message: unsupportedXrMessage(process.platform) };
        }
        try {
            await enterSceneXr(win);
            return { ok: true, message: ENTER_XR_IN_SCENE_MESSAGE };
        } catch (error) {
            log.error('Entering XR failed', error);
            return { ok: false, reason: 'failed', message: error instanceof Error ? error.message : String(error) };
        }
    }

    /** #19: the scene's local address in the system browser (only ever a local Code-XR server). */
    async openSceneInBrowser(win: BrowserWindow, openExternal: (url: string) => Promise<void>): Promise<void> {
        const scene = this.liveScene(win);
        if (!localSceneOrigin(scene.url)) {
            throw new Error('This scene is not served locally.');
        }
        await openExternal(authenticatedSceneUrl(scene.serverId, scene.url));
    }

    /** #19: the invitation link a standalone headset opens, or null while the scene is not shared. */
    headsetLink(win: BrowserWindow): string | null {
        const scene = this.liveScene(win);
        const invitation = getActiveServerRegistry().getServer(scene.serverId)?.remoteAccess?.invitationUrl;
        return isQuickTunnelUrl(invitation) ? invitation : null;
    }

    /**
     * The scene asked to open a file in the editor (#16): resolved against
     * the folder the scene analysed, and only a file inside the window's open
     * folder is opened. Returns the workspace path to open, or null.
     */
    openFromScene(win: BrowserWindow, workspaceRoot: string | undefined, target: SceneEditorTarget): { readonly path: string; readonly line?: number | undefined } | null {
        const scene = this.scenes.get(win.webContents.id);
        if (!scene || !workspaceRoot) {
            return null;
        }
        const analysedFolder = isFileKind(scene.kind) ? path.dirname(scene.target) : scene.target;
        const relative = sceneTargetToWorkspacePath(workspaceRoot, analysedFolder, target.path);
        if (!relative) {
            log.warn(`Scene asked to open a path outside the folder: ${target.path}`);
            return null;
        }
        return target.line === undefined ? { path: relative } : { path: relative, line: target.line };
    }

    /**
     * #591: where a note the window's scene added belongs: the same check as the
     * extension's (core sceneNotes.ts: an existing file or folder of the right
     * kind inside the analysed folder and the open folder), with its path made
     * workspace-relative. Null when the window shows no scene or the node is not one.
     */
    placeSceneNote(win: BrowserWindow, workspaceRoot: string | undefined, input: SceneNoteInput): SceneNoteInput | null {
        const scene = this.scenes.get(win.webContents.id);
        if (!scene || !workspaceRoot) {
            return null;
        }
        const analysedFolder = isFileKind(scene.kind) ? path.dirname(scene.target) : scene.target;
        const place = placeSceneNote(analysedFolder, [workspaceRoot], input.kind, input.path);
        if (!place) {
            log.warn(`Scene note refused: ${input.kind} ${input.path} is not in the folder.`);
            return null;
        }
        return { ...input, path: place.workspacePath };
    }

    /**
     * #1021 (HR6): a refactor proposal the window's scene sent: the same checks
     * and preview as the extension's (core handsRefactor.ts: both files inside
     * the analysed folder and the open folder, the function still where the
     * scene drew it, same language), with workspace-relative paths. Refused
     * when the window shows no scene.
     */
    async checkSceneRefactor(win: BrowserWindow, workspaceRoot: string | undefined, value: unknown): Promise<CheckedRefactor> {
        const scene = this.scenes.get(win.webContents.id);
        if (!scene || !workspaceRoot) {
            return { ok: false, reason: 'outside-project' };
        }
        const analysedFolder = isFileKind(scene.kind) ? path.dirname(scene.target) : scene.target;
        const checked = await checkSceneRefactor(true, value, analysedFolder, [workspaceRoot]);
        if (!checked.ok) {
            log.warn(`Scene refactor refused: ${checked.reason}.`);
        }
        return checked;
    }

    /** #591: marks the noted files (workspace paths) in the window's scene; an empty list clears them. */
    setSceneNoteMarkers(win: BrowserWindow, workspaceRoot: string | undefined, paths: unknown): void {
        const scene = this.scenes.get(win.webContents.id);
        if (!scene || !workspaceRoot || !Array.isArray(paths)) {
            return;
        }
        const files = paths
            .filter((entry): entry is string => typeof entry === 'string' && entry !== '' && entry.length <= 4096 && !entry.includes('\0'))
            .slice(0, SCENE_NOTE_MAX_NOTES)
            .map((entry) => path.resolve(workspaceRoot, entry))
            .filter((file) => {
                const relative = path.relative(path.resolve(workspaceRoot), file);
                return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
            });
        showSceneNoteMarkers(files, [scene.serverId]);
    }

    /** The scene's close button: the view goes and so does any tunnel; the local server keeps running, as in the extension. */
    async closeScene(win: BrowserWindow): Promise<void> {
        closeScene(win);
        const scene = this.scenes.get(win.webContents.id);
        if (scene) {
            await this.stopTunnel(scene.serverId);
        }
    }

    /** The core's analysis session a server serves: named in its registration, else found by server id. */
    private sessionOf(serverId: string): string | undefined {
        const named = getActiveServerRegistry().getServer(serverId)?.metadata?.sessionId;
        if (typeof named === 'string' && named) {
            return named;
        }
        return UnifiedSessionRegistry.getInstance(this.context).getAllSessions().find((session) => session.serverId === serverId)?.id;
    }

    private liveScene(win: BrowserWindow): WindowScene {
        const scene = this.scenes.get(win.webContents.id);
        if (!scene || !getActiveServerRegistry().getServer(scene.serverId)) {
            throw new Error('This window shows no running analysis.');
        }
        return scene;
    }

    private async stopTunnel(serverId: string): Promise<void> {
        await RemoteAccessManager.getInstance()?.stopSharing(serverId, false)
            .catch((error: unknown) => log.warn(`Could not stop sharing ${serverId}: ${String(error)}`));
    }

    /** Sends each window showing this server's scene its new sharing state, when it changed. */
    private publishShare(serverId: string): void {
        const share = toSceneShareState(getActiveServerRegistry().getServer(serverId)?.remoteAccess);
        for (const [id, scene] of this.scenes) {
            const contents = webContents.fromId(id);
            if (scene.serverId === serverId && contents && !contents.isDestroyed() && !sameShareState(scene.share, share)) {
                this.sendShare(contents, scene, share);
            }
        }
    }

    private sendShare(contents: WebContents, scene: WindowScene, share: SceneShareState): void {
        scene.share = share;
        contents.send(IPC_EVENTS.analysisSceneShareChanged, { url: scene.url, share } satisfies SceneShareEvent);
    }

    /**
     * The core keeps each analysis's files in the workspace storage, which VS
     * Code gives per workspace. The IDE's is a folder per project under its
     * own storage, named by a hash of the project's path.
     */
    private contextFor(folder: string): CoreContext {
        const id = createHash('sha256').update(path.resolve(folder)).digest('hex').slice(0, 16);
        return { ...this.context, storageUri: { fsPath: path.join(this.context.globalStorageUri.fsPath, 'workspaces', id) } };
    }

    private async open(serverUrl: string, serverId: string): Promise<void> {
        const win = this.owner && !this.owner.isDestroyed()
            ? this.owner
            : BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        if (!win) {
            return;
        }
        const previous = this.scenes.get(win.webContents.id);
        previous?.unwatch();
        const server = getActiveServerRegistry().getServer(serverId);
        const share = toSceneShareState(server?.remoteAccess);
        // A single file's analysis records its functions, not files: its count is 1 and never changes.
        const single = isFileKind(this.ownerKind);
        const files = single ? 1 : await readAnalysedFileCount(server?.htmlFile);
        const contents = win.webContents;
        const unwatchCount = watchAnalysedFileCount(single ? undefined : server?.htmlFile, files, (count) => {
            if (!contents.isDestroyed()) {
                contents.send(IPC_EVENTS.analysisSceneFilesChanged, { url: serverUrl, files: count } satisfies SceneFilesEvent);
            }
        });
        const sessionId = this.sessionOf(serverId);
        const folder = this.ownerFolder;
        // O22 (#524): only a project scene's records are relative to the folder (see `sceneMetrics`).
        const projectScene = ANALYSIS_KIND_INFO[this.ownerKind].target === 'project';
        // AF8, O10 (#512): the scene's refresh state for the window's header,
        // and each finished re-analysis for whoever listens.
        let lastFiles = files;
        let lastStatus: RefreshStatus | null = null;
        // Reads are async: only the newest status reaches the window, never an older one after it.
        let published = 0;
        const publish = (status: RefreshStatus, refreshed: boolean): void => {
            const order = ++published;
            void (async () => {
                if (refreshed) {
                    lastFiles = await readAnalysedFileCount(single ? undefined : server?.htmlFile) ?? lastFiles;
                }
                const following = await this.followsChanges().catch(() => true);
                if (contents.isDestroyed() || this.scenes.get(contents.id)?.url !== serverUrl) {
                    return;
                }
                const event: SceneUpdatedEvent = { url: serverUrl, revision: status.revision, files: lastFiles, refresh: status.refresh, mode: status.mode, following };
                if (order === published) {
                    contents.send(IPC_EVENTS.analysisSceneUpdated, event);
                    this.emitSceneState(folder, projectScene ? { analysisDir: this.outputDirectory(contents), refreshState: status.refresh, revision: status.revision, following } : null);
                }
                if (refreshed) {
                    for (const listener of this.updateListeners) {
                        listener(contents, event);
                    }
                }
            })().catch((error: unknown) => log.warn(`Could not report the scene's refresh: ${String(error)}`));
        };
        const unfollow = sessionId
            ? followRefreshStatus(refreshPort(sessionId), (status, previous) => {
                lastStatus = status;
                // The first call is the state at opening: the window hears it once the scene is registered (below).
                if (previous) {
                    publish(status, status.revision > previous.revision);
                }
            })
            : () => undefined;
        const republish = (): void => {
            if (lastStatus) {
                publish(lastStatus, false);
            }
        };
        // #399: the scene's analysis changed (the IDE, the scene's own menu, a guest): the Scene section follows.
        let shownMode = sessionId ? analysisRefreshCoordinator.getViewState(sessionId)?.mode : undefined;
        const unfollowMode = sessionId
            ? analysisRefreshCoordinator.onStateChanged(sessionId, (state) => {
                if (state.mode !== shownMode && !contents.isDestroyed()) {
                    shownMode = state.mode;
                    contents.send(CODEXR_IPC_EVENTS.codexrSceneModeChanged, { url: serverUrl, active: state.mode } satisfies SceneModeEvent);
                }
            })
            : () => undefined;
        const unwatch = (): void => {
            unwatchCount();
            unfollow();
            unfollowMode();
        };
        win.once('closed', unwatch);
        this.scenes.set(win.webContents.id, { folder: this.ownerFolder, kind: this.ownerKind, target: this.ownerTarget, serverId, sessionId, url: serverUrl, share, unwatch, republish });
        if (previous && previous.serverId !== serverId) {
            // A new analysis replaces the window's scene; its old server (and tunnel) has nothing left to show.
            void this.stopTunnel(previous.serverId);
            if (getActiveServerRegistry().getServer(previous.serverId)) {
                void ServerControl.stopServer(previous.serverId, { silent: true }).catch(() => undefined);
            }
        }
        const scene: SceneInfo = {
            url: serverUrl,
            title: sceneTitle(this.ownerTarget, sceneViewName(this.ownerKind)),
            kind: this.ownerKind,
            target: targetName(this.ownerTarget),
            targetPath: this.ownerTarget,
            files,
            share,
            xrUnavailable: inIdeXrUnavailable(process.platform) ?? undefined,
        };
        win.webContents.send(IPC_EVENTS.analysisSceneOpened, scene);
        // #173: the Problems panel measures the functions of the folder the scene shows.
        if (this.ownerFolder && !isFileKind(this.ownerKind)) {
            this.hooks.sceneOpened?.(win.webContents, this.ownerFolder);
        }
        republish();
        if (!lastStatus) {
            // O22 (#524): a scene the core reports no refresh state for is still an analysis to read.
            this.emitSceneState(folder, projectScene ? { analysisDir: this.outputDirectory(contents), refreshState: 'settled', revision: 0, following: await this.followsChanges().catch(() => true) } : null);
        }
        await this.loadScene(win, serverId, serverUrl);
    }
}

/**
 * The scene's address with a one-time token that signs the person in as
 * themselves (their Code-XR name and colour), the way the extension opens
 * it. The raw address joined the room under a random name (COLLAB-IDE-3).
 * The token is single use, so a new one is made for each opening.
 */
function authenticatedSceneUrl(serverId: string, url: string): string {
    const instance = getActiveServerRegistry().getServer(serverId)?.serverInstance;
    try {
        return typeof instance?.createAuthenticatedBrowserUrl === 'function'
            ? instance.createAuthenticatedBrowserUrl(url)
            : url;
    } catch (error) {
        log.warn(`Scene sign-in link failed, opening the plain address: ${String(error)}`);
        return url;
    }
}

/** The core's refresh state of one analysis session, as `sceneRefresh.ts` reads it. */
function refreshPort(sessionId: string): RefreshPort {
    return {
        view: () => analysisRefreshCoordinator.getViewState(sessionId),
        onChange: (listener) => analysisRefreshCoordinator.onStateChanged(sessionId, () => listener()),
    };
}
