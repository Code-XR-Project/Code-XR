import type { RevealInSceneRequestOptions } from '../shared/riskLens.ts';
import type { BriefingTheme } from '../shared/briefing.ts';
import type { AskFileRequest } from '../shared/askFile.ts';
import type { ColorTheme, SettingScope, SettingValue } from '../shared/settings.ts';
import type { UserKeybinding } from '../shared/keybindings.ts';
import type { OutputChannelId } from '../shared/output.ts';
import type { FunctionMetricsSnapshot } from '../shared/problems.ts';
import type { SceneHighlightRequest } from '../shared/sceneHighlight.ts';
import { IDE_COMMANDS, IPC_CHANNELS, IPC_EVENTS, type AnalysisKind, type AutoStartMode, type BenchReport, type CodeXRApi, type HostNotification, type IdeCommand, type KeybindingsReport, type OutputAppended, type ProgressEvent, type PythonEnvStatus, type SceneAddress, type SceneBounds, type SceneFilesEvent, type SceneInfo, type SceneLoadEvent, type SceneUpdatedEvent, type SceneOpenInEditorEvent, type SceneNoteEvent, type SceneRefactorEvent, type SceneShareEvent, type SearchDoneEvent, type SearchFileEvent, type SearchQuery, type SettingsReport, type TerminalDataEvent, type TerminalExitEvent, type Unsubscribe, type WatchedEntry, type WorkspaceInfo, type WorkspaceTrustInfo } from '../shared/api.ts';
import { GIT_IPC_CHANNELS, GIT_IPC_EVENTS } from '../shared/git.ts';
import { AUTOMATION_IPC_CHANNELS, AUTOMATION_IPC_EVENTS, type AutomationInput, type AutomationsSnapshot } from '../shared/automations.ts';
import { FUTURES_IPC_CHANNELS, FUTURES_IPC_EVENTS, type FuturesBoardState, type FuturesStartInput } from '../shared/futures.ts';
import { AGENT_IPC_CHANNELS, AGENT_IPC_EVENTS, type AgentChatEvent, type AgentProfileInput, type ApprovalDecision, type EditReviewResult, type ChatAttachment, type McpServerInput, type ModelPrice, type BudgetSettings, type ProviderInput } from '../shared/agents.ts';
import { AGENT_SESSION_CHANNELS, AGENT_SESSION_EVENTS, type AcpAgentDefinition, type AgentSessionMessage, type ImportableSession, type LocalModelInput, type PromptAttachment, type SystemNoticeRequest } from '../shared/agentSession.ts';
import { TASK_IPC_CHANNELS, TASK_IPC_EVENTS, type TaskFinished } from '../shared/tasks.ts';
import { DICTATION_IPC_CHANNELS, DICTATION_IPC_EVENTS, type DictationWireMessage } from '../shared/dictation.ts';
import { EXPERIMENT_IPC_CHANNELS, EXPERIMENT_IPC_EVENTS, type ExperimentStatus, type ExperimentViewMessage, type ExperimentViewModel, type RendererExperimentEvent } from '../shared/experiment.ts';
import type { HostUiEvent } from '../shared/extensionHostProtocol.ts';
import type { DocumentEvent, ProvideRequest } from '../shared/extensionLanguageProtocol.ts';
import type { ViewRequest } from '../shared/extensionViewsProtocol.ts';
import type { WebviewWorkbenchEvent } from '../shared/extensionWebviewProtocol.ts';
import { EXTENSION_IPC_CHANNELS, EXTENSION_IPC_EVENTS, type ExtensionsChangedEvent, type ExtensionLogEvent, type GalleryQuery } from '../shared/extensions.ts';
import { DEBUG_IPC_CHANNELS, DEBUG_IPC_EVENTS, type DebugEvent, type DebugStepKind } from '../shared/debug.ts';
import { CODEXR_IPC_CHANNELS, CODEXR_IPC_EVENTS, type AnalysisAction, type AnalysisInfo, type CodeXrSettings, type CodeXrSettingsPatch, type SceneClosedEvent, type SceneModeEvent, type ServerAction, type ServersSnapshot } from '../shared/codexr.ts';
import { PREVIEW_IPC_CHANNELS, PREVIEW_IPC_EVENTS, type PreviewAction, type PreviewBounds, type PreviewEvent } from '../shared/preview.ts';
import { LSP_IPC_CHANNELS, LSP_IPC_EVENTS, type LspDiagnosticsEvent, type LspLanguage, type LspRequestMethod } from '../shared/lsp.ts';
import { orderedInput } from './orderedInput.ts';
import { shareInFlightReads, type SharedReadRules } from './sharedReads.ts';

const KNOWN_COMMANDS: ReadonlySet<string> = new Set(IDE_COMMANDS);

/**
 * What the API needs from the shell (#481): call a channel, hear an event.
 * The bridge (index.ts) passes Tauri's invoke and a channel of events.
 * Listeners get the payload only, never a shell event object.
 */
export interface IpcAdapter {
    /**
     * Typed `Promise<any>`: each member of
     * CodeXRApi states its own result type, as it always did.
     */
    invoke(channel: string, ...args: unknown[]): Promise<any>;
    /** Subscribes to a main-to-renderer event; the returned function unsubscribes. */
    on<T>(channel: string, listener: (payload: T) => void): Unsubscribe;
}

/** Calls that open or close a folder: every shared read depends on it. */
const FOLDER_CALLS: readonly string[] = [IPC_CHANNELS.workspaceOpenFolder, IPC_CHANNELS.workspaceOpenRecent, IPC_CHANNELS.workspaceCloseFolder, IPC_CHANNELS.workspaceSetTrust];
/** Calls that write the folder's files (`.vscode/settings.json`, `.vscode/launch.json`). */
const FILE_WRITES: readonly string[] = [
    IPC_CHANNELS.workspaceWriteFile, IPC_CHANNELS.workspaceSaveAs, IPC_CHANNELS.workspaceCreateEntry, IPC_CHANNELS.workspaceRename,
    IPC_CHANNELS.workspaceTrash, IPC_CHANNELS.workspaceMoveEntry, IPC_CHANNELS.workspaceCopyEntry, IPC_CHANNELS.workspaceReplaceInFiles,
];

