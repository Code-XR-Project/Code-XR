import * as fs from 'node:fs';
import * as path from 'node:path';
import { AgentActionError, type AgentActions, type AgentFlowFollowInfo, type AnalyzeRequest, type FocusFileOptions, type OpenSceneRequest, type PointInfo, type SceneInfo, type StopInfo } from '@codexr/core/agent-context/agentActions';
import { agentOfClient, type FollowContext } from '@codexr/core/agent-flow/agentFlowFollow';
import { replayAgentFlowInScenes } from '@codexr/core/agent-flow/agentFlowService';
import { agentTraceSourcesWith } from '@codexr/core/agent-flow/agentTraceSources';
import { readMetrics, type FileMetrics } from '@codexr/core/agent-context/analysisFiles';
import { NO_SCENE_STATE, writeLiveState } from '@codexr/core/agent-context/analysisState';
import { AnalysisOrchestrator } from '@codexr/core/analysis/analysisOrchestrator';
import { AnalysisConfigurationStorage } from '@codexr/core/analysis/configuration/analysisConfigurationStorage';
import { ExecutePython } from '@codexr/core/analysis/python/executePython';
import { closeActiveAnalysis } from '@codexr/core/analysis/session/activeAnalyses';
import type { UnifiedAnalysisSession } from '@codexr/core/analysis/session/analysisSession';
import { UnifiedSessionRegistry } from '@codexr/core/analysis/session/sessionRegistry';
import { initializeSettingsAccessors } from '@codexr/core/charts/settings/settingsAccessors';
import { CollaborationProfileManager } from '@codexr/core/collaboration/collaborationProfileManager';
import type { CloudflaredDownload } from '@codexr/core/remote-access/cloudflaredBinaryManager';
import { contextFromHost, type CoreContext } from '@codexr/core/host/hostPaths';
import { initializeHost } from '@codexr/core/host/hostRegistry';
import { measureFileVersions } from '@codexr/core/metrics/fileVersionMeasure';
import type { FileVersionDelta } from '@codexr/core/metrics/fileVersionMetrics';
import { parseFunctionMetrics, type FunctionMetric } from '@codexr/core/metrics/functionMetrics';
import { PythonEnvStorage } from '@codexr/core/python-env/pythonEnvStorage';
import { NEEDED_PYTHON } from '@codexr/core/python-env/pythonPackageManifest';
import { VenvManager } from '@codexr/core/python-env/venvManager';
import { PAGE_JOIN_RETRIES_MS, measureAgain, refreshInPlace, showInPages } from '@codexr/core/server/analysis/openScene';
import { revealInScene, scenePathOf, sceneViewerCount } from '@codexr/core/server/analysis/sceneReveal';
import { RemoteAccessManager } from '@codexr/core/remote-access/remoteAccessManager';
import { isLoopbackAddress } from '@codexr/core/server/analysis/editorNavigation';
import type { LanLink } from '@codexr/core/server/lanLinks';
import { setLaunchNotifier } from '@codexr/core/server/launchNotifier';
import { getActiveServerRegistry } from '@codexr/core/server/registry/activeServerRegistry';
import { setServerBindHost } from '@codexr/core/server/serverBindHost';
import { ServerControl } from '@codexr/core/server/serverControl';
import { prepareHeadlessSettings } from '@codexr/core/server/headlessSettings';
import { attachLogTarget, setVerboseLogging } from '@codexr/platform/logging/sink';
import type { HeadlessHost } from '../host/headlessHost';
import type { ProjectPaths } from '../host/kitPaths';
import { applyToCore, readStoredSettings, storeSettings } from '../settings/applySettings';
import { DEFAULT_KIT_SETTINGS, differing, launchFingerprint, sameSettings, type KitSettings } from '../settings/kitSettings';
import { readLastTurn, type LastTurn } from '@codexr/core/server/analysis/lastTurn';
import { exportSession } from './sceneExport';
import { SceneShare, type ShareNews, type ShareStatus } from './sceneShare';
import { Leftovers, appendToLog } from './leftovers';
import { TurnSnapshots } from './turnSnapshots';
import { ChatFollower } from './chatFollower';
import { HeadsetAccess } from './headsetAccess';
import { ProjectScene, findScene, type SceneRecord } from './projectScene';
import type { SceneLinkAnswer, SceneLinkRequest } from './sceneLink';
import { stopSceneProcess } from './sceneStop';

