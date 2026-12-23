import * as fs from 'node:fs';
import * as path from 'node:path';
import { AgentActionError, type AgentActions, type AgentFlowFollowInfo, type AnalysisDepth, type AnalyzeRequest, type FocusFileOptions, type OpenSceneRequest, type PointInfo, type SceneInfo, type StopInfo } from '@codexr/core/agent-context/agentActions';
import { agentOfClient, describeFollow, resolveFollow, type FollowContext } from '@codexr/core/agent-flow/agentFlowFollow';
import { openAgentFlowInScenes, replayAgentFlowInScenes, waitForAgentFlowScene } from '@codexr/core/agent-flow/agentFlowService';
import { listAgentTraceSources, summarizeSource } from '@codexr/core/agent-flow/agentTraceSources';
import { readMetrics, type FileMetrics } from '@codexr/core/agent-context/analysisFiles';
import { NO_SCENE_STATE, writeLiveState } from '@codexr/core/agent-context/analysisState';
import { AnalysisOrchestrator } from '@codexr/core/analysis/analysisOrchestrator';
import { AnalysisConfigurationStorage } from '@codexr/core/analysis/configuration/analysisConfigurationStorage';
import { ExecutePython } from '@codexr/core/analysis/python/executePython';
import { analysisRefreshCoordinator } from '@codexr/core/analysis/refresh/analysisRefreshCoordinator';
import type { UnifiedAnalysisSession } from '@codexr/core/analysis/session/analysisSession';
import { UnifiedSessionRegistry } from '@codexr/core/analysis/session/sessionRegistry';
import { SessionWatcherManager } from '@codexr/core/analysis/watchers/sessionWatcherManager';
import { initializeSettingsAccessors } from '@codexr/core/charts/settings/settingsAccessors';
import { CollaborationProfileManager } from '@codexr/core/collaboration/collaborationProfileManager';
import type { CloudflaredDownload } from '@codexr/core/remote-access/cloudflaredBinaryManager';
import { EXTENSION_MODE, type CoreContext } from '@codexr/core/host/hostPaths';
import { initializeHost } from '@codexr/core/host/hostRegistry';
import { measureFileVersions } from '@codexr/core/metrics/fileVersionMeasure';
import type { FileVersionDelta } from '@codexr/core/metrics/fileVersionMetrics';
import { parseFunctionMetrics, type FunctionMetric } from '@codexr/core/metrics/functionMetrics';
import { PythonEnvStorage } from '@codexr/core/python-env/pythonEnvStorage';
import { VenvManager } from '@codexr/core/python-env/venvManager';
import { revealInScene, scenePathOf, sceneViewerCount } from '@codexr/core/server/analysis/sceneReveal';
import { RemoteAccessManager } from '@codexr/core/remote-access/remoteAccessManager';
import { isLoopbackAddress } from '@codexr/core/server/analysis/editorNavigation';
import { createNetworkKey, type NetworkCertificate, type NetworkOpening } from '@codexr/core/server/networkListener';
import { setLaunchNotifier } from '@codexr/core/server/launchNotifier';
import { getActiveServerRegistry } from '@codexr/core/server/registry/activeServerRegistry';
import { setServerBindHost } from '@codexr/core/server/serverBindHost';
import { ServerControl } from '@codexr/core/server/serverControl';
import { ServerSettingsManager } from '@codexr/core/server/serverSettingsManager';
import { attachLogTarget, setVerboseLogging } from '@codexr/platform/logging/sink';
import type { HeadlessHost } from '../host/headlessHost';
import type { ProjectPaths } from '../host/kitPaths';
import { applyToCore, storeSettings } from '../settings/applySettings';
import { DEFAULT_KIT_SETTINGS, launchFingerprint, type KitSettings } from '../settings/kitSettings';
import { claudeCodeTranscriptFile, readLastTurn, type LastTurn } from './lastTurn';
import { lanAddresses, type LanAddress } from './lanAddress';
import { exportSession } from './sceneExport';
import { SceneShare, type ShareNews, type ShareStatus } from './sceneShare';
import { TurnSnapshots } from './turnSnapshots';
import { SceneLink, askSceneLink, type SceneLinkAddress, type SceneLinkAnswer, type SceneLinkRequest } from './sceneLink';
import { isProcessAlive, processAncestors, stopSceneProcess, type SceneOwner } from './sceneStop';