/** #519: the reads the page repeats while it starts, and what makes a pending one stale. */
export const SHARED_READS: SharedReadRules = {
    reads: {
        [IPC_CHANNELS.settingsGet]: { calls: [...FOLDER_CALLS, ...FILE_WRITES], events: [IPC_EVENTS.settingsChanged] },
        [AGENT_SESSION_CHANNELS.listProjects]: { calls: FOLDER_CALLS, events: [AGENT_SESSION_EVENTS.message] },
        [EXTENSION_IPC_CHANNELS.extensionsList]: { calls: FOLDER_CALLS, events: [EXTENSION_IPC_EVENTS.extensionsChanged] },
        [AGENT_IPC_CHANNELS.agentsListProviders]: { calls: FOLDER_CALLS },
        [DEBUG_IPC_CHANNELS.debugConfigurations]: { calls: [...FOLDER_CALLS, ...FILE_WRITES], events: [IPC_EVENTS.workspaceFilesChanged] },
    },
    dropAllOn: [IPC_EVENTS.workspaceChanged, IPC_EVENTS.workspaceTrustChanged],
};

/**
 * The only bridge between the sandboxed renderer and the rest of the IDE.
 *
 * It builds the frozen, typed object exposed as `window.codexr`. It never
 * exposes the shell's IPC itself, a generic `invoke(channel)` or any Node API:
 * each member maps to exactly one allow-listed channel, so the renderer cannot
 * reach a channel that is not in `IPC_CHANNELS`. The bridge (index.ts) builds
 * it in the page.
 *
 * It may import src/shared only: everything it imports is bundled into the
 * bridge script.
 */