/**
 * The Agent Kit's analysis runtime (#1102/#1103): the `AgentActions` of the
 * shared MCP action tools, implemented headlessly over the same core calls
 * the extension and the IDE make (`AnalysisOrchestrator`, the scene servers,
 * the Python environment). One per process; the scene it serves lives as long
 * as the process (the terminal command, or the agent's MCP server).
 *
 * Scenes are served over plain HTTP on 127.0.0.1 (a secure context, so the
 * desktop WebXR emulators still work) unless LAN access is asked for
 * explicitly (`--lan`), which binds every interface and asks for no key, unlike
 * the link that `/code-xr share` and the extension give (lanLinks.ts).
 */

export interface KitRuntimeOptions {
    readonly root: string;
    readonly host: HeadlessHost;
    readonly paths: ProjectPaths;
    /** Serve on every interface (headsets on the network); default false: this computer only. */
    readonly lan?: boolean;
    readonly verbose?: boolean;
    /** How long an analysis may take before the call gives up (ms). */
    readonly launchTimeoutMs?: number;
    /**
     * Who is asking, for Agent Flow's "follow the current session" (#1124):
     * the MCP client's name and the session id the environment names. Read at
     * the moment of the call (the client introduces itself after start-up).
     */
    readonly followContext?: () => FollowContext;
    /** How long to wait for the scene's Agent Flow to come up (ms). */
    readonly agentFlowTimeoutMs?: number;
    /** How often followWhenStarted looks for the chat (ms). */
    readonly chatPollMs?: number;
    /** The person's settings (#1154); null leaves the core's own as they are. */
    readonly settings?: KitSettings | null;
    /** A scene only to save it (`codexr export`): the one that the project has open stays the one that the others know. */
    readonly unlisted?: boolean;
}

interface RunningScene extends SceneRecord {
    readonly request: AnalyzeRequest;
    /** The core's analysis session, for refreshing and exporting it. */
    readonly sessionId: string | null;
    /** The settings it was made with, of those that need a new one to be seen. */
    readonly madeWith: string;
}

/** What `/code-xr status` tells (#1148). */
export interface RuntimeStatus {
    readonly pythonReady: boolean;
    /** The project's scene, served by this process or (`servedHere: false`) by another one. */
    readonly scene: SceneRecord | null;
    readonly servedHere: boolean;
    /** Pages showing it now; null when another process serves it. */
    readonly viewers: number | null;
    readonly agentFlow: AgentFlowFollowInfo | null;
    /** The scene's link for the local network, when it is open to it (`/code-xr`, `/code-xr share on`). */
    readonly headset: LanLink | null;
    /** The scene's link for other networks (`/code-xr share internet on`). */
    readonly share: ShareStatus | null;
}

/** A chat's last turn with what it did to each file (#1148). */
export interface MeasuredTurn {
    readonly turn: LastTurn;
    readonly deltas: readonly FileVersionDelta[];
}

/** Where a command that acts on the scene's pages was seen. */
export interface ShownInPages {
    readonly opened: boolean;
    /** Pages that were showing the scene. */
    readonly viewers: number;
    /** Some of them are on another device, whose view these commands never move. */
    readonly elsewhere: boolean;
}

/** Resolves an agent's path argument against the project; refuses what does not exist. */
export function resolveTarget(root: string, value: string | null, kind: 'directory' | 'file'): string {
    const absolute = value ? path.resolve(root, value) : path.resolve(root);
    let stat: fs.Stats;
    try {
        stat = fs.statSync(absolute);
    } catch {
        throw new AgentActionError(`${value ?? root} does not exist.`);
    }
    if (kind === 'directory' && !stat.isDirectory()) {
        throw new AgentActionError(`${value} is not a folder. analyze_project measures a folder; use focus_file to show one file.`);
    }
    if (kind === 'file' && !stat.isFile()) {
        throw new AgentActionError(`${value} is not a file.`);
    }
    return absolute;
}

/** How many files an analysis' data.json lists, or null when it cannot be read. */
export function countAnalysedFiles(analysisDir: string | null): number | null {
    if (!analysisDir) {
        return null;
    }
    try {
        const rows: unknown = JSON.parse(fs.readFileSync(path.join(analysisDir, 'data.json'), 'utf8'));
        return Array.isArray(rows) ? rows.length : null;
    } catch {
        return null;
    }
}

let coreInitialized = false;

