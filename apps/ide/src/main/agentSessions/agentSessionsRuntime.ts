import { agentProcesses, app, BrowserWindow, dialog, net, shell, webContents, type WebContents, type MessageBoxOptions } from '../host/desktop.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENT_SESSION_EVENTS, type ChatExportResult, type InstallDescription, type PendingEditImpactView, type InstructionsDraftView } from '../../shared/agentSession.ts';
import { measureTextImpact } from '@codexr/core/agent-review/metricImpactRunner';
import { instructionsDraft } from './instructionsDraft.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { exportOptions, exportTarget } from './chatExport.ts';
import { JsonKeyValueStore } from '../core/jsonStore.ts';
import { log } from '../log.ts';
import type { AgentProfiles } from '../agents/agentProfiles.ts';
import type { UsageLedger } from '../agents/usageLedger.ts';
import type { TerminalHost } from '../terminal/terminalHost.ts';
import { terminalEnvironment } from '../terminal/pty.ts';
import { isWorkspaceTrusted } from '../trust/workspaceTrust.ts';
import { addFolderChangeListener, currentWorkspaceInfo } from '../workspace/workspaceWindows.ts';
import { AgentCatalog } from './agentCatalog.ts';
import { cachedLinkApps } from '@codexr/core/chat-sync/openInEnvironment';
import { OPEN_ON_CLAUDE_AI_DETAIL, OPEN_ON_CLAUDE_AI_QUESTION, TELEPORT_HINT, isAutoRemoteControlMode } from '@codexr/core/claude-sessions/claudeSessionContinuity';
import { KeyVault } from '../agents/keyVault.ts';
import { safeStorageCipher } from '../agents/safeStorageCipher.ts';
import { AgentInstaller, consentDetail } from './agentInstaller.ts';
import { AgentSessionService, type WindowPort } from './agentSessionService.ts';
import { SessionStore } from './sessionStore.ts';
import { parseSystemNotice } from './systemNotices.ts';
import { AgentFlowFeed } from './agentFlowFeed.ts';
import { ChatSyncWatcher } from './chatSyncWatcher.ts';
import { AgentVoiceChats } from './agentVoiceChats.ts';
import type { ChatSyncToolId } from '@codexr/core/chat-sync/chatSync';
import type { McpServer } from '@agentclientprotocol/sdk';
import { CODEXR_MCP_SERVER_NAME, codexrMcpServerSpec } from './codexrMcpSpec.ts';
import { AGENT_DATA_KINDS, agentDataKindsOfPreferences, agentDataToolsPaused, agentDataVariable } from '@codexr/core/agent-context/agentDataTools';
import { getScenePreferences } from '@codexr/core/charts/scenePreferences';
import { ideContextSources } from './promptContext.ts';
import { runGit } from '../git/gitRunner.ts';
import { McpStateFiles, type FunctionMetricsInput } from './mcpStateFiles.ts';
import { SessionChanges } from '../checkpoints/sessionChanges.ts';
import { toTurnMetricDeltaView, withFunctionDeltas } from '../analysis/metricDelta.ts';
import { measureTurnFunctions } from './turnFunctionDelta.ts';
import type { FunctionMetricsService } from '../problems/functionMetricsService.ts';
import type { FunctionMetricsSnapshot } from '@codexr/core/metrics/functionMetrics';
import type { FileSetMetricsRunner } from '@codexr/core/metrics/fileVersionMeasure';
import type { AnalysisService } from '../analysis/analysisService.ts';
import type { FileMetrics } from '../agents/tools/analysisQueries.ts';
import { errorText } from '../../shared/errorText.ts';
import { decodeText, encodeTextLike } from '../workspace/textEncoding.ts';

/**
 * AF1: builds the agent-first chat service and wires it into the desktop host: the
 * user-data folders, the window of each call (`WindowPort`), workspace trust,
 * the integrated terminal for terminal logins, and the end of windows and of
 * the app. The smoke run keeps its data in a throwaway folder and may not
 * start any agent process.
 */