export function createCodexrApi(shell: IpcAdapter): CodeXRApi {
    // #519: the start-up's repeated reads share one call while it is in flight (sharedReads.ts).
    const ipc = shareInFlightReads(shell, SHARED_READS);
    // #489: one call at a time per terminal, so keystrokes cannot overtake each other on the way to the pty.
    const terminalInput = orderedInput((id, data) => ipc.invoke(IPC_CHANNELS.terminalInput, id, data));
    return Object.freeze({
        // The AI agent hub: a stored API key never comes back through here.
        agents: Object.freeze({
            secretStore: () => ipc.invoke(AGENT_IPC_CHANNELS.agentsSecretStore),
            listProviders: () => ipc.invoke(AGENT_IPC_CHANNELS.agentsListProviders),
            saveProvider: (input: ProviderInput, id?: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsSaveProvider, input, id),
            removeProvider: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsRemoveProvider, id),
            testProvider: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsTestProvider, id),
            listAgents: () => ipc.invoke(AGENT_IPC_CHANNELS.agentsListAgents),
            saveAgent: (input: AgentProfileInput, id?: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsSaveAgent, input, id),
            removeAgent: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsRemoveAgent, id),
            listSessions: () => ipc.invoke(AGENT_IPC_CHANNELS.agentsListSessions),
            getSession: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsGetSession, id),
            createSession: (agentId: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsCreateSession, agentId),
            renameSession: (id: string, title: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsRenameSession, id, title),
            deleteSession: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsDeleteSession, id),
            exportSession: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsExportSession, id),
            send: (sessionId: string, text: string, attachments?: readonly ChatAttachment[]) => ipc.invoke(AGENT_IPC_CHANNELS.agentsSend, sessionId, text, attachments ?? []),
            stop: (sessionId: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsStop, sessionId),
            onChat: (listener: (event: AgentChatEvent) => void) => ipc.on(AGENT_IPC_EVENTS.agentsChat, listener),
            tools: () => ipc.invoke(AGENT_IPC_CHANNELS.agentsTools),
            approve: (requestId: string, decision: ApprovalDecision) => ipc.invoke(AGENT_IPC_CHANNELS.agentsApprove, requestId, decision),
            resolveReview: (requestId: string, result: EditReviewResult) => ipc.invoke(AGENT_IPC_CHANNELS.agentsResolveReview, requestId, result),
            cancelRun: (sessionId: string, runId: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsCancelRun, sessionId, runId),
            listMcpServers: () => ipc.invoke(AGENT_IPC_CHANNELS.agentsListMcpServers),
            saveMcpServer: (input: McpServerInput, id?: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsSaveMcpServer, input, id),
            removeMcpServer: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsRemoveMcpServer, id),
            refreshMcpServer: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsRefreshMcpServer, id),
            setMcpToolEnabled: (id: string, tool: string | null, enabled: boolean) => ipc.invoke(AGENT_IPC_CHANNELS.agentsSetMcpToolEnabled, id, tool, enabled),
            testMcpServer: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsTestMcpServer, id),
            mcpServerLog: (id: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsMcpServerLog, id),
            previewMcpImport: (json: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsPreviewMcpImport, json),
            importMcpServers: (json: string, keys: readonly string[]) => ipc.invoke(AGENT_IPC_CHANNELS.agentsImportMcpServers, json, keys),
            agentMcpServers: (agentRef: string) => ipc.invoke(AGENT_IPC_CHANNELS.agentsAgentMcpServers, agentRef),
            setAgentMcpServer: (agentRef: string, serverId: string, enabled: boolean) => ipc.invoke(AGENT_IPC_CHANNELS.agentsSetAgentMcpServer, agentRef, serverId, enabled),
            usage: () => ipc.invoke(AGENT_IPC_CHANNELS.agentsUsage),
            savePrices: (prices: readonly ModelPrice[]) => ipc.invoke(AGENT_IPC_CHANNELS.agentsSavePrices, prices),
            saveBudget: (budget: BudgetSettings) => ipc.invoke(AGENT_IPC_CHANNELS.agentsSaveBudget, budget),
        }),
        // AF1: chats with coding agents over ACP; main validates every argument and runs the agents.
        agentSessions: Object.freeze({
            listAgents: () => ipc.invoke(AGENT_SESSION_CHANNELS.listAgents),
            probeAgent: (ref: string) => ipc.invoke(AGENT_SESSION_CHANNELS.probeAgent, ref),
            saveCustomAgent: (input: Omit<AcpAgentDefinition, 'id' | 'preset'>, id?: string) => ipc.invoke(AGENT_SESSION_CHANNELS.saveCustomAgent, input, id),
            removeCustomAgent: (id: string) => ipc.invoke(AGENT_SESSION_CHANNELS.removeCustomAgent, id),
            saveLocalModel: (input: LocalModelInput, id?: string) => ipc.invoke(AGENT_SESSION_CHANNELS.saveLocalModel, input, id),
            removeLocalModel: (id: string) => ipc.invoke(AGENT_SESSION_CHANNELS.removeLocalModel, id),
            listLocalModels: (server: string, baseUrl: string, apiKey?: string, id?: string) => ipc.invoke(AGENT_SESSION_CHANNELS.listLocalModels, server, baseUrl, apiKey, id),
            listDecisions: () => ipc.invoke(AGENT_SESSION_CHANNELS.listDecisions),
            revokeDecision: (agentRef: string, toolKind: string) => ipc.invoke(AGENT_SESSION_CHANNELS.revokeDecision, agentRef, toolKind),
            clearDecisions: () => ipc.invoke(AGENT_SESSION_CHANNELS.clearDecisions),
            detectLocalServers: () => ipc.invoke(AGENT_SESSION_CHANNELS.detectLocalServers),
            login: (ref: string, methodId: string, cols?: number, rows?: number) => ipc.invoke(AGENT_SESSION_CHANNELS.login, ref, methodId, cols, rows),
            signInWithKey: (ref: string, methodId: string, apiKey: string) => ipc.invoke(AGENT_SESSION_CHANNELS.signInWithKey, ref, methodId, apiKey),
            forgetKey: (ref: string) => ipc.invoke(AGENT_SESSION_CHANNELS.forgetKey, ref),
            listProjects: () => ipc.invoke(AGENT_SESSION_CHANNELS.listProjects),
            get: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.get, sessionId),
            create: (agentRef: string, options?: { readonly worktree?: boolean }) => ipc.invoke(AGENT_SESSION_CHANNELS.create, agentRef, { worktree: options?.worktree === true }),
            prompt: (sessionId: string, text: string, attachments?: readonly PromptAttachment[]) => ipc.invoke(AGENT_SESSION_CHANNELS.prompt, sessionId, text, attachments ?? []),
            cancel: (sessionId: string, options?: { readonly sendNow?: boolean }) => ipc.invoke(AGENT_SESSION_CHANNELS.cancel, sessionId, { sendNow: options?.sendNow === true }),
            steer: (sessionId: string, text: string, attachments?: readonly PromptAttachment[]) => ipc.invoke(AGENT_SESSION_CHANNELS.steer, sessionId, text, attachments ?? []),
            askSide: (sessionId: string, question: string) => ipc.invoke(AGENT_SESSION_CHANNELS.askSide, sessionId, question),
            closeSide: (sessionId: string, sideId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.closeSide, sessionId, sideId),
            cancelSubagent: (sessionId: string, subagentSessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.cancelSubagent, sessionId, subagentSessionId),
            respondPermission: (sessionId: string, requestId: string, optionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.respondPermission, sessionId, requestId, optionId),
            setMode: (sessionId: string, modeId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.setMode, sessionId, modeId),
            setConfigOption: (sessionId: string, optionId: string, valueId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.setConfigOption, sessionId, optionId, valueId),
            rename: (sessionId: string, title: string) => ipc.invoke(AGENT_SESSION_CHANNELS.rename, sessionId, title),
            remove: (sessionId: string, options?: { readonly removeWorktree?: boolean }) => ipc.invoke(AGENT_SESSION_CHANNELS.remove, sessionId, { removeWorktree: options?.removeWorktree === true }),
            markRead: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.markRead, sessionId),
            reconnect: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.reconnect, sessionId),
            // #942: the kind is checked in main, which computes the time itself.
            snooze: (sessionId: string, kind: string) => ipc.invoke(AGENT_SESSION_CHANNELS.snooze, sessionId, kind),
            unsnooze: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.unsnooze, sessionId),
            listPrompts: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.listPrompts, sessionId),
            contextFiles: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.contextFiles, sessionId),
            instructionsDraft: (file: 'AGENTS.md' | 'CLAUDE.md') => ipc.invoke(AGENT_SESSION_CHANNELS.instructionsDraft, file),
            // #538: the search runs in main over the stored chats; the export's path comes from main's save dialog.
            searchChats: (query: string) => ipc.invoke(AGENT_SESSION_CHANNELS.searchChats, query),
            exportMarkdown: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.exportMarkdown, sessionId),
            watchInXr: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.watchInXr, sessionId),
            // AF5/AF6: review and checkpoints; paths are workspace-relative and checked in main.
            changes: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.changes, sessionId),
            changeDiff: (sessionId: string, path: string) => ipc.invoke(AGENT_SESSION_CHANNELS.changeDiff, sessionId, path),
            keepChanges: (sessionId: string, paths: readonly string[] | 'all') => ipc.invoke(AGENT_SESSION_CHANNELS.keepChanges, sessionId, paths),
            undoChanges: (sessionId: string, paths: readonly string[] | 'all') => ipc.invoke(AGENT_SESSION_CHANNELS.undoChanges, sessionId, paths),
            keepHunks: (sessionId: string, path: string, hunkIds: readonly string[]) => ipc.invoke(AGENT_SESSION_CHANNELS.keepHunks, sessionId, path, hunkIds),
            undoHunks: (sessionId: string, path: string, hunkIds: readonly string[]) => ipc.invoke(AGENT_SESSION_CHANNELS.undoHunks, sessionId, path, hunkIds),
            // #948: the page names the tool call only; main finds its file inside the chat's project.
            pendingEdit: (sessionId: string, toolCallId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.pendingEdit, sessionId, toolCallId),
            pendingEditImpact: (sessionId: string, toolCallId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.pendingEditImpact, sessionId, toolCallId),
            previewRestore: (sessionId: string, checkpointId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.previewRestore, sessionId, checkpointId),
            restoreCheckpoint: (sessionId: string, checkpointId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.restoreCheckpoint, sessionId, checkpointId),
            // #946: the base is a branch name or HEAD, checked in main; the diff names a commit main returned.
            compareBases: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.compareBases, sessionId),
            compareChanges: (sessionId: string, request: { readonly mode: 'commit' | 'branch'; readonly ref?: string | null }) => ipc.invoke(AGENT_SESSION_CHANNELS.compareChanges, sessionId, { mode: request.mode, ref: request.ref ?? null }),
            compareDiff: (sessionId: string, commit: string, path: string, oldPath: string | null) => ipc.invoke(AGENT_SESSION_CHANNELS.compareDiff, sessionId, commit, path, oldPath),
            fork: (sessionId: string, messageId: string, options?: { readonly worktree?: boolean; readonly restore?: boolean }) => ipc.invoke(AGENT_SESSION_CHANNELS.fork, sessionId, messageId, options),
            // AF12: a chat's worktree is named by the chat id only; main looks up its path.
            worktreeAvailability: () => ipc.invoke(AGENT_SESSION_CHANNELS.worktreeAvailability),
            worktreeStatus: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.worktreeStatus, sessionId),
            worktreeCommit: (sessionId: string, message: string) => ipc.invoke(AGENT_SESSION_CHANNELS.worktreeCommit, sessionId, message),
            worktreeMerge: (sessionId: string, strategy: 'merge' | 'squash') => ipc.invoke(AGENT_SESSION_CHANNELS.worktreeMerge, sessionId, strategy),
            worktreeDiscard: (sessionId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.worktreeDiscard, sessionId),
            listImportable: (ref: string) => ipc.invoke(AGENT_SESSION_CHANNELS.listImportable, ref),
            importSessions: (ref: string, sessions: readonly ImportableSession[]) => ipc.invoke(AGENT_SESSION_CHANNELS.importSessions, ref, sessions),
            // #431: one Claude Code session everywhere; main validates the chat, the link and asks before sharing.
            setRemoteControl: (sessionId: string, on: boolean) => ipc.invoke(AGENT_SESSION_CHANNELS.setRemoteControl, sessionId, on === true),
            importFromWeb: (ref: string, link: string, cols?: number, rows?: number) => ipc.invoke(AGENT_SESSION_CHANNELS.importFromWeb, ref, link, cols, rows),
            continueInTerminal: (sessionId: string, cols?: number, rows?: number) => ipc.invoke(AGENT_SESSION_CHANNELS.continueInTerminal, sessionId, cols, rows),
            openInApp: (sessionId: string, target: string) => ipc.invoke(AGENT_SESSION_CHANNELS.openInApp, sessionId, target),
            setChatSync: (ref: string, on: boolean) => ipc.invoke(AGENT_SESSION_CHANNELS.setChatSync, ref, on),
            describeInstall: (presetId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.describeInstall, presetId),
            install: (presetId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.install, presetId),
            uninstall: (presetId: string) => ipc.invoke(AGENT_SESSION_CHANNELS.uninstall, presetId),
            systemNotify: (sessionId: string, notice: SystemNoticeRequest) => ipc.invoke(AGENT_SESSION_CHANNELS.systemNotify, sessionId, notice),
            onMessage: (listener: (message: AgentSessionMessage) => void) => ipc.on(AGENT_SESSION_EVENTS.message, listener),
        }),
        // #17: only workspace-relative paths and branch names cross; main validates each one.
        git: Object.freeze({
            status: () => ipc.invoke(GIT_IPC_CHANNELS.gitStatus),
            stage: (paths: readonly string[]) => ipc.invoke(GIT_IPC_CHANNELS.gitStage, paths),
            unstage: (paths: readonly string[]) => ipc.invoke(GIT_IPC_CHANNELS.gitUnstage, paths),
            discard: (path: string) => ipc.invoke(GIT_IPC_CHANNELS.gitDiscard, path),
            commit: (message: string) => ipc.invoke(GIT_IPC_CHANNELS.gitCommit, message),
            branches: () => ipc.invoke(GIT_IPC_CHANNELS.gitBranches),
            switchBranch: (name: string) => ipc.invoke(GIT_IPC_CHANNELS.gitSwitchBranch, name),
            createBranch: (name: string) => ipc.invoke(GIT_IPC_CHANNELS.gitCreateBranch, name),
            headContent: (path: string) => ipc.invoke(GIT_IPC_CHANNELS.gitHeadContent, path),
            baseline: (path: string) => ipc.invoke(GIT_IPC_CHANNELS.gitBaseline, path),
            blame: (path: string, contents: string) => ipc.invoke(GIT_IPC_CHANNELS.gitBlame, path, contents),
            remote: (operation: string) => ipc.invoke(GIT_IPC_CHANNELS.gitRemote, operation),
            cancelRemote: () => ipc.invoke(GIT_IPC_CHANNELS.gitCancelRemote),
            stash: (includeUntracked: boolean) => ipc.invoke(GIT_IPC_CHANNELS.gitStash, includeUntracked),
            stashes: () => ipc.invoke(GIT_IPC_CHANNELS.gitStashes),
            stashApply: (index: number) => ipc.invoke(GIT_IPC_CHANNELS.gitStashApply, index),
            stashPop: (index: number) => ipc.invoke(GIT_IPC_CHANNELS.gitStashPop, index),
            stashDrop: (index: number) => ipc.invoke(GIT_IPC_CHANNELS.gitStashDrop, index),
            deleteBranch: (name: string, force: boolean) => ipc.invoke(GIT_IPC_CHANNELS.gitDeleteBranch, name, force),
            onDidChange: (listener: () => void) => ipc.on(GIT_IPC_EVENTS.gitChanged, () => listener()),
        }),
        // #950: an automation by id; main validates every field with the shared core.
        automations: Object.freeze({
            list: () => ipc.invoke(AUTOMATION_IPC_CHANNELS.automationsList),
            save: (id: string | null, input: AutomationInput) => ipc.invoke(AUTOMATION_IPC_CHANNELS.automationsSave, id, input),
            remove: (id: string) => ipc.invoke(AUTOMATION_IPC_CHANNELS.automationsRemove, id),
            setPaused: (id: string, paused: boolean) => ipc.invoke(AUTOMATION_IPC_CHANNELS.automationsSetPaused, id, paused),
            runNow: (id: string) => ipc.invoke(AUTOMATION_IPC_CHANNELS.automationsRunNow, id),
            onDidChange: (listener: (snapshot: AutomationsSnapshot) => void) => ipc.on(AUTOMATION_IPC_EVENTS.automationsChanged, listener),
        }),
        // #1004: alternative futures of the window's folder; a future by its letter, the form validated in main.
        futures: Object.freeze({
            state: () => ipc.invoke(FUTURES_IPC_CHANNELS.futuresState),
            start: (input: FuturesStartInput) => ipc.invoke(FUTURES_IPC_CHANNELS.futuresStart, input),
            cancel: () => ipc.invoke(FUTURES_IPC_CHANNELS.futuresCancel),
            adopt: (futureId: string) => ipc.invoke(FUTURES_IPC_CHANNELS.futuresAdopt, futureId),
            discard: () => ipc.invoke(FUTURES_IPC_CHANNELS.futuresDiscard),
            onDidChange: (listener: (state: FuturesBoardState) => void) => ipc.on(FUTURES_IPC_EVENTS.futuresChanged, listener),
        }),
        // #176: a task by the id main listed, a file by its workspace path; never a command line.
        tasks: Object.freeze({
            list: () => ipc.invoke(TASK_IPC_CHANNELS.tasksList),
            run: (taskId: string, cols: number, rows: number) => ipc.invoke(TASK_IPC_CHANNELS.tasksRun, taskId, cols, rows),
            runFile: (path: string, cols: number, rows: number) => ipc.invoke(TASK_IPC_CHANNELS.tasksRunFile, path, cols, rows),
            configure: () => ipc.invoke(TASK_IPC_CHANNELS.tasksConfigure),
            onFinished: (listener: (event: TaskFinished) => void) => ipc.on(TASK_IPC_EVENTS.tasksFinished, listener),
        }),
        // #951: the speech protocol's messages, answered by the scene's own speech handlers in the main process.
        dictation: Object.freeze({
            send: (message: DictationWireMessage) => ipc.invoke(DICTATION_IPC_CHANNELS.dictationSend, message),
            arm: () => ipc.invoke(DICTATION_IPC_CHANNELS.dictationArm),
            onMessage: (listener: (message: DictationWireMessage) => void) => ipc.on(DICTATION_IPC_EVENTS.dictationMessage, listener),
        }),
        // #1027: experiment mode; main validates every message with the shared controller.
        experiment: Object.freeze({
            snapshot: () => ipc.invoke(EXPERIMENT_IPC_CHANNELS.experimentSnapshot),
            send: (message: ExperimentViewMessage) => ipc.invoke(EXPERIMENT_IPC_CHANNELS.experimentSend, message),
            record: (kind: RendererExperimentEvent, data?: { readonly path?: string }) => ipc.invoke(EXPERIMENT_IPC_CHANNELS.experimentRecord, kind, data),
            onModel: (listener: (model: ExperimentViewModel) => void) => ipc.on(EXPERIMENT_IPC_EVENTS.experimentModel, listener),
            onStatus: (listener: (status: ExperimentStatus) => void) => ipc.on(EXPERIMENT_IPC_EVENTS.experimentStatus, listener),
        }),
        // #180: a configuration by name, a file by its workspace path; never a command line.
        debug: Object.freeze({
            configurations: () => ipc.invoke(DEBUG_IPC_CHANNELS.debugConfigurations),
            start: (name: string | null, activeFile: string | null) => ipc.invoke(DEBUG_IPC_CHANNELS.debugStart, name, activeFile),
            installAdapter: (adapter: 'debugpy') => ipc.invoke(DEBUG_IPC_CHANNELS.debugInstallAdapter, adapter),
            stop: () => ipc.invoke(DEBUG_IPC_CHANNELS.debugStop),
            restart: () => ipc.invoke(DEBUG_IPC_CHANNELS.debugRestart),
            step: (kind: DebugStepKind, threadId: number | null) => ipc.invoke(DEBUG_IPC_CHANNELS.debugStep, kind, threadId),
            stackTrace: (threadId: number) => ipc.invoke(DEBUG_IPC_CHANNELS.debugStackTrace, threadId),
            scopes: (frameId: number) => ipc.invoke(DEBUG_IPC_CHANNELS.debugScopes, frameId),
            variables: (variablesReference: number) => ipc.invoke(DEBUG_IPC_CHANNELS.debugVariables, variablesReference),
            evaluate: (expression: string, frameId: number | null, context: 'watch' | 'repl' | 'hover') =>
                ipc.invoke(DEBUG_IPC_CHANNELS.debugEvaluate, expression, frameId, context),
            setBreakpoints: (path: string, lines: readonly number[]) => ipc.invoke(DEBUG_IPC_CHANNELS.debugSetBreakpoints, path, [...lines]),
            configure: () => ipc.invoke(DEBUG_IPC_CHANNELS.debugConfigure),
            onEvent: (listener: (event: DebugEvent) => void) => ipc.on(DEBUG_IPC_EVENTS.debugEvent, listener),
        }),
        // #21: documents by Monaco URI and allow-listed requests; never a server, a path or a command line.
        lsp: Object.freeze({
            didOpen: (uri: string, languageId: LspLanguage, version: number, text: string) => ipc.invoke(LSP_IPC_CHANNELS.lspDidOpen, uri, languageId, version, text),
            didChange: (uri: string, version: number, text: string) => ipc.invoke(LSP_IPC_CHANNELS.lspDidChange, uri, version, text),
            didClose: (uri: string) => ipc.invoke(LSP_IPC_CHANNELS.lspDidClose, uri),
            request: (method: LspRequestMethod, params: unknown) => ipc.invoke(LSP_IPC_CHANNELS.lspRequest, method, params),
            onDiagnostics: (listener: (event: LspDiagnosticsEvent) => void) => ipc.on(LSP_IPC_EVENTS.lspDiagnostics, listener),
        }),
        // #251: extensions by id; main asks natively before anything is installed or removed.
        extensions: Object.freeze({
            list: () => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsList),
            search: (query: GalleryQuery) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsSearch, query),
            galleryDetails: (id: string) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsGalleryDetails, id),
            galleryIcon: (url: string) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsGalleryIcon, url),
            install: (id: string, version?: string) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsInstall, id, version),
            installVsix: () => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsInstallVsix),
            uninstall: (id: string) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsUninstall, id),
            setEnabled: (id: string, enabled: boolean) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsSetEnabled, id, enabled),
            disableAll: () => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsDisableAll),
            details: (id: string) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsDetails, id),
            contributions: () => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsContributions),
            theme: (themeId: string) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsTheme, themeId),
            grammarContent: (ref: string) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsGrammarContent, ref),
            onDidChange: (listener: (event: ExtensionsChangedEvent) => void) => ipc.on(EXTENSION_IPC_EVENTS.extensionsChanged, listener),
            onLog: (listener: (event: ExtensionLogEvent) => void) => ipc.on(EXTENSION_IPC_EVENTS.extensionsLog, listener),
            // #259: the extension host of this window.
            hostReady: () => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsHostReady),
            restartHost: () => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsRestartHost),
            executeCommand: (id: string, args?: readonly unknown[]) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsExecuteCommand, id, args ? [...args] : []),
            activateByEvent: (event: string) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsActivateByEvent, event),
            hostReply: (id: number, result: unknown) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsHostReply, id, result),
            onHostUi: (listener: (event: HostUiEvent) => void) => ipc.on(EXTENSION_IPC_EVENTS.extensionsHostUi, listener),
            documentEvents: (events: readonly DocumentEvent[]) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsDocuments, events),
            provide: (request: ProvideRequest) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsProvide, request),
            cancelProvide: (requestId: number) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsCancelProvide, requestId),
            view: (request: ViewRequest) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsView, request),
            webview: (event: WebviewWorkbenchEvent) => ipc.invoke(EXTENSION_IPC_CHANNELS.extensionsWebview, event),
        }),
        app: Object.freeze({
            getInfo: () => ipc.invoke(IPC_CHANNELS.appGetInfo),
            reloadWindow: () => ipc.invoke(IPC_CHANNELS.appReloadWindow),
            onNotification: (listener: (notification: HostNotification) => void) => ipc.on(IPC_EVENTS.hostNotification, listener),
            onProgress: (listener: (progress: ProgressEvent) => void) => ipc.on(IPC_EVENTS.progress, listener),
            benchReport: (report: BenchReport) => ipc.invoke(IPC_CHANNELS.appBenchReport, { ...report, failures: [...report.failures] }),
            writeClipboard: (text: string) => ipc.invoke(IPC_CHANNELS.appWriteClipboard, text),
            confirm: (message: string) => ipc.invoke(IPC_CHANNELS.appConfirm, message),
        }),
        python: Object.freeze({
            status: () => ipc.invoke(IPC_CHANNELS.pythonStatus),
            setUp: () => ipc.invoke(IPC_CHANNELS.pythonSetUp),
            remove: () => ipc.invoke(IPC_CHANNELS.pythonRemove),
            onDidChangeStatus: (listener: (status: PythonEnvStatus) => void) => ipc.on(IPC_EVENTS.pythonStatusChanged, listener),
        }),
        // #392: the Code-XR view. Servers and participants are named by the ids of a snapshot; main looks them up again.
        codexr: Object.freeze({
            servers: () => ipc.invoke(CODEXR_IPC_CHANNELS.codexrServers),
            serverAction: (serverId: string, action: ServerAction) => ipc.invoke(CODEXR_IPC_CHANNELS.codexrServerAction, serverId, action),
            removeParticipant: (serverId: string, peerId: string) => ipc.invoke(CODEXR_IPC_CHANNELS.codexrRemoveParticipant, serverId, peerId),
            stopAllServers: () => ipc.invoke(CODEXR_IPC_CHANNELS.codexrStopAllServers),
            onDidChangeServers: (listener: (snapshot: ServersSnapshot) => void) => ipc.on(CODEXR_IPC_EVENTS.codexrServersChanged, listener),
            onDidCloseScene: (listener: (event: SceneClosedEvent) => void) => ipc.on(CODEXR_IPC_EVENTS.codexrSceneClosed, listener),
            settings: () => ipc.invoke(CODEXR_IPC_CHANNELS.codexrSettings),
            updateSettings: (patch: CodeXrSettingsPatch) => ipc.invoke(CODEXR_IPC_CHANNELS.codexrUpdateSettings, { ...patch }),
            resetSettings: () => ipc.invoke(CODEXR_IPC_CHANNELS.codexrResetSettings),
            onDidChangeSettings: (listener: (settings: CodeXrSettings) => void) => ipc.on(CODEXR_IPC_EVENTS.codexrSettingsChanged, listener),
            sceneModes: () => ipc.invoke(CODEXR_IPC_CHANNELS.codexrSceneModes),
            switchSceneMode: (mode: string) => ipc.invoke(CODEXR_IPC_CHANNELS.codexrSwitchSceneMode, mode),
            onDidChangeSceneMode: (listener: (event: SceneModeEvent) => void) => ipc.on(CODEXR_IPC_EVENTS.codexrSceneModeChanged, listener),
            analyses: () => ipc.invoke(CODEXR_IPC_CHANNELS.codexrAnalyses),
            analysisAction: (sessionId: string, action: AnalysisAction) => ipc.invoke(CODEXR_IPC_CHANNELS.codexrAnalysisAction, sessionId, action),
            onDidChangeAnalyses: (listener: (analyses: readonly AnalysisInfo[]) => void) => ipc.on(CODEXR_IPC_EVENTS.codexrAnalysesChanged, listener),
        }),
        // #949: the local preview; the main process owns the webview, its address and the picker's state.
        preview: Object.freeze({
            open: (id: string, url: string, bounds: PreviewBounds | null) => ipc.invoke(PREVIEW_IPC_CHANNELS.previewOpen, id, url, bounds),
            navigate: (id: string, url: string) => ipc.invoke(PREVIEW_IPC_CHANNELS.previewNavigate, id, url),
            action: (id: string, action: PreviewAction) => ipc.invoke(PREVIEW_IPC_CHANNELS.previewAction, id, action),
            setBounds: (id: string, bounds: PreviewBounds | null) => ipc.invoke(PREVIEW_IPC_CHANNELS.previewSetBounds, id, bounds),
            setPicking: (id: string, picking: boolean) => ipc.invoke(PREVIEW_IPC_CHANNELS.previewSetPicking, id, picking),
            openExternal: (id: string) => ipc.invoke(PREVIEW_IPC_CHANNELS.previewOpenExternal, id),
            close: (id: string) => ipc.invoke(PREVIEW_IPC_CHANNELS.previewClose, id),
            onDidChange: (listener: (event: PreviewEvent) => void) => ipc.on(PREVIEW_IPC_EVENTS.previewEvent, listener),
        }),
        analysis: Object.freeze({
            analyse: (kind: AnalysisKind, path: string, options?: { readonly auto?: boolean }) =>
                ipc.invoke(IPC_CHANNELS.analysisAnalyse, kind, path, { auto: options?.auto === true }),
            autoStart: () => ipc.invoke(IPC_CHANNELS.analysisGetAutoStart),
            setAutoStart: (mode: AutoStartMode) => ipc.invoke(IPC_CHANNELS.analysisSetAutoStart, mode),
            setSceneBounds: (bounds: SceneBounds | null) => ipc.invoke(IPC_CHANNELS.analysisSetSceneBounds, bounds),
            closeScene: () => ipc.invoke(IPC_CHANNELS.analysisCloseScene),
            onDidOpenScene: (listener: (scene: SceneInfo) => void) => ipc.on(IPC_EVENTS.analysisSceneOpened, listener),
            onDidChangeSceneFiles: (listener: (event: SceneFilesEvent) => void) => ipc.on(IPC_EVENTS.analysisSceneFilesChanged, listener),
            onDidUpdateScene: (listener: (event: SceneUpdatedEvent) => void) => ipc.on(IPC_EVENTS.analysisSceneUpdated, listener),
            onDidLoadScene: (listener: (event: SceneLoadEvent) => void) => ipc.on(IPC_EVENTS.analysisSceneLoad, listener),
            reloadScene: () => ipc.invoke(IPC_CHANNELS.analysisReloadScene),
            rerunScene: () => ipc.invoke(IPC_CHANNELS.analysisRerunScene),
            setFollowsChanges: (enabled: boolean) => ipc.invoke(IPC_CHANNELS.analysisSetFollowsChanges, enabled === true),
            onDidRequestOpenInEditor: (listener: (event: SceneOpenInEditorEvent) => void) => ipc.on(IPC_EVENTS.analysisOpenInEditor, listener),
            // #591: a scene note placed by main; the markers name workspace paths of this window's scene.
            onDidAddSceneNote: (listener: (event: SceneNoteEvent) => void) => ipc.on(IPC_EVENTS.analysisSceneNote, listener),
            onDidProposeRefactor: (listener: (event: SceneRefactorEvent) => void) => ipc.on(IPC_EVENTS.analysisSceneRefactor, listener),
            setSceneNoteMarkers: (paths: readonly string[]) => ipc.invoke(IPC_CHANNELS.analysisSetSceneNoteMarkers, [...paths]),
            // #155: no server id crosses the bridge; main acts on the calling window's scene.
            shareScene: () => ipc.invoke(IPC_CHANNELS.analysisShareScene),
            stopSharingScene: () => ipc.invoke(IPC_CHANNELS.analysisStopSharingScene),
            copySceneAddress: (which: SceneAddress) => ipc.invoke(IPC_CHANNELS.analysisCopySceneAddress, which),
            revealInScene: (path: string, options?: RevealInSceneRequestOptions) => ipc.invoke(IPC_CHANNELS.analysisRevealInScene, path, options ?? {}),
            // #641: the risk lens of a file; main reads the window's analysis.
            riskOf: (path: string) => ipc.invoke(IPC_CHANNELS.analysisRiskOf, path),
            onDidChangeRisk: (listener: () => void) => ipc.on(IPC_EVENTS.analysisRiskChanged, listener),
            // #1005: "Ask This File"; main answers from the window's analysis.
            askFile: (path: string, request: AskFileRequest) => ipc.invoke(IPC_CHANNELS.analysisAskFile, path, request),
            // #646: main builds the briefing from the window's analysis.
            projectBriefing: (theme: BriefingTheme) => ipc.invoke(IPC_CHANNELS.analysisProjectBriefing, theme),
            briefingAction: (message: unknown) => ipc.invoke(IPC_CHANNELS.analysisBriefingAction, message),
            highlightInScene: (request: SceneHighlightRequest) => ipc.invoke(IPC_CHANNELS.analysisHighlightInScene, request),
            clearSceneHighlight: () => ipc.invoke(IPC_CHANNELS.analysisClearSceneHighlight),
            analyzeInScene: (path: string) => ipc.invoke(IPC_CHANNELS.analysisAnalyzeInScene, path),
            enterXr: () => ipc.invoke(IPC_CHANNELS.analysisEnterXr),
            openSceneInBrowser: () => ipc.invoke(IPC_CHANNELS.analysisOpenSceneInBrowser),
            headsetLink: () => ipc.invoke(IPC_CHANNELS.analysisHeadsetLink),
            onDidChangeSceneShare: (listener: (event: SceneShareEvent) => void) => ipc.on(IPC_EVENTS.analysisSceneShareChanged, listener),
        }),
        workspace: Object.freeze({
            openFolder: () => ipc.invoke(IPC_CHANNELS.workspaceOpenFolder),
            current: () => ipc.invoke(IPC_CHANNELS.workspaceCurrent),
            listDirectory: (path: string) => ipc.invoke(IPC_CHANNELS.workspaceListDirectory, path),
            listFiles: () => ipc.invoke(IPC_CHANNELS.workspaceListFiles),
            search: (searchId: number, query: SearchQuery) => ipc.invoke(IPC_CHANNELS.workspaceSearch, searchId, query),
            cancelSearch: (searchId: number) => ipc.invoke(IPC_CHANNELS.workspaceCancelSearch, searchId),
            onSearchResult: (listener: (event: SearchFileEvent) => void) => ipc.on(IPC_EVENTS.workspaceSearchResult, listener),
            onSearchDone: (listener: (event: SearchDoneEvent) => void) => ipc.on(IPC_EVENTS.workspaceSearchDone, listener),
            replaceInFiles: (query: SearchQuery, replacement: string, paths: readonly string[]) =>
                ipc.invoke(IPC_CHANNELS.workspaceReplaceInFiles, query, replacement, paths),
            readFile: (path: string) => ipc.invoke(IPC_CHANNELS.workspaceReadFile, path),
            writeFile: (path: string, text: string, expectedMtimeMs?: number) =>
                ipc.invoke(IPC_CHANNELS.workspaceWriteFile, path, text, expectedMtimeMs),
            setWatched: (entries: readonly WatchedEntry[]) => ipc.invoke(IPC_CHANNELS.workspaceSetWatched, entries),
            onDidChangeFiles: (listener: (paths: readonly string[]) => void) => {
                return ipc.on(IPC_EVENTS.workspaceFilesChanged, (paths: readonly string[]): void => listener(paths));
            },
            reportUnsaved: (count: number) => ipc.invoke(IPC_CHANNELS.workspaceReportUnsaved, count),
            createEntry: (parent: string, name: string, kind: 'file' | 'directory') =>
                ipc.invoke(IPC_CHANNELS.workspaceCreateEntry, parent, name, kind),
            rename: (path: string, newName: string) => ipc.invoke(IPC_CHANNELS.workspaceRename, path, newName),
            copyPath: (path: string, kind: 'absolute' | 'relative') => ipc.invoke(IPC_CHANNELS.workspaceCopyPath, path, kind),
            readImage: (path: string) => ipc.invoke(IPC_CHANNELS.workspaceReadImage, path),
            readDocument: (path: string) => ipc.invoke(IPC_CHANNELS.workspaceReadDocument, path),
            trust: () => ipc.invoke(IPC_CHANNELS.workspaceTrust),
            setTrust: (choice: 'folder' | 'parent' | 'restrict') => ipc.invoke(IPC_CHANNELS.workspaceSetTrust, choice),
            onDidChangeTrust: (listener: (trust: WorkspaceTrustInfo) => void) => ipc.on(IPC_EVENTS.workspaceTrustChanged, listener),
            openExternalLink: (url: string) => ipc.invoke(IPC_CHANNELS.workspaceOpenExternalLink, url),
            trash: (path: string) => ipc.invoke(IPC_CHANNELS.workspaceTrash, path),
            copyEntry: (path: string, toFolder: string) => ipc.invoke(IPC_CHANNELS.workspaceCopyEntry, path, toFolder),
            moveEntry: (path: string, toFolder: string) => ipc.invoke(IPC_CHANNELS.workspaceMoveEntry, path, toFolder),
            revealInOs: (path: string) => ipc.invoke(IPC_CHANNELS.workspaceRevealInOs, path),
            recentFolders: () => ipc.invoke(IPC_CHANNELS.workspaceRecentFolders),
            openRecent: (folder: string) => ipc.invoke(IPC_CHANNELS.workspaceOpenRecent, folder),
            saveAs: (path: string, text: string) => ipc.invoke(IPC_CHANNELS.workspaceSaveAs, path, text),
            closeFolder: () => ipc.invoke(IPC_CHANNELS.workspaceCloseFolder),
            onDidChange: (listener: (workspace: WorkspaceInfo | null) => void) => {
                return ipc.on(IPC_EVENTS.workspaceChanged, (workspace: WorkspaceInfo | null): void => listener(workspace));
            },
        }),
        // #137: only profile ids cross this bridge, never an executable path or a pty handle.
        terminal: Object.freeze({
            profiles: () => ipc.invoke(IPC_CHANNELS.terminalProfiles),
            setDefaultProfile: (profileId: string) => ipc.invoke(IPC_CHANNELS.terminalSetDefaultProfile, profileId),
            addCustomProfile: (args: string) => ipc.invoke(IPC_CHANNELS.terminalAddCustomProfile, args),
            removeCustomProfile: (profileId: string) => ipc.invoke(IPC_CHANNELS.terminalRemoveCustomProfile, profileId),
            create: (profileId: string | null, cols: number, rows: number, folder?: string) =>
                ipc.invoke(IPC_CHANNELS.terminalCreate, profileId, cols, rows, folder ?? null),
            input: (id: number, data: string) => terminalInput(id, data),
            resize: (id: number, cols: number, rows: number) => ipc.invoke(IPC_CHANNELS.terminalResize, id, cols, rows),
            kill: (id: number) => ipc.invoke(IPC_CHANNELS.terminalKill, id),
            drawn: (id: number, length: number) => ipc.invoke(IPC_CHANNELS.terminalDrawn, id, length),
            onData: (listener: (event: TerminalDataEvent) => void) => ipc.on(IPC_EVENTS.terminalData, listener),
            onExit: (listener: (event: TerminalExitEvent) => void) => ipc.on(IPC_EVENTS.terminalExit, listener),
        }),
        settings: Object.freeze({
            get: () => ipc.invoke(IPC_CHANNELS.settingsGet),
            update: (scope: SettingScope, key: string, value: SettingValue | null) => ipc.invoke(IPC_CHANNELS.settingsUpdate, scope, key, value),
            folderFile: () => ipc.invoke(IPC_CHANNELS.settingsFolderFile),
            previewTheme: (theme: ColorTheme | null) => ipc.invoke(IPC_CHANNELS.settingsPreviewTheme, theme),
            onDidChange: (listener: (report: SettingsReport) => void) => ipc.on(IPC_EVENTS.settingsChanged, listener),
        }),
        output: Object.freeze({
            lines: (channel: OutputChannelId) => ipc.invoke(IPC_CHANNELS.outputLines, channel),
            clear: (channel: OutputChannelId) => ipc.invoke(IPC_CHANNELS.outputClear, channel),
            onAppended: (listener: (event: OutputAppended) => void) => ipc.on(IPC_EVENTS.outputAppended, listener),
        }),
        problems: Object.freeze({
            functionMetrics: () => ipc.invoke(IPC_CHANNELS.problemsFunctionMetrics),
            fileFunctions: (path: string) => ipc.invoke(IPC_CHANNELS.problemsFileFunctions, path),
            onMetricsChanged: (listener: (snapshot: FunctionMetricsSnapshot | null) => void) => ipc.on(IPC_EVENTS.metricsChanged, listener),
        }),
        keybindings: Object.freeze({
            get: () => ipc.invoke(IPC_CHANNELS.keybindingsGet),
            update: (entries: readonly UserKeybinding[]) => ipc.invoke(IPC_CHANNELS.keybindingsUpdate, entries),
            setMenuAccelerators: (accelerators: Readonly<Record<string, string | null>>) => ipc.invoke(IPC_CHANNELS.keybindingsSetMenu, accelerators),
            readText: () => ipc.invoke(IPC_CHANNELS.keybindingsReadText),
            writeText: (text: string) => ipc.invoke(IPC_CHANNELS.keybindingsWriteText, text),
            onDidChange: (listener: (report: KeybindingsReport) => void) => ipc.on(IPC_EVENTS.keybindingsChanged, listener),
        }),
        commands: Object.freeze({
            onCommand: (listener: (command: IdeCommand) => void) => {
                return ipc.on(IPC_EVENTS.command, (command: unknown): void => {
                    if (typeof command === 'string' && KNOWN_COMMANDS.has(command)) {
                        listener(command as IdeCommand);
                    }
                });
            },
        }),
    });
}