export class KitRuntime implements AgentActions {
    private readonly options: KitRuntimeOptions;
    private readonly context: CoreContext & { subscriptions: { dispose(): unknown }[] };
    private readonly ready: Promise<void>;
    private scene: RunningScene | null = null;
    /** Which chat the scene follows in Agent Flow. */
    private readonly chats: ChatFollower;
    private ownerSessionId: string | null = null;
    /** The chats that ended with `/clear` or `/resume`, when, and the one each window went on with. */
    private readonly wentOn = new Map<string, { readonly to: string; readonly at: number }>();
    private lastSession: string | null = null;
    private revision = 0;
    private pendingLaunch: ((launch: { url: string; serverId: string }) => void) | null = null;
    private readonly turns: TurnSnapshots;
    private readonly leftovers: Leftovers;
    private readonly sharing = new SceneShare();
    private settings: KitSettings;
    /** The last ones asked for: they may wait for an analysis to be applied. */
    private wantedSettings: KitSettings;
    /** The stored ones as this process last read or wrote them, null until it did (#1470). */
    private storedSettings: KitSettings | null = null;
    private readonly headset = new HeadsetAccess();
    /** How many times the person closed the internet link: one still waiting for its turn then does not open. */
    private shareStops = 0;
    /** The project's scene as its other chats see it (#1188). */
    private readonly project: ProjectScene;
    /** One analysis at a time: a second call waits for the first. */
    private queue: Promise<unknown> = Promise.resolve();

    public constructor(options: KitRuntimeOptions) {
        this.options = options;
        this.settings = options.settings ?? DEFAULT_KIT_SETTINGS;
        this.wantedSettings = this.settings;
        this.project = new ProjectScene(options.paths.sceneFile, () => this.scene !== null);
        this.chats = new ChatFollower({
            target: () => this.scene?.target ?? null,
            context: () => options.followContext?.() ?? {},
            onOwnChat: async (sessionId, since) => {
                // The session asked for by id is the one that started this scene, unless another chat asks.
                if (!this.project.answeringOther) {
                    this.ownerSessionId = this.chatNow(sessionId, since);
                    await this.publish();
                }
            },
            sceneTimeoutMs: options.agentFlowTimeoutMs,
            pollMs: options.chatPollMs,
        });
        this.leftovers = new Leftovers(options.paths.workspaceStorageDir, options.paths.sceneFile);
        this.turns = new TurnSnapshots(options.root, options.paths.turnsDir);
        this.context = { ...contextFromHost(options.host), subscriptions: [] };
        this.ready = this.initialize();
        // Who waits for it is told why; without this, a full disk would end the process at once.
        this.ready.catch(() => undefined);
    }

    private async initialize(): Promise<void> {
        if (coreInitialized) {
            throw new Error('One KitRuntime per process: the core keeps process-wide state.');
        }
        coreInitialized = true;
        fs.mkdirSync(path.dirname(this.options.paths.stateFile), { recursive: true });
        const logFile = path.join(this.options.paths.workspaceStorageDir, 'codexr.log');
        setVerboseLogging(this.options.verbose ?? false);
        const appendLine = appendToLog(logFile);
        attachLogTarget({
            appendLine: (line) => {
                appendLine(line);
                if (this.options.verbose) {
                    process.stderr.write(`${line}\n`);
                }
            },
        });
        initializeHost(this.options.host);
        setServerBindHost(this.options.lan ? '0.0.0.0' : '127.0.0.1');
        initializeSettingsAccessors(this.context);
        AnalysisConfigurationStorage.initialize(this.context);
        CollaborationProfileManager.initialize(this.context);
        ServerControl.initialize(this.context);
        setLaunchNotifier({
            warnHttpsOverriddenForPanel: () => undefined,
            notifyPortChanged: (requested, final) => this.options.host.notifier.notify('info', `Port ${requested} was busy; the scene uses ${final}.`),
            handleAutoOpening: async (_settings, url, _html, _mode, serverId) => {
                const waiting = this.pendingLaunch;
                this.pendingLaunch = null;
                waiting?.({ url, serverId });
            },
        });
        // The core opens a finished launch through the notifier above.
        await prepareHeadlessSettings(this.context);
        // It shares nothing on its own: only what /code-xr share internet asks for (#1166).
        RemoteAccessManager.initialize(this.context);
        if (this.options.settings) {
            const { globalStorageDir } = this.options.host.paths;
            await applyToCore(this.context, this.settings, readStoredSettings(globalStorageDir));
            await storeSettings(globalStorageDir, this.settings);
        }
        this.storedSettings = this.settings;
        await this.writeNoScene();
    }

    /** The read tools of every chat of the project follow one live state (#1261): it is the open scene's, also when another process serves it. */
    private async writeNoScene(): Promise<void> {
        if (!await this.project.servedByOther()) {
            await writeLiveState(this.options.paths.stateFile, { ...NO_SCENE_STATE, revision: this.revision });
        }
    }