export interface AgentSessionsRuntime {
    readonly service: AgentSessionService;
    /** The window of an IPC call, as the service addresses it. */
    portOf(contents: WebContents): WindowPort;
    /** Asks the person, in a native dialog the page cannot answer, to confirm a custom agent's command line. */
    confirmCustomAgent(contents: WebContents, commandLine: string): Promise<boolean>;
    /** AF2: the consent to download and install an adapter, in a native dialog showing exactly what. */
    confirmInstall(contents: WebContents, description: InstallDescription): Promise<boolean>;
    /** AF2: the confirmation to remove an adapter the IDE installed. */
    confirmUninstall(contents: WebContents, packageName: string, version: string): Promise<boolean>;
    /** #431: the consent to make a chat reachable from claude.ai (Remote Control). */
    confirmRemoteControl(contents: WebContents): Promise<'once' | 'always' | false>;
    /** #431: the confirmation to run `claude --teleport` for a claude.ai session. */
    confirmImportFromWeb(contents: WebContents, commandLine: string): Promise<boolean>;
    /** #953: the consent to sync the folder's chats with an agent's own tool. */
    /** #523: a system notification for a chat of this window, only while the window is not focused. */
    systemNotify(contents: WebContents, sessionId: unknown, notice: unknown): Promise<boolean>;
    /** #538: writes the chat as Markdown where the person chooses in the system's save dialog; null when cancelled. */
    exportMarkdown(contents: WebContents, sessionId: unknown): Promise<ChatExportResult | null>;
    /** #948: the metric impact of the edit a tool call asks permission for (never rejects for a measuring failure). */
    pendingEditImpact(contents: WebContents, sessionId: unknown, toolCallId: unknown): Promise<PendingEditImpactView>;
    /** #945: the drafting message for AGENTS.md / CLAUDE.md, from this window's folder and open analysis. */
    instructionsDraft(contents: WebContents, file: unknown): Promise<InstructionsDraftView>;
    /** #1004: the chats' worktree folder, where the alternative futures' worktrees go too. */
    readonly worktreeStorageDir: string;
    /** #1004: the Changes view's two-versions measure (#946), for the futures' branch comparison; null without one. */
    readonly measureFiles: FileSetMetricsRunner | null;
}

const MAX_REGISTRY_RESPONSE = 32 * 1024 * 1024;

/**
 * AF2: one registry GET through the host's `net.fetch`, which is Node's fetch
 * in the sidecar: the system's proxy settings do not reach it.
 */
async function fetchRegistryJson(url: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
        const response = await net.fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
        if (!response.ok) {
            throw new Error(`${response.status} ${response.statusText}`.trim());
        }
        const text = await response.text();
        if (text.length > MAX_REGISTRY_RESPONSE) {
            throw new Error('The registry answer is too large.');
        }
        return JSON.parse(text) as unknown;
    } finally {
        clearTimeout(timer);
    }
}

async function ask(contents: WebContents, options: MessageBoxOptions): Promise<number> {
    const owner = BrowserWindow.fromWebContents(contents);
    const { response } = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
    return response;
}