/**
 * The Agent Kit's analysis runtime (#1102/#1103): the `AgentActions` of the
 * shared MCP action tools, implemented headlessly over the same core calls
 * the extension and the IDE make (`AnalysisOrchestrator`, the scene servers,
 * the Python environment). One per process; the scene it serves lives as long
 * as the process (the terminal command, or the agent's MCP server).
 *
 * Scenes are served over plain HTTP on 127.0.0.1 (a secure context, so the
 * desktop WebXR emulators still work) unless LAN access is asked for
 * explicitly (`--lan`), which binds every interface like the extension does.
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
}

/** What `codexr status` reads from another process. */
export interface SceneRecord {
    readonly url: string;
    readonly serverId: string;
    readonly target: string;
    readonly analysisDir: string | null;
    readonly depth: AnalysisDepth;
    readonly files: number | null;
    readonly pid: number;
    readonly startedAt: string;
    /** Which agent session started it, for the plugin's SessionEnd hook (#1126). */
    readonly owner?: SceneOwner;
    /** Where the project's other chats ask for this scene (#1188). */
    readonly link?: SceneLinkAddress;
}

interface RunningScene extends SceneRecord {
    readonly request: AnalyzeRequest;
    /** The core's analysis session, for refreshing and exporting it. */
    readonly sessionId: string | null;
    /** Its addresses for the local network, when it is open to it (`/code-xr`, `/code-xr share on`). */
    readonly headset: HeadsetAccess | null;
    /** The settings it was made with, of those that need a new one to be seen. */
    readonly madeWith: string;
}

/** Where a headset opens the scene (#1148). */
export interface HeadsetAccess {
    /** What it is served with. */
    readonly certificate: NetworkOpening['certificate'];
    /** Why the person's own certificate is not used. */
    readonly problem?: string;
    /** The same link by the names the person's certificate is for, when it is not for the address. */
    readonly named: readonly string[];
    /** The likeliest address of this computer. */
    readonly url: string;
    /** The same scene at its other networks' addresses. */
    readonly others: readonly (LanAddress & { readonly url: string })[];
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
    readonly headset: HeadsetAccess | null;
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

/** A page opened by a command joins the scene's room some seconds later: what it has to see is sent again then. */
const PAGE_JOIN_RETRIES_MS = [3000, 7000] as const;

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

/** How long the process of a chat that ended may take to close its scene (main.ts gives it 5 s). */
const OTHER_CLOSING_MS = 6000;

let coreInitialized = false;

export class KitRuntime implements AgentActions {
    private readonly options: KitRuntimeOptions;
    private readonly context: CoreContext & { subscriptions: { dispose(): unknown }[] };
    private readonly ready: Promise<void>;
    private scene: RunningScene | null = null;
    /** What the scene follows in Agent Flow, when it was asked for. */
    private agentFlow: AgentFlowFollowInfo | null = null;
    private ownerSessionId: string | null = null;
    /** Waiting for a chat's transcript to appear (followWhenStarted). */
    private chatWait: NodeJS.Timeout | null = null;
    private revision = 0;
    private pendingLaunch: ((launch: { url: string; serverId: string }) => void) | null = null;
    private readonly turns: TurnSnapshots;
    private readonly sharing = new SceneShare();
    private settings: KitSettings;
    /** The path of the local network's link: the same for this chat's next scene, new after the network or the scene was closed. */
    private networkKey: string | null = null;
    /** What the network was opened with: another one is seen by opening it again. */
    private networkCertificate = '';
    /** Answers the project's other chats (#1188), and where they ask. */
    private answerOthers: ((request: SceneLinkRequest) => Promise<string>) | null = null;
    private link: SceneLink | null = null;
    private answeringOther = false;
    /** One analysis at a time: a second call waits for the first. */
    private queue: Promise<unknown> = Promise.resolve();

    public constructor(options: KitRuntimeOptions) {
        this.options = options;
        const host = options.host;
        this.settings = options.settings ?? DEFAULT_KIT_SETTINGS;
        this.turns = new TurnSnapshots(options.root, options.paths.turnsDir);
        this.context = {
            extensionPath: host.paths.installRoot,
            extensionMode: host.paths.mode === 'development' ? EXTENSION_MODE.Development : EXTENSION_MODE.Production,
            globalStorageUri: { fsPath: host.paths.globalStorageDir },
            storageUri: { fsPath: options.paths.workspaceStorageDir },
            globalState: host.globalState,
            subscriptions: [],
        };
        this.ready = this.initialize();
    }