    /** The last ones asked for, also while they wait for the analysis in progress: a change is made on top of them (#1280). */
    public currentSettings(): KitSettings {
        return this.wantedSettings;
    }

    /** The person changed settings in Claude Code (#1154): the core has them when this is done, and so do the open pages for what they can take. */
    public applySettings(settings: KitSettings): Promise<void> {
        // Every command and every Tab brings them: with nothing new, they do not wait for the analysis in progress (#1280).
        if (sameSettings(settings, this.wantedSettings)) {
            return Promise.resolve();
        }
        this.wantedSettings = settings;
        return this.enqueue(async () => {
            await this.ready;
            if (sameSettings(settings, this.settings)) {
                return;
            }
            if (settings['network'] === false) {
                this.headset.close(this.scene?.serverId);
            }
            const before = this.settings;
            this.settings = settings;
            await applyToCore(this.context, settings, before);
            // Only what changed here: another chat may have stored the rest since (#1470).
            const { globalStorageDir } = this.options.host.paths;
            const changed = differing(settings, before);
            await storeSettings(globalStorageDir, { ...(readStoredSettings(globalStorageDir) ?? settings), ...changed });
            this.storedSettings = { ...(this.storedSettings ?? settings), ...changed };
        });
    }

    /**
     * Another open chat changed settings (#1470): this one, which has its own copy, takes them; answers which.
     * An open scene keeps what it was opened with: its network is not closed because of another project.
     */
    public takeStoredSettings(): string[] {
        const stored = this.scene || !this.storedSettings ? null : readStoredSettings(this.options.host.paths.globalStorageDir);
        const changed = stored && this.storedSettings ? differing(stored, this.storedSettings) : {};
        if (stored && Object.keys(changed).length) {
            this.storedSettings = stored;
            this.applySettings({ ...this.wantedSettings, ...changed })
                .catch((error: unknown) => this.options.host.notifier.notify('warning', `Code-XR could not apply the settings changed in another chat: ${String(error)}`));
        }
        return Object.keys(changed);
    }

    /** Whether the Code-XR Python environment is there, whole: one that was cut short has no record. */
    public pythonReady(): boolean {
        return new PythonEnvStorage(this.context).isSetUp();
    }

    /** Creates (or repairs) the Python environment. Only call after the person agreed: it downloads packages. */
    public async setupPython(): Promise<void> {
        await this.ready;
        await this.options.host.withConsent(() => new VenvManager(this.context).initializeEnvironment());
    }

    public current(): SceneRecord | null {
        return this.scene;
    }

    public analyze(request: AnalyzeRequest): Promise<SceneInfo> {
        const askedAt = Date.now();
        this.takeStoredSettings();
        return this.enqueue(() => this.runAnalysis(request, askedAt));
    }

    /** Done when no scene is being made: what is typed about the scene waits for it. */
    public async made(): Promise<void> {
        if (this.project.isMaking) {
            await this.queue;
        }
    }

    private enqueue<T>(work: () => Promise<T>): Promise<T> {
        const run = this.queue.then(work);
        this.queue = run.catch(() => undefined);
        return run;
    }

    private async runAnalysis(request: AnalyzeRequest, askedAt: number): Promise<SceneInfo> {
        await this.ready;
        // First, while the record is still of the scene that was open.
        void this.leftovers.sweep();
        try {
            // The project's other chats wait for this one instead of starting theirs (#1262).
            if (!this.options.unlisted) {
                await this.project.begin();
            }
            return await this.makeScene(request, askedAt);
        } finally {
            if (this.project.isMaking) {
                // It failed: who waits for it is told.
                await this.publish();
            }
        }
    }