export interface AgentSessionsRuntimeOptions {
    readonly isSmoke: boolean;
    readonly terminal: TerminalHost;
    readonly profiles: AgentProfiles;
    /** AF10: the static folder of a window's Code-XR analysis, handed to the agents' Code-XR MCP server. */
    readonly analysisOutput?: (contents: WebContents) => string | null;
    /** AF9: the window's live analysis, measured before and after each turn. */
    readonly analysis?: Pick<AnalysisService, 'sceneMetrics' | 'turnMetricDelta'> & Partial<Pick<AnalysisService, 'onSceneState'>>;
    /** #520: the window's per-function metrics, snapshotted before each turn and re-measured after it; O22 (#524): also written beside the MCP state file for get_functions. */
    readonly functionMetrics?: Pick<FunctionMetricsService, 'measured' | 'remeasure' | 'setTurnDeltas' | 'turnReviewed'> & Partial<Pick<FunctionMetricsService, 'measureFiles'>> & {
        onSnapshot(listener: (contents: WebContents, snapshot: FunctionMetricsInput | null) => void): () => void;
    };
    /** #523: the usage ledger (Agents > Usage and budget), where ACP chats' reported costs are recorded. */
    readonly usage?: Pick<UsageLedger, 'record'>;
    /** #456: reads and stores the user's `agents.claude.remoteControl` setting. Absent (the smoke run), chats never start with it. */
    /** #770: the user's `agents.rememberDecisions` setting (absent: on). */
    readonly rememberDecisions?: () => Promise<boolean>;
    /** #953: reads and stores the user's `agents.chatSync.<tool>` settings. Absent (the smoke run), nothing syncs. */
    readonly chatSyncSetting?: {
        get(tool: ChatSyncToolId): Promise<unknown>;
        set(tool: ChatSyncToolId, on: boolean): Promise<void>;
    };
    readonly claudeRemoteControlSetting?: {
        get(): Promise<unknown>;
        set(mode: 'always' | 'never'): Promise<void>;
    };
    /**
     * #824: the MCP servers the person turned on for this agent (Connectors),
     * as ACP specs with their secrets resolved in this process. `taken` are
     * the names already used in the chat (the IDE's own server).
     */
    readonly personMcpServers?: (agentRef: string, agentCapabilities: unknown, taken: readonly string[]) => Promise<readonly McpServer[]>;
}

/** #948: how long the impact of a pending edit may take; the permission card never waits for it. */
const EDIT_IMPACT_TIMEOUT_MS = 15_000;
/** How long the metric delta waits for the scene to catch up with a turn's edits. */
const METRIC_DELTA_TIMEOUT_MS = 30_000;
/** #520: how long re-measuring a turn's files may take before its function delta is given up. */
const FUNCTION_DELTA_TIMEOUT_MS = 20_000;

/** #1215: CODEXR_AGENT_DATA of the chats' server, from the person's Settings > AI Data (the core's scene preferences). */
function ideAgentData(): string {
    const kinds = agentDataKindsOfPreferences(getScenePreferences());
    return agentDataVariable((kind) => kinds.includes(kind));
}

/** The chats get the Code-XR MCP server unless the data tools are paused and every kind of data is off. */
function codexrServerOffered(): boolean {
    return !agentDataToolsPaused() || AGENT_DATA_KINDS.some((kind) => agentDataKindsOfPreferences(getScenePreferences()).includes(kind));
}