    private async initialize(): Promise<void> {
        if (coreInitialized) {
            throw new Error('One KitRuntime per process: the core keeps process-wide state.');
        }
        coreInitialized = true;
        fs.mkdirSync(path.dirname(this.options.paths.stateFile), { recursive: true });
        const logFile = path.join(this.options.paths.workspaceStorageDir, 'codexr.log');
        setVerboseLogging(this.options.verbose ?? false);
        attachLogTarget({
            appendLine: (line) => {
                fs.appendFileSync(logFile, `${line}\n`);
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
        // The core opens a finished launch through the notifier above (the
        // IDE's "lateral panel" mode: plain HTTP, no self-signed certificate),
        // and never shares a scene beyond this computer on its own.
        const settings = ServerSettingsManager.getInstance(this.context);
        await settings.ensureInitialized();
        const current = settings.getServerSettings();
        await settings.updateServerSettings({
            launch: { ...current.launch, openMode: 'lateralPanel', autoOpen: true },
            remoteAccess: { ...current.remoteAccess, enabled: false, enabledByDefaultApplied: true },
        });
        // With the setting off it shares nothing on its own: only what /code-xr share internet asks for (#1166).
        RemoteAccessManager.initialize(this.context);
        if (this.options.settings) {
            await applyToCore(this.context, this.settings);
        }
        await writeLiveState(this.options.paths.stateFile, NO_SCENE_STATE);
    }

    public currentSettings(): KitSettings {
        return this.settings;
    }

    /** The person changed settings in Claude Code (#1154): the core has them when this is done, and so do the open pages for what they can take. */
    public applySettings(settings: KitSettings): Promise<void> {
        return this.enqueue(async () => {
            await this.ready;
            if (JSON.stringify(settings) === JSON.stringify(this.settings)) {
                return;
            }
            if (settings['network'] === false) {
                this.closeNetwork();
            }
            this.settings = settings;
            await applyToCore(this.context, settings);
            await storeSettings(this.options.host.paths.globalStorageDir, settings);
        });
    }

    /** Whether the Code-XR Python environment exists. */
    public pythonReady(): boolean {
        return new PythonEnvStorage(this.context).isVenvValid();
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
        return this.enqueue(() => this.runAnalysis(request));
    }

    private enqueue<T>(work: () => Promise<T>): Promise<T> {
        const run = this.queue.then(work);
        this.queue = run.catch(() => undefined);
        return run;
    }

    private async runAnalysis(request: AnalyzeRequest): Promise<SceneInfo> {
        await this.ready;
        const target = resolveTarget(this.options.root, request.path, 'directory');
        if (!this.pythonReady()) {
            if (!request.setupPython) {
                throw new AgentActionError('The Code-XR Python environment does not exist yet. Creating it needs Python 3.9+ on this computer and downloads the analysis packages from PyPI (about 50 MB, once).', { needsPythonSetup: true });
            }
            await this.setupPython();
        }
        await this.closeScene();
        const launched = new Promise<{ url: string; serverId: string }>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingLaunch = null;
                reject(new AgentActionError('The analysis did not finish in time. See codexr.log in the project storage.'));
            }, this.options.launchTimeoutMs ?? 300_000);
            timer.unref();
            this.pendingLaunch = (launch) => {
                clearTimeout(timer);
                resolve(launch);
            };
        });
        const deep = request.depth === 'deep';
        try {
            await AnalysisOrchestrator.orchestrateAnalysis(target, 'XR', 'directory', this.context, deep);
        } catch (error) {
            this.pendingLaunch = null;
            throw new AgentActionError(`The analysis failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        const { url, serverId } = await launched;
        const session = UnifiedSessionRegistry.getInstance(this.context).getAllSessions()
            .filter((candidate) => candidate.serverId === serverId || (path.resolve(candidate.targetPath) === target && candidate.analysisMode === 'XR'))
            .sort((a, b) => b.startTime.getTime() - a.startTime.getTime())[0];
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
            headset: null,
            madeWith: launchFingerprint(this.settings),
        };
        // Without it another chat starts a scene of its own, as before.
        this.link ??= this.answerOthers && await SceneLink.open((asked) => this.answerOther(asked)).catch(() => null);
        await this.publish();
        // The view is set before a browser opens, so the page lands in it.
        if (request.view === 'agent-flow') {
            await this.followAgent(request.follow ?? null);
        }
        const opened = request.open ? await this.options.host.openExternal(this.scene.url) : false;
        return this.info(opened);
    }

    /**
     * Opens Agent Flow in the running scene on the session `follow` names
     * (#1124). The mode and the session are the server's state, published to
     * the scene's room: a page that connects later gets both in the room
     * snapshot it joins with, so it lands in Agent Flow too.
     */
    private async followAgent(follow: string | null): Promise<AgentFlowFollowInfo> {
        const scene = this.scene as RunningScene;
        const sources = listAgentTraceSources(scene.target).map(summarizeSource);
        const resolution = resolveFollow(follow, sources, this.options.followContext?.() ?? {});
        let summary = describeFollow(resolution);
        let sourceId = resolution.sourceId;
        if (sourceId) {
            const ready = await waitForAgentFlowScene(scene.target, this.options.agentFlowTimeoutMs ?? 15_000);
            const reached = ready ? openAgentFlowInScenes(scene.target, sourceId) : 0;
            if (reached === 0) {
                sourceId = null;
                summary = 'Agent Flow could not be opened in this scene; it shows its default view. Pick the session in the scene\'s Analyses menu.';
            }
        }
        const candidate = sourceId ? resolution.candidate : null;
        this.agentFlow = {
            sourceId,
            agent: candidate?.agent ?? null,
            label: candidate?.label ?? null,
            live: candidate?.live ?? false,
            summary,
        };
        // The session asked for by id is the one that started this scene.
        if (!this.answeringOther && resolution.exact && candidate?.kind === 'claude-code' && follow && candidate.id.endsWith(follow)) {
            this.ownerSessionId = candidate.id.slice(candidate.id.indexOf(':') + 1);
            await this.publish();
        }
        return this.agentFlow;
    }

    /**
     * Follows a Claude Code chat that has no transcript yet (#1144): Claude
     * Code writes it with the chat's first message, and `/code-xr` answered
     * without a model turn can be the first thing typed. Looks for the file
     * until it is there, the scene stops, or another chat is asked for.
     */
    public followWhenStarted(sessionId: string): void {
        this.stopWaitingForChat();
        this.chatWait = setInterval(() => {
            const scene = this.scene;
            if (!scene) {
                this.stopWaitingForChat();
                return;
            }
            if (!claudeCodeTranscriptFile(sessionId)) {
                return;
            }
            const sources = listAgentTraceSources(scene.target).map(summarizeSource);
            if (resolveFollow(sessionId, sources).exact) {
                this.stopWaitingForChat();
                void this.followAgent(sessionId).catch(() => undefined);
            }
        }, this.options.chatPollMs ?? 1500);
        this.chatWait.unref();
    }

    private stopWaitingForChat(): void {
        if (this.chatWait) {
            clearInterval(this.chatWait);
            this.chatWait = null;
        }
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
            await this.followAgent(options.follow ?? null);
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
        return {
            pythonReady: this.pythonReady(),
            scene: own ?? readSceneRecord(this.options.paths.sceneFile),
            servedHere: !!own,
            viewers: own ? sceneViewerCount([own.serverId]) : null,
            agentFlow: own ? this.agentFlow : null,
            headset: own?.headset ?? null,
            share: own ? this.sharing.status() : null,
        };
    }

    /** Measures what changed on disk since the last time; `force` even when nothing seems to have. */
    private async remeasure(scene: RunningScene, force: boolean): Promise<void> {
        const { id } = this.sessionOf(scene);
        await SessionWatcherManager.reconcileSession(id);
        if (force) {
            await analysisRefreshCoordinator.forceRefreshModeAndWait(id, 'single', this.options.launchTimeoutMs ?? 300_000);
        } else {
            await analysisRefreshCoordinator.refreshMode(id, 'single');
        }
    }

    /**
     * `/code-xr refresh` (#1148): measures the project again now, without
     * waiting for the watcher, in the scene that is open: same address, and
     * its pages update in place. (`refresh_analysis` starts another scene.)
     */
    public refreshInPlace(): Promise<SceneInfo> {
        return this.enqueue(async () => {
            const scene = this.sceneOrExplain();
            await this.remeasure(scene, true);
            // Agent Flow's city is laid out from the same measurements.
            await analysisRefreshCoordinator.forceRefreshMode(scene.sessionId as string, 'agent-flow').catch(() => undefined);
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

    /** The person used /code-xr here: from now on the files are kept as each prompt finds them (#1152). */
    public keepTurns(): void {
        this.turns.enable();
    }

    /** The person sent a prompt to Claude; done when the files are kept as they were (#1152). */
    public promptSent(sessionId: string, prompt: string): Promise<void> {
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
        if (!listAgentTraceSources(scene.target).some((source) => source.id === sourceId)) {
            throw new AgentActionError('This chat has no turn to replay yet.', { expected: true });
        }
        if (replayAgentFlowInScenes(scene.target, sourceId, turns) === 0) {
            throw new AgentActionError('Agent Flow could not be opened in this scene.');
        }
        // The request waits in the scene's state: a page that opens now finds it.
        return this.showInPages(scene, null);
    }

    private async showInPages(scene: RunningScene, send: (() => unknown) | null): Promise<ShownInPages> {
        const viewers = sceneViewerCount([scene.serverId]);
        const opened = viewers === 0 && await this.options.host.openExternal(scene.url);
        send?.();
        for (const delay of opened && send ? PAGE_JOIN_RETRIES_MS : []) {
            setTimeout(send as () => unknown, delay).unref();
        }
        return { opened, viewers, elsewhere: this.visitorsOf(scene) };
    }

    /**
     * `/code-xr` and `/code-xr share` (#1148, #1151, #1181): opens the running
     * scene to the local network too, for who has its link. WebXR needs a secure page and 127.0.0.1 is
     * only one on this computer, so the network gets its own HTTPS address,
     * with a certificate made here; the pages open now keep theirs, in the
     * same scene.
     */
    public openForHeadset(): Promise<HeadsetAccess> {
        return this.enqueue(async () => {
            const scene = this.sceneOrExplain();
            // Asked each time: the computer may be on another network since.
            const addresses = lanAddresses();
            if (addresses.length === 0) {
                throw new AgentActionError('This computer is not on any network, so no other device can reach the scene.', { expected: true });
            }
            const key = this.networkKey ??= createNetworkKey();
            const server = getActiveServerRegistry().getServer(scene.serverId)?.serverInstance;
            const certificate = networkCertificate(this.settings);
            if (scene.headset && this.networkCertificate !== JSON.stringify(certificate)) {
                server?.closeToNetwork?.();
            }
            const opening = await server?.openToNetwork?.(key, addresses.map((entry) => entry.address), certificate);
            if (!opening) {
                throw new AgentActionError('This scene cannot be opened to the network. Run /code-xr stop and /code-xr again.');
            }
            const headset = headsetAccess(addresses, scene.url, opening, key);
            // Files that could not be used may be right the next time.
            this.networkCertificate = opening.problem ? '' : JSON.stringify(certificate);
            if (this.scene === scene) {
                this.scene = { ...scene, headset };
            }
            return headset;
        });
    }

    /** `/code-xr share off` (#1181): this computer keeps the scene, and the link that was given is worth nothing. False when it was not open. */
    private closeNetwork(): boolean {
        this.networkKey = null;
        const scene = this.scene;
        if (!scene?.headset) {
            return false;
        }
        this.scene = { ...scene, headset: null };
        return getActiveServerRegistry().getServer(scene.serverId)?.serverInstance?.closeToNetwork?.() ?? false;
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
        return this.enqueue(async () => {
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
            this.closeNetwork();
            await this.closeScene();
            await ServerControl.stopAllServers().catch(() => undefined);
            return { stopped: true, url: own.url, servedBy: 'this' };
        }
        const other = await stopSceneProcess(this.options.paths.sceneFile, { selfPid: process.pid });
        return other.stopped ? { stopped: true, url: other.url, servedBy: other.pid } : { stopped: false, url: null, servedBy: null };
    }

    /** Stops the running scene, if any, and tells the read tools that no analysis is open. */
    private async closeScene(): Promise<void> {
        const scene = this.scene;
        this.stopWaitingForChat();
        this.scene = null;
        this.agentFlow = null;
        await this.sharing.stop('The scene is not shared any more: another one took its place. /code-xr share internet on makes a new link.');
        if (scene) {
            await ServerControl.stopServer(scene.serverId, { silent: true }).catch(() => false);
        }
        await this.publish();
    }

    /** How this process answers the project's other chats while it serves the scene (#1188). */
    public setAnswerOthers(answer: (request: SceneLinkRequest) => Promise<string>): void {
        this.answerOthers = answer;
    }

    private async answerOther(request: SceneLinkRequest): Promise<SceneLinkAnswer> {
        if (!this.scene || !this.answerOthers) {
            return null;
        }
        // The scene stays with the chat that opened it: when the other one ends, it does not.
        this.answeringOther = true;
        try {
            return await this.answerOthers(request);
        } finally {
            this.answeringOther = false;
        }
    }

    /** Asks the process that serves the project's scene; null when this one does, nobody does, or it does not answer. */
    public async askOwner(request: SceneLinkRequest): Promise<SceneLinkAnswer> {
        const record = this.scene ? null : readSceneRecord(this.options.paths.sceneFile);
        return record?.link && record.pid !== process.pid ? askSceneLink(record.link, request) : null;
    }

    /**
     * Before this process starts the project's scene: the one of a process
     * that did not answer goes first, so there are never two and the port is
     * free. It is closing with its chat, or a version from before the link.
     */
    public async replaceOther(): Promise<void> {
        const record = this.scene ? null : readSceneRecord(this.options.paths.sceneFile);
        if (!record || record.pid === process.pid) {
            return;
        }
        // One from before the link is not closing on its own.
        for (let waited = 0; record.link && waited < OTHER_CLOSING_MS && isProcessAlive(record.pid); waited += 100) {
            await new Promise((resolve) => { setTimeout(resolve, 100); });
        }
        // Serving nothing, it is another program with the number of a process that is gone.
        if (isProcessAlive(record.pid) && await fetch(record.url, { method: 'HEAD' }).then(() => true, () => false)) {
            await stopSceneProcess(this.options.paths.sceneFile, { selfPid: process.pid });
        }
    }

    public async dispose(): Promise<void> {
        this.link?.close();
        await this.ready.catch(() => undefined);
        await this.closeScene();
        RemoteAccessManager.getInstance()?.dispose();
        await ServerControl.stopAllServers().catch(() => undefined);
    }

    private info(opened: boolean): SceneInfo {
        const scene = this.scene as RunningScene;
        return {
            url: scene.url, target: scene.target, analysisDir: scene.analysisDir, depth: scene.depth, files: scene.files, opened,
            ...(this.agentFlow ? { agentFlow: this.agentFlow } : {}),
        };
    }

    /** Rewrites the live state the MCP read tools follow, and the scene record `codexr status` reads. */
    private async publish(): Promise<void> {
        this.revision++;
        const { stateFile, sceneFile } = this.options.paths;
        const scene = this.scene;
        await writeLiveState(stateFile, scene
            ? { analysisDir: scene.analysisDir, targetRoot: scene.target, refreshState: 'settled', revision: this.revision, following: true }
            : { ...NO_SCENE_STATE, revision: this.revision });
        if (scene) {
            const { request: _request, sessionId: _sessionId, headset: _headset, madeWith: _madeWith, ...record } = scene;
            const owner: SceneOwner = {
                sessionId: this.ownerSessionId ?? this.options.followContext?.().envSessionId ?? null,
                ancestors: processAncestors(process.pid, 3),
            };
            await fs.promises.writeFile(sceneFile, JSON.stringify({ ...record, owner, ...(this.link ? { link: this.link.address } : {}) }, null, 2), { mode: 0o600 });
        } else if ((readSceneRecord(sceneFile)?.pid ?? process.pid) === process.pid) {
            // Never another process' one.
            await fs.promises.rm(sceneFile, { force: true });
        }
    }
}

function networkCertificate(settings: KitSettings): NetworkCertificate {
    switch (settings['certificate']) {
        case 'own':
            return { kind: 'own', certPath: String(settings['certificateFile']), keyPath: String(settings['certificateKey']) };
        case 'none':
            return { kind: 'none' };
        default:
            return { kind: 'generated' };
    }
}

/** The scene's address for each network of this computer. */
function headsetAccess(addresses: readonly LanAddress[], localUrl: string, { port, certificate, problem, names }: NetworkOpening, key: string): HeadsetAccess {
    const at = (host: string): string => `${certificate === 'none' ? 'http' : 'https'}://${host}:${port}/${key}`;
    const [best, ...others] = addresses.map((entry) => ({ ...entry, url: at(entry.address) }));
    return { url: best?.url ?? localUrl, others, certificate, named: names.map(at), ...(problem ? { problem } : {}) };
}

/** The scene another `codexr` process serves for a project, when it is still alive. */
export function readSceneRecord(sceneFile: string, alive: (pid: number) => boolean = isProcessAlive): SceneRecord | null {
    try {
        const record = JSON.parse(fs.readFileSync(sceneFile, 'utf8')) as SceneRecord;
        return typeof record.url === 'string' && typeof record.pid === 'number' && alive(record.pid) ? record : null;
    } catch {
        return null;
    }
}

