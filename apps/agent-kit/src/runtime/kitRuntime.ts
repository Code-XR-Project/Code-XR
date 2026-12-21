import * as fs from 'node:fs';
import * as path from 'node:path';
import { AgentActionError, type AgentActions, type AnalysisDepth, type AnalyzeRequest, type SceneInfo } from '@codexr/core/agent-context/agentActions';
import { NO_SCENE_STATE, writeLiveState } from '@codexr/core/agent-context/analysisState';
import { AnalysisOrchestrator } from '@codexr/core/analysis/analysisOrchestrator';
import { AnalysisConfigurationStorage } from '@codexr/core/analysis/configuration/analysisConfigurationStorage';
import { UnifiedSessionRegistry } from '@codexr/core/analysis/session/sessionRegistry';
import { initializeSettingsAccessors } from '@codexr/core/charts/settings/settingsAccessors';
import { CollaborationProfileManager } from '@codexr/core/collaboration/collaborationProfileManager';
import { EXTENSION_MODE, type CoreContext } from '@codexr/core/host/hostPaths';
import { initializeHost } from '@codexr/core/host/hostRegistry';
import { PythonEnvStorage } from '@codexr/core/python-env/pythonEnvStorage';
import { VenvManager } from '@codexr/core/python-env/venvManager';
import { revealInScene } from '@codexr/core/server/analysis/sceneReveal';
import { setLaunchNotifier } from '@codexr/core/server/launchNotifier';
import { setServerBindHost } from '@codexr/core/server/serverBindHost';
import { ServerControl } from '@codexr/core/server/serverControl';
import { ServerSettingsManager } from '@codexr/core/server/serverSettingsManager';
import { attachLogTarget, setVerboseLogging } from '@codexr/platform/logging/sink';
import type { HeadlessHost } from '../host/headlessHost';
import type { ProjectPaths } from '../host/kitPaths';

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
}

interface RunningScene extends SceneRecord {
    readonly request: AnalyzeRequest;
}

const isInside = (parent: string, child: string): boolean => {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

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
    private revision = 0;
    private pendingLaunch: ((launch: { url: string; serverId: string }) => void) | null = null;
    /** One analysis at a time: a second call waits for the first. */
    private queue: Promise<unknown> = Promise.resolve();

    public constructor(options: KitRuntimeOptions) {
        this.options = options;
        const host = options.host;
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
        await writeLiveState(this.options.paths.stateFile, NO_SCENE_STATE);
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
        const run = this.queue.then(() => this.runAnalysis(request));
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
        await this.stopScene();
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
        };
        await this.publish();
        const opened = request.open ? await this.options.host.openExternal(this.scene.url) : false;
        return this.info(opened);
    }

    public async refresh(): Promise<SceneInfo> {
        const previous = this.scene;
        if (!previous) {
            throw new AgentActionError('No Code-XR analysis is running yet. Call analyze_project first.');
        }
        return this.analyze({ ...previous.request, open: false, setupPython: false });
    }

    public async openScene(options: { readonly open: boolean }): Promise<SceneInfo> {
        await this.ready;
        if (!this.scene) {
            throw new AgentActionError('No Code-XR scene is running yet. Call analyze_project first.', { expected: true });
        }
        return this.info(options.open ? await this.options.host.openExternal(this.scene.url) : false);
    }

    public async focusFile(file: string, options: { readonly open: boolean }): Promise<SceneInfo> {
        await this.ready;
        const scene = this.scene;
        if (!scene) {
            throw new AgentActionError('No Code-XR scene is running yet. Call analyze_project first.', { expected: true });
        }
        const absolute = resolveTarget(this.options.root, file, 'file');
        if (!isInside(scene.target, absolute)) {
            throw new AgentActionError(`${file} is outside the analysed folder ${scene.target}.`);
        }
        const opened = options.open ? await this.options.host.openExternal(scene.url) : false;
        const reveal = (): number => revealInScene(absolute, [scene.serverId], { fly: true });
        reveal();
        // A page opened just now joins the scene's room a moment later; ask it again then.
        if (opened) {
            for (const delay of [3000, 7000]) {
                setTimeout(reveal, delay).unref();
            }
        }
        return this.info(opened);
    }

    /** Stops the running scene, if any, and tells the read tools that no analysis is open. */
    public async stopScene(): Promise<void> {
        const scene = this.scene;
        this.scene = null;
        if (scene) {
            await ServerControl.stopServer(scene.serverId, { silent: true }).catch(() => false);
        }
        await this.publish();
    }

    public async dispose(): Promise<void> {
        await this.ready.catch(() => undefined);
        await this.stopScene();
        await ServerControl.stopAllServers().catch(() => undefined);
    }

    private info(opened: boolean): SceneInfo {
        const scene = this.scene as RunningScene;
        return { url: scene.url, target: scene.target, analysisDir: scene.analysisDir, depth: scene.depth, files: scene.files, opened };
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
            const { request: _request, ...record } = scene;
            await fs.promises.writeFile(sceneFile, JSON.stringify(record, null, 2));
        } else {
            await fs.promises.rm(sceneFile, { force: true });
        }
    }
}

/** The scene another `codexr` process serves for a project, when it is still alive. */
export function readSceneRecord(sceneFile: string, alive: (pid: number) => boolean = isAlive): SceneRecord | null {
    try {
        const record = JSON.parse(fs.readFileSync(sceneFile, 'utf8')) as SceneRecord;
        return typeof record.url === 'string' && typeof record.pid === 'number' && alive(record.pid) ? record : null;
    } catch {
        return null;
    }
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}