    private async makeScene(request: AnalyzeRequest, askedAt: number): Promise<SceneInfo> {
        const target = resolveTarget(this.options.root, request.path, 'directory');
        if (!this.pythonReady()) {
            if (!request.setupPython) {
                throw new AgentActionError(`The Code-XR Python environment does not exist yet. Creating it needs ${NEEDED_PYTHON} on this computer and downloads the analysis packages from PyPI (about 50 MB, once).`, { needsPythonSetup: true });
            }
            await this.setupPython();
        }
        await this.closeScene({ another: true });
        const deep = request.depth === 'deep';
        const started = Date.now();
        let launched: { url: string; serverId: string } | undefined;
        this.pendingLaunch = (launch) => { launched = launch; };
        try {
            // It tells of the page before it ends, and stops by itself when it takes too long (launchControl.ts).
            await AnalysisOrchestrator.orchestrateAnalysis(target, 'XR', 'directory', this.context, deep);
        } catch (error) {
            throw new AgentActionError(`The analysis failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            this.pendingLaunch = null;
        }
        const session = UnifiedSessionRegistry.getInstance(this.context).getAllSessions()
            .filter((candidate) => (launched && candidate.serverId === launched.serverId) || (path.resolve(candidate.targetPath) === target && candidate.analysisMode === 'XR'))
            .sort((a, b) => b.startTime.getTime() - a.startTime.getTime())[0];
        // What goes wrong inside is kept in the session, not thrown (#1314).
        const failure = session && session.startTime.getTime() >= started && session.status === 'error' ? session.error ?? 'see codexr.log in the project storage' : null;
        if (failure !== null || !launched) {
            throw new AgentActionError(`The analysis failed: ${failure ?? 'it opened no page. See codexr.log in the project storage'}`);
        }
        const { url, serverId } = launched as { url: string; serverId: string };
        const analysisDir = session?.outputPath ?? null;
        this.scene = {
            url: url.replace('//localhost:', '//127.0.0.1:'),
            serverId,
            target,
            analysisDir,
            depth: request.depth,
            files: countAnalysedFiles(analysisDir),
            pid: process.pid,
            startedAt: new Date().toISOString(),
            request,
            sessionId: session?.id ?? null,
            madeWith: launchFingerprint(this.settings),
        };
        await this.publish();
        await this.leftovers.keep(this.scene);
        // The view is set before a browser opens, so the page lands in it.
        if (request.view === 'agent-flow') {
            await this.chats.follow(target, request.follow ?? null, { since: askedAt });
        }
        const opened = request.open ? await this.options.host.openExternal(this.scene.url) : false;
        return this.info(opened);
    }

    /** Follows a Claude Code chat that has written nothing yet, as soon as it does (#1144). */
    public followWhenStarted(sessionId: string): void {
        this.chats.followWhenStarted(sessionId);
    }

    /** A window of the project goes on under another chat id (`/clear`, `/resume`; #1304). False when the scene is not served here. */
    public async chatGoesOn(from: string, to: string): Promise<boolean> {
        this.wentOn.set(from, { to, at: Date.now() });
        // Back in a chat that had ended.
        this.wentOn.delete(to);
        if (!this.scene) {
            return false;
        }
        if (this.ownerSessionId === from) {
            this.ownerSessionId = to;
            await this.publish();
        }
        this.chats.goesOn(from, to);
        return true;
    }

    /**
     * The chat that the window of `sessionId` has now, when it had that one at
     * `since`: `/clear` may come while its command runs (#1337). What it did
     * before does not count: a chat that ended can be open again elsewhere.
     */
    public chatNow(sessionId: string, since: number): string {
        let now = sessionId;
        for (let next = this.wentOn.get(now); next && next.at >= since; next = this.wentOn.get(now)) {
            now = next.to;
        }
        return now;
    }

    public async refresh(): Promise<SceneInfo> {
        const previous = this.scene;
        if (!previous) {
            throw new AgentActionError('No Code-XR analysis is running yet. Call analyze_project first.');
        }
        return this.analyze({ ...previous.request, open: false, setupPython: false });
    }

    public async openScene(options: OpenSceneRequest): Promise<SceneInfo> {
        await this.ready;
        if (!this.scene) {
            throw new AgentActionError('No Code-XR scene is running yet. Call analyze_project first.', { expected: true });
        }
        if (this.scene.madeWith !== launchFingerprint(this.settings)) {
            // Another look, city or port since (#1154): the same analysis in a new scene.
            const { view: _view, follow: _follow, ...request } = this.scene.request;
            return this.analyze({ ...request, ...options, setupPython: false });
        }
        if (options.view === 'agent-flow') {
            await this.chats.follow(this.scene.target, options.follow ?? null);
        }
        return this.info(options.open ? await this.options.host.openExternal(this.scene.url) : false);
    }

    /** The running scene, or the expected "none is open" answer. */
    private sceneOrExplain(): RunningScene {
        if (!this.scene) {
            throw new AgentActionError('No Code-XR scene is open from this chat. Open it with /code-xr.', { expected: true });
        }
        return this.scene;
    }

    private sessionOf(scene: RunningScene): UnifiedAnalysisSession {
        const session = scene.sessionId ? UnifiedSessionRegistry.getInstance(this.context).getSession(scene.sessionId) : undefined;
        if (!session) {
            throw new AgentActionError('The analysis of this scene is gone. Run /code-xr stop and /code-xr again.');
        }
        return session;
    }

    /** `/code-xr status` (#1148). */
    public async status(): Promise<RuntimeStatus> {
        await this.ready;
        const own = this.scene;
        const scene = own ?? await findScene(this.options.paths.sceneFile);
        return {
            pythonReady: this.pythonReady(),
            // The watcher has measured since the launch: the files are counted as they are now.
            scene: scene && { ...scene, files: countAnalysedFiles(scene.analysisDir) ?? scene.files },
            servedHere: !!own,
            viewers: own ? sceneViewerCount([own.serverId]) : null,
            agentFlow: own ? this.chats.current : null,
            headset: own ? getActiveServerRegistry().getServer(own.serverId)?.lan ?? null : null,
            share: own ? this.sharing.status() : null,
        };
    }

    /** Measures what changed on disk since the last time; `force` even when nothing seems to have. */
    private async remeasure(scene: RunningScene, force: boolean): Promise<void> {
        const { id } = this.sessionOf(scene);
        await measureAgain(id, { force, timeoutMs: this.options.launchTimeoutMs });
    }

    /**
     * `/code-xr refresh` (#1148): measures the project again now, without
     * waiting for the watcher, in the scene that is open: same address, and
     * its pages update in place. (`refresh_analysis` starts another scene.)
     */
    public refreshInPlace(): Promise<SceneInfo> {
        return this.enqueue(async () => {
            const scene = this.sceneOrExplain();
            await refreshInPlace(this.sessionOf(scene).id, this.options.launchTimeoutMs);
            if (this.scene === scene) {
                this.scene = { ...scene, files: countAnalysedFiles(scene.analysisDir) };
                await this.publish();
            }
            return this.info(false);
        });
    }

    /** The analysed files with their metrics, measured again first when `fresh` (#1148). */
    public async fileMetrics(options: { readonly fresh: boolean }): Promise<FileMetrics[]> {
        await this.ready;
        const scene = this.sceneOrExplain();
        if (options.fresh) {
            await this.remeasure(scene, false).catch(() => undefined);
        }
        return scene.analysisDir ? readMetrics(scene.analysisDir) : [];
    }

    /** The functions of one analysed file, as the backend measures them now (#1148). */
    public async functionsOf(relativePath: string): Promise<readonly FunctionMetric[]> {
        const { target } = this.sceneOrExplain();
        const payload = await new ExecutePython(this.context).executeFunctionMetrics(path.join(target, relativePath), 'file', target);
        return parseFunctionMetrics(payload)[0]?.functions ?? [];
    }

    /** The Claude Code session of this window, as its last prompt named it: /clear starts another one. */
    public chatHere(): string | null {
        return this.lastSession;
    }

    /** The person used /code-xr here: from now on the files are kept as each prompt finds them (#1152). */
    public keepTurns(): void {
        this.turns.enable();
    }

    /** The person sent a prompt to Claude; done when the files are kept as they were (#1152). */
    public promptSent(sessionId: string, prompt: string): Promise<void> {
        this.lastSession = sessionId || this.lastSession;
        return this.turns.promptSent(sessionId, prompt);
    }

    public forgetTurns(sessionIds: readonly string[]): void {
        this.turns.forget(sessionIds);
    }

    /**
     * What a chat's `back`th last turn (1: the last) did to the files
     * (#1148, #1152); null when it is not known. Needs no scene.
     */
    public async turn(sessionId: string, back: number): Promise<MeasuredTurn | null> {
        await this.ready;
        const kept = await this.turns.turn(sessionId, back).catch(() => null);
        const turn = kept ?? (back === 1 ? readLastTurn(this.options.root, sessionId) : null);
        if (!turn?.files.length) {
            return turn && { turn, deltas: [] };
        }
        if (!this.pythonReady()) {
            throw new AgentActionError('Measuring the turn needs the Code-XR Python environment. /code-xr creates it, asking first.', { expected: true });
        }
        const python = new ExecutePython(this.context);
        return { turn, deltas: await measureFileVersions(turn.files, (target, files) => python.executeFunctionMetricsForFiles(target, files)) };
    }

    /** `/code-xr focus` (#1148): the person's own camera goes to the building; a page is opened when none shows the scene. */
    public async showFile(relativePath: string): Promise<ShownInPages> {
        await this.ready;
        const scene = this.sceneOrExplain();
        const absolute = path.join(scene.target, relativePath);
        return this.showInPages(scene, () => revealInScene(absolute, [scene.serverId], { moveCamera: true }));
    }

    /** `/code-xr replay [n]` (#1148): Agent Flow plays the chat's last `turns` turns again. */
    public async replayTurns(sessionId: string, turns: number): Promise<ShownInPages> {
        await this.ready;
        const scene = this.sceneOrExplain();
        const sourceId = `claude-code:${sessionId}`;
        if (!agentTraceSourcesWith(scene.target, sourceId).some((source) => source.id === sourceId)) {
            throw new AgentActionError('This chat has no turn to replay yet.', { expected: true });
        }
        if (replayAgentFlowInScenes(scene.target, sourceId, turns) === 0) {
            throw new AgentActionError('Agent Flow could not be opened in this scene.');
        }
        // The request waits in the scene's state: a page that opens now finds it.
        return this.showInPages(scene, null);
    }

    private async showInPages(scene: RunningScene, send: (() => unknown) | null): Promise<ShownInPages> {
        const shown = await showInPages(scene.serverId, () => this.options.host.openExternal(scene.url), send);
        return { ...shown, elsewhere: this.visitorsOf(scene) };
    }

    /** `/code-xr` and `/code-xr share` (#1148, #1151, #1181): opens the running scene to the local network too, for who has its link. */
    public openForHeadset(): Promise<LanLink> {
        return this.enqueue(async () => {
            const { serverId } = this.sceneOrExplain();
            if (this.settings['network'] === false) {
                // Asked before `share off`, and its turn came after (#1360).
                throw new AgentActionError('It was closed to the local network. /code-xr share on opens it.', { expected: true });
            }
            return this.headset.open(serverId, this.settings);
        });
    }

    private visitorsOf(scene: RunningScene): boolean {
        const people = getActiveServerRegistry().getServer(scene.serverId)?.serverInstance?.getConnectedParticipants?.() ?? [];
        return people.some((person) => !isLoopbackAddress(person.remoteAddress));
    }

    /** What `/code-xr share internet on` would have to download on this computer, or null. */
    public async shareDownload(): Promise<CloudflaredDownload | null> {
        await this.ready;
        return this.sharing.missingDownload();
    }

    /** `/code-xr share internet on` (#1166), after the person agreed to all of it: a temporary public link to the scene. */
    public share(): Promise<ShareStatus> {
        const { shareStops } = this;
        return this.enqueue(async () => {
            if (shareStops !== this.shareStops) {
                throw new AgentActionError('The scene was not shared: it was stopped while it started.', { expected: true });
            }
            const scene = this.sceneOrExplain();
            return this.sharing.status() ?? this.options.host.withConsent(() => this.sharing.start(scene.serverId));
        });
    }

    public shareChat(visible: boolean): void {
        this.sharing.showChat(visible);
    }

    public removeGuest(name: string): ReturnType<SceneShare['remove']> {
        return this.sharing.remove(name);
    }

    public stopSharing(): Promise<boolean> {
        this.shareStops += 1;
        return this.sharing.stop();
    }

    public shareNews(waitMs: number, chat: string, since: number): Promise<ShareNews> {
        return this.sharing.news(waitMs, chat, since);
    }

    /** `/code-xr export` and `codexr export` (#1148, #1108): the scene as a folder that opens without Code-XR. */
    public exportScene(destination: string): Promise<string> {
        return this.enqueue(async () => {
            const scene = this.sceneOrExplain();
            await this.remeasure(scene, false).catch(() => undefined);
            return exportSession(this.sessionOf(scene), destination, this.options.host.paths.installRoot);
        });
    }

    /**
     * `focus_file` (#1141): the open scene marks the file's building and flies
     * to it (sceneReveal.js; Agent Flow's pointer.js). Nothing about the code
     * comes back: the answer only says whether a page was there to show it.
     */
    public async focusFile(file: string, options: FocusFileOptions): Promise<PointInfo> {
        await this.ready;
        if (this.settings['pointing'] === false) {
            throw new AgentActionError('The person turned pointing off. Just answer, and do not call focus_file again.', { expected: true });
        }
        const scene = this.scene;
        if (!scene) {
            throw new AgentActionError('No Code-XR scene is open from this chat, so there is nothing to point at. Just answer; the person opens one with /code-xr.', { expected: true });
        }
        const absolute = resolveTarget(this.options.root, file, 'file');
        const relative = scenePathOf(scene.target, absolute);
        if (relative === null) {
            throw new AgentActionError(`${file} is outside the analysed folder ${scene.target}.`);
        }
        const opened = options.open ? await this.options.host.openExternal(scene.url) : false;
        const servers = [scene.serverId];
        const pointed = options.function ?? null;
        const by = agentOfClient(this.options.followContext?.().clientName) === 'claude-code' ? 'Claude' : 'The agent';
        const viewers = sceneViewerCount(servers);
        const reveal = (): number => revealInScene(absolute, servers, { by, ...(pointed ? { function: pointed } : {}) });
        reveal();
        // A page opened just now joins the scene's room a moment later; ask it again then.
        if (opened) {
            for (const delay of PAGE_JOIN_RETRIES_MS) {
                setTimeout(reveal, delay).unref();
            }
        }
        return { url: scene.url, path: relative, function: pointed, opened, viewers };
    }

    /**
     * `stop_scene` (#1126): stops this process' scene, or, when this process
     * serves none, the scene another codexr process serves for the project.
     */
    public async stopScene(): Promise<StopInfo> {
        await this.ready;
        const own = this.scene;
        if (own) {
            await this.sharing.stop();
            this.headset.close(this.scene?.serverId);
            await this.closeScene();
            await ServerControl.stopAllServers().catch(() => undefined);
            return { stopped: true, url: own.url, servedBy: 'this' };
        }
        const other = await stopSceneProcess(this.options.paths.sceneFile, { selfPid: process.pid });
        return other.stopped ? { stopped: true, url: other.url, servedBy: other.pid } : { stopped: false, url: null, servedBy: null };
    }

    /** Stops the running scene, if any, and tells the read tools that no analysis is open; `another`: one takes its place now. */
    private async closeScene({ another = false } = {}): Promise<void> {
        const scene = this.scene;
        this.chats.stop();
        this.scene = null;
        await this.sharing.stop('The scene is not shared any more: another one took its place. /code-xr share internet on makes a new link.');
        if (scene) {
            // With its watcher (#1278); without a session there is only the server.
            await (scene.sessionId && closeActiveAnalysis(scene.sessionId).catch(() => false));
            if (getActiveServerRegistry().getServer(scene.serverId)) {
                await ServerControl.stopServer(scene.serverId, { silent: true }).catch(() => false);
            }
            await this.leftovers.remove(scene);
        }
        if (another) {
            this.revision++;
            await this.writeNoScene();
        } else {
            await this.publish();
        }
    }

    /** How this process answers the project's other chats while it serves the scene (#1188). */
    public setAnswerOthers(answer: (request: SceneLinkRequest) => Promise<string>): void {
        this.project.setAnswer(answer);
    }

    /** Asks the process that serves the project's scene; null when there is nobody else to ask. */
    public askOwner(request: SceneLinkRequest): Promise<SceneLinkAnswer> {
        return this.project.askOwner(request);
    }

    /** Whether another process serves the project's scene, also one that did not answer. */
    public hasOtherOwner(): boolean {
        return this.project.hasOther();
    }

    /** Before `/code-xr` makes the project's scene here; false when another window is making it now (projectScene.ts). */
    public takePlace(): Promise<boolean> {
        return this.project.takePlace();
    }

    public async dispose(): Promise<void> {
        this.project.closeLink();
        await this.ready.catch(() => undefined);
        await this.closeScene();
        RemoteAccessManager.getInstance()?.dispose();
        await ServerControl.stopAllServers().catch(() => undefined);
    }

    private info(opened: boolean): SceneInfo {
        const scene = this.scene as RunningScene;
        const agentFlow = this.chats.current;
        return {
            url: scene.url, target: scene.target, analysisDir: scene.analysisDir, depth: scene.depth, files: scene.files, opened,
            ...(agentFlow ? { agentFlow } : {}),
        };
    }

    /** Rewrites the live state the MCP read tools follow, and the scene record `codexr status` reads. */
    private async publish(): Promise<void> {
        this.revision++;
        const scene = this.scene;
        if (this.options.unlisted || (scene && !await this.project.holdsPlace())) {
            return;
        }
        if (scene) {
            await writeLiveState(this.options.paths.stateFile, { analysisDir: scene.analysisDir, targetRoot: scene.target, refreshState: 'settled', revision: this.revision, following: true });
        } else {
            await this.writeNoScene();
        }
        await this.project.write(scene && recordOf(scene), this.ownerSessionId ?? this.options.followContext?.().envSessionId ?? null);
    }
}

/** What other processes are told of a scene: nothing of how to make it again. */
function recordOf({ request: _request, sessionId: _sessionId, madeWith: _madeWith, ...record }: RunningScene): SceneRecord {
    return record;
}