export function startAgentSessions(options: AgentSessionsRuntimeOptions): AgentSessionsRuntime {
    const userData = options.isSmoke ? path.join(os.tmpdir(), `codexr-ide-smoke-agent-sessions-${process.pid}`) : app.getPath('userData');
    const dir = path.join(userData, 'agent-sessions');
    const worktreeStorageDir = path.join(userData, 'worktrees');
    const packagesDir = path.join(userData, 'agent-packages');
    const catalog = new AgentCatalog({
        packagesDir,
        store: new JsonKeyValueStore(path.join(dir, 'agents.json')),
        env: process.env,
        platform: process.platform,
        execPath: process.execPath,
        builtinProfiles: () => options.profiles.list(),
        // #312: the IDE's own local-model agent, run like the Code-XR MCP server (the IDE's own Node).
        localAgentScript: path.join(app.getAppPath(), 'out', 'localAgent', 'index.cjs'),
        // #313: local models' keys (most need none) in the OS secret store, beside the chats.
        localKeys: new KeyVault(path.join(dir, 'local-model-keys.json'), safeStorageCipher()),
        // #297: API keys given to one agent, encrypted by the OS secret store like the built-in agent's keys.
        secrets: new KeyVault(path.join(dir, 'agent-keys.json'), safeStorageCipher()),
    });

    const ports = new Map<number, WindowPort>();
    const portOf = (contents: WebContents): WindowPort => {
        let port = ports.get(contents.id);
        if (!port) {
            const id = contents.id;
            port = {
                id,
                send: (message) => {
                    if (!contents.isDestroyed()) {
                        contents.send(AGENT_SESSION_EVENTS.message, message);
                    }
                },
                isDestroyed: () => contents.isDestroyed(),
            };
            ports.set(id, port);
            // A window's agents stop with it: closed, crashed or reloaded (a reloaded page lost its chat views).
            contents.once('destroyed', () => {
                ports.delete(id);
                service.windowClosed(id);
            });
            contents.on('render-process-gone', () => service.windowClosed(id));
        }
        return port;
    };
    const contentsOf = (port: WindowPort): WebContents | null => {
        const contents = webContents.fromId(port.id);
        return contents && !contents.isDestroyed() ? contents : null;
    };

    /** The window that has `root` open (the chat's owner for the analysis). */
    const windowOf = (root: string): WebContents | null =>
        webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && currentWorkspaceInfo(contents)?.root === root) ?? null;
    /** #520: kept or undone files stop showing the last turn's delta in their lenses. */
    const reviewed = (root: string, paths: readonly string[] | 'all'): void => {
        const owner = windowOf(root);
        if (owner) {
            options.functionMetrics?.turnReviewed(owner, root, paths);
        }
    };
    // AF5/AF6: snapshots in shadow repositories outside every project, review bases per chat.
    const changes = new (class extends SessionChanges {
        override async keep(sessionId: string, root: string, paths: readonly string[] | 'all'): Promise<void> {
            await super.keep(sessionId, root, paths);
            reviewed(root, paths);
        }
        override async undo(sessionId: string, root: string, paths: readonly string[] | 'all'): Promise<string[]> {
            const written = await super.undo(sessionId, root, paths);
            reviewed(root, written);
            return written;
        }
        override async restoreCheckpoint(root: string, checkpointId: string): Promise<string[]> {
            const written = await super.restoreCheckpoint(root, checkpointId);
            reviewed(root, written);
            return written;
        }
    })({
        storageDir: path.join(userData, 'checkpoints'),
        bases: new JsonKeyValueStore(path.join(dir, 'review.json')),
    });
    /** AF9: per chat, the scene's metrics, the function metrics (#520) and the checkpoint taken when its running turn started. */
    const turnStarts = new Map<string, { readonly metrics: FileMetrics[] | null; readonly functions: FunctionMetricsSnapshot | null; readonly checkpointId: string | null }>();

    const measureTurn = async (sessionId: string, root: string, turnId: string): Promise<void> => {
        const start = turnStarts.get(sessionId);
        turnStarts.delete(sessionId);
        const owner = windowOf(root);
        if (!start?.checkpointId || !owner || (!start.metrics && !start.functions)) {
            return;
        }
        const changed = await changes.changedSince(root, start.checkpointId);
        if (changed.length === 0) {
            return;
        }
        const metrics = start.metrics;
        const scene = metrics && options.analysis
            ? options.analysis.turnMetricDelta(owner, metrics, changed, { timeoutMs: METRIC_DELTA_TIMEOUT_MS }).then(({ report }) => toTurnMetricDeltaView(report))
            : Promise.resolve(null);
        const functionMetrics = options.functionMetrics;
        const functions = functionMetrics
            ? measureTurnFunctions({
                baseline: start.functions,
                root,
                changed,
                remeasure: (files, signal) => functionMetrics.remeasure(owner, root, files, signal),
                exists: (file) => fs.promises.stat(file).then((stat) => stat.isFile(), () => false),
                timeoutMs: FUNCTION_DELTA_TIMEOUT_MS,
            }).catch((error: unknown) => {
                log.warn(`[agent] Could not measure the functions of the turn: ${String(error)}`);
                return null;
            })
            : Promise.resolve(null);
        const [sceneView, deltas] = await Promise.all([scene, functions]);
        if (deltas && !owner.isDestroyed()) {
            functionMetrics?.setTurnDeltas(owner, root, deltas);
        }
        const view = withFunctionDeltas(sceneView, deltas);
        if (view) {
            service.attachMetricDelta(sessionId, turnId, view);
        }
    };

    // O22 (#524): the live analysis state each chat's Code-XR MCP server reads on every call,
    // so a chat started before the analysis finished (or across a refresh) sees the current one.
    const mcpState = new McpStateFiles({ dir: path.join(dir, 'mcp-state'), onError: (message) => log.warn(`[agent] ${message}`) });
    mcpState.reset();
    options.analysis?.onSceneState?.((folder, state) => {
        void mcpState.update(folder, state);
    });
    /** The folder each window's last function snapshot described (a cleared snapshot names none). */
    const metricsRoots = new Map<number, string>();
    options.functionMetrics?.onSnapshot((contents, snapshot) => {
        const root = snapshot?.root ?? metricsRoots.get(contents.id);
        if (snapshot) {
            metricsRoots.set(contents.id, snapshot.root);
        } else {
            metricsRoots.delete(contents.id);
        }
        if (root) {
            void mcpState.updateFunctions(root, snapshot);
        }
    });

    // Agent Flow (#319): every chat is a live trace source of the XR scene.
    const agentFlow = new AgentFlowFeed(Date.now, {
        hiddenFile: path.join(dir, 'agent-flow-hidden-sessions.json'),
        // #601: the Code-XR MCP server every chat gets (AF10) is a planet of the scene from the chat's first event.
        // #1120: no server while the agents' data tools are paused, so no planet either; #1215: unless some data is allowed.
        mcpServers: (root) => (root && codexrServerOffered() ? [CODEXR_MCP_SERVER_NAME] : []),
    });
    const usage = options.usage;
    let chatSyncWatcher: ChatSyncWatcher<{ readonly window: WindowPort; readonly root: string }> | null = null;
    const service: AgentSessionService = new AgentSessionService({
        review: changes,
        agentFlow,
        // #523: what ACP agents report they spent, as reported cost beside the built-in agent's calls.
        ...(usage ? {
            recordCost: (call) => {
                usage.record({ ...call, inputTokens: 0, outputTokens: 0 }).catch((error: unknown) => log.warn(`[agent] Could not record an agent's cost: ${String(error)}`));
            },
        } : {}),
        beforePrompt: async (sessionId, root) => {
            const checkpoint = await changes.beforePrompt(sessionId, root);
            const owner = options.analysis || options.functionMetrics ? windowOf(root) : null;
            const metrics = owner && options.analysis ? await options.analysis.sceneMetrics(owner).catch(() => null) : null;
            const functions = owner ? (options.functionMetrics?.measured(owner) ?? null) : null;
            turnStarts.set(sessionId, { metrics, functions, checkpointId: checkpoint?.checkpointId ?? null });
            return checkpoint;
        },
        afterTurn: async (sessionId, root, turnId) => {
            // The delta waits for the scene to refresh: it never holds the chat up.
            void measureTurn(sessionId, root, turnId).catch((error: unknown) => log.warn(`[agent] Could not measure the turn: ${String(error)}`));
            return changes.afterTurn(sessionId, root);
        },
        catalog,
        // The smoke run may not download anything: no installer, so every install call is refused.
        ...(options.isSmoke ? {} : { installer: new AgentInstaller({ packagesDir, fetchJson: fetchRegistryJson, env: process.env, platform: process.platform, arch: process.arch }) }),
        store: new SessionStore(dir),
        // #942 (M1): the snoozed chats, beside the chat store.
        snoozes: new JsonKeyValueStore(path.join(dir, 'snoozes.json')),
        decisions: new JsonKeyValueStore(path.join(dir, 'permissions.json')),
        ...(options.rememberDecisions ? { rememberDecisions: options.rememberDecisions } : {}),
        ...(options.chatSyncSetting ? {
            chatSync: {
                // #985: on unless the person turned it off.
                enabled: async (tool: ChatSyncToolId) => (await options.chatSyncSetting?.get(tool)) !== false,
                set: (tool: ChatSyncToolId, on: boolean) => options.chatSyncSetting?.set(tool, on) ?? Promise.resolve(),
                changed: () => chatSyncWatcher?.poke(),
                dismissed: new JsonKeyValueStore(path.join(dir, 'chat-sync.json')),
            },
        } : {}),
        // #984: Open in lists Claude Code for VS Code and the Codex app only where they are installed.
        openInApps: cachedLinkApps({ home: os.homedir(), platform: process.platform }),
        ...(options.claudeRemoteControlSetting ? {
            claudeRemoteControl: {
                mode: async () => {
                    const value = await options.claudeRemoteControlSetting?.get();
                    return isAutoRemoteControlMode(value) ? value : 'ask';
                },
                remember: (mode: 'always' | 'never') => options.claudeRemoteControlSetting?.set(mode) ?? Promise.resolve(),
            },
        } : {}),
        rootOf: (port) => {
            const contents = contentsOf(port);
            return contents ? (currentWorkspaceInfo(contents)?.root ?? null) : null;
        },
        isTrusted: (port) => {
            const contents = contentsOf(port);
            return contents ? isWorkspaceTrusted(contents) : false;
        },
        // The main process holds no editor buffers (they live in the renderer's Monaco
        // models), so agents read the saved file; unsaved edits stay the person's own.
        readText: async (file) => decodeText(await fs.promises.readFile(file)),
        // Written straight to disk: the explorer's and the editor's file watchers
        // reload clean tabs and mark edited ones as changed on disk.
        writeText: async (file, content) => {
            await fs.promises.mkdir(path.dirname(file), { recursive: true });
            await fs.promises.writeFile(file, encodeTextLike(content, await fs.promises.readFile(file).catch(() => null)));
        },
        openTerminal: async (port, request) => {
            const contents = contentsOf(port);
            if (!contents) {
                throw new Error('The window closed.');
            }
            let markExited: (code: number) => void = () => undefined;
            const exited = new Promise<number>((resolve) => {
                markExited = resolve;
            });
            // #297: the login program itself runs in the terminal, with no shell between:
            // nothing is typed into the person's shell, so no quoting or start-up race.
            const created = await options.terminal.runProgram(
                contents,
                {
                    file: request.command,
                    args: request.args,
                    env: { ...terminalEnvironment(process.env), ...request.env },
                    name: request.title,
                },
                request.cwd,
                request.cols,
                request.rows,
                { onExit: (_id, exitCode) => markExited(exitCode) },
            );
            return { terminal: { terminal: created, title: request.title, command: [request.command, ...request.args].join(' ') }, exited };
        },
        // AF10: every chat gets the Code-XR MCP server, so the agent can query the
        // project's metrics, hotspots, dependencies and evolution itself.
        mcpServers: async (root, agent) => {
            const own: McpServer[] = [];
            // #1120: the agents' data tools are paused: the chats get no Code-XR MCP server,
            // #1215: unless the person lets them ask for some data (Settings > AI Data), and then only that.
            if (root && codexrServerOffered()) {
                const owner = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && currentWorkspaceInfo(contents)?.root === root);
                const analysisDir = owner ? (options.analysisOutput?.(owner) ?? null) : null;
                // O22 (#524): until the state file is written, the server falls back to `--analysis`.
                void mcpState.ensure(root, analysisDir);
                own.push(codexrMcpServerSpec({ execPath: process.execPath, appPath: app.getAppPath(), root, analysisDir, stateFile: mcpState.stateFile(root), isPackaged: app.isPackaged, agentData: ideAgentData() }));
            }
            // #824: then the servers the person turned on for this agent, never named like the IDE's own.
            // A failure there must not cost the chat the IDE's own server.
            const person = options.personMcpServers
                ? await options.personMcpServers(agent.agentRef, agent.agentCapabilities, own.map((server) => server.name)).catch((error: unknown) => {
                    log.warn(`[agent] The MCP servers chosen for ${agent.agentRef} could not be resolved: ${errorText(error)}`);
                    return [];
                })
                : [];
            return [...own, ...person];
        },
        // #522/#528: @hotspots, @metrics, @diff and the prompt library's placeholders, from the
        // analysis of the window that has the project open and from git in the chat's folder.
        contextSources: ideContextSources((root) => {
            const owner = windowOf(root);
            return owner ? (options.analysisOutput?.(owner) ?? null) : null;
        }, runGit),
        // #946: the Changes view's "Compare against": git in the chat's folder, both versions measured in one backend run.
        ...(options.functionMetrics?.measureFiles ? { branchCompare: { git: runGit, measure: options.functionMetrics.measureFiles.bind(options.functionMetrics) } } : {}),
        // AF12: chats started in a worktree get it here, outside every project.
        worktreeStorageDir,
        spawnAllowed: !options.isSmoke,
        probeDir: path.join(dir, 'probe'),
        homeDir: os.homedir(),
        openExternal: (url) => shell.openExternal(url),
        terminalEnv: { ...terminalEnvironment(process.env), CI: '1', NO_COLOR: '1', GIT_PAGER: 'cat', PAGER: 'cat' },
        // O22 (#524): the core kills what agents ran if this process dies.
        agentProcesses,
        log: (line) => log.info(`[agent] ${line}`),
    });

    // A window that opens another folder stops the agents of its previous folder's chats.
    addFolderChangeListener((contents, root) => {
        service.folderChanged(contents.id, root);
        chatSyncWatcher?.poke();
    });

    // #953: sync with the agents' own tools, for the folders with sync on (timestamps only; the agent reads its files).
    const chatSyncSetting = options.chatSyncSetting;
    chatSyncWatcher = chatSyncSetting && !options.isSmoke
        ? new ChatSyncWatcher({
            targets: () => service.syncTargets(),
            enabled: async (tool) => (await chatSyncSetting.get(tool)) === true,
            sync: (target, tool) => service.syncChats(target.window, `acp:${tool}`),
            log: (line) => log.info(`[agent] ${line}`),
        })
        : null;
    chatSyncWatcher?.start();

    // #1159: the scene's microphone talks to the open chats; what the agent says goes back to the scene.
    if (!options.isSmoke) {
        const voiceChats = new AgentVoiceChats({
            chats: () => service.voiceChats(),
            prompt: (chat, text) => service.prompt(chat.window, chat.sessionId, text, []),
            messages: (sessionId) => service.turnMessages(sessionId),
            log: (line) => log.info(`[agent] ${line}`),
        });
        voiceChats.start();
        app.once('will-quit', () => void voiceChats.stop());
    }

    // #523: a click on a chat's system notification (the core focused the window): the window opens the chat.
    app.on('notification-click', (_event: unknown, win: BrowserWindow, chat: string | null) => {
        if (chat && !win.isDestroyed() && service.ownsChat(portOf(win.webContents), chat)) {
            portOf(win.webContents).send({ kind: 'open-chat', sessionId: chat });
        }
    });

    return {
        service,
        portOf,
        worktreeStorageDir,
        measureFiles: options.functionMetrics?.measureFiles ? options.functionMetrics.measureFiles.bind(options.functionMetrics) : null,
        async systemNotify(contents, sessionId, input) {
            const win = BrowserWindow.fromWebContents(contents);
            const notice = parseSystemNotice(input);
            if (!win || !notice || win.isFocused() || !service.ownsChat(portOf(contents), sessionId)) {
                return false;
            }
            try {
                await win.showNotification({ ...notice, chat: sessionId as string });
                return true;
            } catch (error) {
                log.warn(`[agent] Could not show a system notification: ${String(error)}`);
                return false;
            }
        },
        async pendingEditImpact(contents, sessionId, toolCallId) {
            const edit = await service.pendingEdit(portOf(contents), sessionId, toolCallId);
            if (!edit) {
                return { status: 'none' };
            }
            if (edit.after === null) {
                return { status: 'stale' };
            }
            const metrics = options.functionMetrics;
            if (!metrics?.measureFiles) {
                return { status: 'unavailable', reason: 'error' };
            }
            // #946's two-versions run: a child process (the backend), so neither the window nor this process waits on it.
            return measureTextImpact({ path: edit.relativePath, before: edit.before, after: edit.after, timeoutMs: EDIT_IMPACT_TIMEOUT_MS, run: metrics.measureFiles.bind(metrics) });
        },
        async instructionsDraft(contents, file) {
            const root = currentWorkspaceInfo(contents)?.root;
            if (!root) {
                throw new Error('Open a folder to draft its instructions.');
            }
            return instructionsDraft(root, options.analysisOutput?.(contents) ?? null, file);
        },
        async exportMarkdown(contents, sessionId) {
            // The text is rendered here from the stored chat, never taken from the page; the page only names the chat.
            const exported = await service.transcriptMarkdown(portOf(contents), sessionId, exportOptions());
            const owner = BrowserWindow.fromWebContents(contents);
            const options = { title: t('chat.exportDialogTitle'), defaultPath: path.join(exported.root, exported.fileName), filters: [{ name: 'Markdown', extensions: ['md'] }] };
            const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
            if (result.canceled || !result.filePath) {
                return null;
            }
            const target = exportTarget(result.filePath, (file) => fs.existsSync(file));
            await fs.promises.writeFile(target, exported.text, 'utf8');
            return { path: target };
        },
        async confirmInstall(contents, description) {
            const update = description.installedVersion !== null;
            const response = await ask(contents, {
                type: 'question',
                title: update ? `Update ${description.agentName}` : `Install ${description.agentName}`,
                message: update
                    ? `Update ${description.agentName} from ${description.installedVersion ?? '?'} to ${description.version}?`
                    : `Download and install ${description.agentName} (${description.packageName}@${description.version})?`,
                detail: consentDetail(description),
                buttons: [update ? 'Update' : 'Install', 'Cancel'],
                defaultId: 1,
                cancelId: 1,
            });
            return response === 0;
        },
        async confirmUninstall(contents, packageName, version) {
            const response = await ask(contents, {
                type: 'warning',
                title: 'Remove coding agent',
                message: `Remove ${packageName}@${version}?`,
                detail: `It is deleted from ${packagesDir}. Your sign-in, settings and chats are kept; you can install it again at any time.`,
                buttons: ['Remove', 'Cancel'],
                defaultId: 1,
                cancelId: 1,
            });
            return response === 0;
        },
        async confirmRemoteControl(contents) {
            // #986: asked only while agents.claude.remoteControl is "ask"; "Every chat" stores "always".
            const response = await ask(contents, {
                type: 'question',
                title: 'Open on claude.ai',
                message: OPEN_ON_CLAUDE_AI_QUESTION,
                detail: OPEN_ON_CLAUDE_AI_DETAIL,
                buttons: ['This chat', 'Every chat', 'Cancel'],
                defaultId: 0,
                cancelId: 2,
            });
            return response === 0 ? 'once' : response === 1 ? 'always' : false;
        },
        async confirmImportFromWeb(contents, commandLine) {
            const response = await ask(contents, {
                type: 'question',
                title: 'Import from claude.ai',
                message: 'Bring this claude.ai/code session into the folder?',
                detail: `${TELEPORT_HINT}\n\nA terminal runs: ${commandLine}`,
                buttons: ['Import', 'Cancel'],
                defaultId: 1,
                cancelId: 1,
            });
            return response === 0;
        },
        async confirmCustomAgent(contents, commandLine) {
            const owner = BrowserWindow.fromWebContents(contents);
            const confirm: MessageBoxOptions = {
                type: 'warning',
                title: 'Add coding agent',
                message: 'Save this coding agent?',
                detail: `Chats with it will start this command in your project folder, with your permissions:\n\n${commandLine}\n\nOnly add agents you trust.`,
                buttons: ['Save Agent', 'Cancel'],
                defaultId: 1,
                cancelId: 1,
            };
            const { response } = owner ? await dialog.showMessageBox(owner, confirm) : await dialog.showMessageBox(confirm);
            return response === 0;
        },
    };
}
