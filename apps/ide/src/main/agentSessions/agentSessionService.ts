import { PAGE_ELEMENT_MAX_ELEMENTS, pageElementLabel, pageElementsPrompt, toPageElementInput, type PageElementInput } from '@codexr/core/agent-prompts/pageElements';
import { SCENE_NOTE_MAX_NOTES, sceneNoteLabel, sceneNotesPrompt, toSceneNoteInput, type SceneNoteInput } from '@codexr/core/agent-prompts/sceneNotes';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { detectLocalServers, listLocalModels, type FetchFn } from '@codexr/local-models/discovery.ts';
import { isLocalServerId, normalizeLocalBaseUrl } from '@codexr/local-models/servers.ts';
import type {
    InitializeResponse,
    McpServer,
    ReadTextFileRequest,
    ReadTextFileResponse,
    RequestPermissionRequest,
    RequestPermissionResponse,
    SessionConfigOption,
    SessionModeState,
    SessionUpdate,
    WriteTextFileRequest,
} from '@agentclientprotocol/sdk';
import {
    applySessionEvent,
    changesAgentStep,
    emptySession,
    summarize,
    titleFromPrompt,
    type AgentSessionMessage,
    type AgentSessionState,
    type AgentView,
    type BranchCompareView,
    type ChangeDiffView,
    type CompareBasesView,
    type ChatChanges,
    type ChatSearchHitView,
    type ChatSearchResult, type ContextInspectionView, type ContextMcpServerView,
    MAX_CHAT_SEARCH_HITS,
    MAX_SUBAGENTS,
    type ImportableSession,
    type InstallDescription,
    type LoginTerminal,
    type RemoteControlView,
    type PermissionOptionView,
    type ProjectSessions,
    type SessionCost,
    type MessageImageView,
    type PromptCommandView,
    type SessionEvent,
    type SessionSummary,
    type SideQuestionEvent,
    type ToolKind,
    type TurnMetricDeltaView,
    type TranscriptItem,
    type SessionWorktree,
    type WorktreeAvailabilityView,
    type WorktreeCommitView,
    type WorktreeMergeView,
    type WorktreeStatusView,
    type DetectedLocalServer,
    type LocalModelList,
    type RememberedDecision,
    type PendingEditView,
} from '../../shared/agentSession.ts';
import { applyDiffs, pendingDiffs } from './pendingEdit.ts';
import { applyCursorUpdate, forkTargets, forkTitle, parseCursorUpdate, type ForkCursor, type StoredCursor } from '../../shared/sessionFork.ts';
import { normalizeProjectPath } from '../checkpoints/checkpointStore.ts';
import { compareBranchMetrics, isCommitHash, listCompareBases, readBaseVersion, sourcePathCheck, type GitTextRunner } from '@codexr/core/metrics/branchMetricsCompare';
import { isSupportedExtension } from '@codexr/core/analysis/languages/supportedLanguages';
import type { FileSetMetricsRunner } from '@codexr/core/metrics/fileVersionMeasure';
import type { GitRunner } from '../git/gitRunner.ts';
import { isSameOrInside } from '../trust/trustModel.ts';
import { AcpConnection, type AcpClientHandlers, type AgentLaunch, type ForkSessionResult } from './acpConnection.ts';
import {
    attachmentLabel,
    buildPromptBlocks,
    errorMessage,
    isAuthRequiredError,
    mapAuthMethods,
    mapConfigOptions,
    mapModes,
    mapPromptSuggestions,
    mapSessionUpdate,
    sliceLines,
    stopReasonOf,
    toolEvent,
    toolKindOf,
    type MappingContext,
    type ResolvedAttachment,
} from './acpMapping.ts';
import { diskProbe, findOnPath, loginProgram, nativeLoginProgram, type AgentCatalog } from './agentCatalog.ts';
import { checkPromptImage, findContextMentions, fitContextBlocks, isContextMentionKind, isImageThumbnail, MAX_PROMPT_IMAGES, normalizeMentionPath } from '@codexr/core/agent-prompts/contextMentions';
import type { PromptTemplate } from '@codexr/core/agent-prompts/promptLibrary';
import { expandLibraryCommand, promptCommandViews, readPromptLibrary, resolveContext, type ContextRequest, type ContextSources, type PlaceholderSnapshots } from './promptContext.ts';
import {
    commandLine,
    isRemoteControlInFlight,
    isRemoteControlPrompt,
    needsClaudeAiSignIn,
    offersRemoteControl,
    parseCloudSessionRef,
    parseRemoteControlReply,
    remoteControlPrompt,
    remoteControlSessionMeta,
    type AutoRemoteControlMode,
    resumeArgs,
    teleportArgs,
    type RemoteControlReply,
} from '@codexr/core/claude-sessions/claudeSessionContinuity';
import {
    CHAT_SYNC_TOOLS,
    OWN_WRITE_GRACE_MS,
    agentSupportsSync,
    canSync,
    chatSyncStoreFolder,
    continueCommand,
    isChatSyncTool,
    planChatSync,
    type ChatSyncToolId,
    type ListedToolSession,
} from '@codexr/core/chat-sync/chatSync';
import { isOpenTargetId, openTarget, openTargets, usableOpenTargets, type LinkAppId, type OpenTargetEnvironment } from '@codexr/core/chat-sync/openTargets';
import { newAgentCost } from '@codexr/core/agent-prompts/agentActivity';
import { RECONNECT_POLICY, reconnectDelay, shouldReconnect } from '@codexr/core/agent-connections/agentConnections';
import { readOnlyModeId, refusalOption, sideQuestionPrompt, validSideQuestion } from '@codexr/core/agent-prompts/sideQuestion';
import { READER_NAMES, relativeTo } from '@codexr/core/agent-context/instructionFiles';
import { readInstructionFiles } from '@codexr/core/agent-context/instructionFilesFs';
import { MAX_QUERY_LENGTH, normalizeQuery, searchChat } from '@codexr/core/agent-transcript/transcriptSearch';
import { createSnooze, parseSnooze, snoozeEnded, SNOOZE_KINDS, type SnoozeKind } from '@codexr/core/agent-board/sessionInbox';
import { markdownFileName, renderTranscriptMarkdown, type TranscriptMarkdownOptions } from '@codexr/core/agent-transcript/transcriptMarkdown';
import { parsePresetId, type AgentInstaller } from './agentInstaller.ts';
import { AgentTerminals, type AgentProcessRegistry } from './agentTerminals.ts';
import { isSessionId, type SessionStore } from './sessionStore.ts';
import { canUseWorktrees, commitAll, createWorktree, mergeIntoCurrent, removeWorktree, worktreeStatus, WorktreeError, type WorktreeInfo } from '@codexr/core/worktrees/worktreeManager';
import { runWorktreeGit } from '@codexr/core/worktrees/worktreeGit';
import { decisionIn, listDecisions as listRememberedDecisions, withDecision, withoutDecision } from './rememberedDecisions.ts';

/**
 * AF1: the agent-first chat in the main process. It owns the authoritative
 * state of every open chat, starts one ACP agent process per chat when the
 * chat first needs it (in the chat's project folder, only when that folder is
 * trusted), turns the agent's `session/update`s into `SessionEvent`s, applies
 * them with the shared reducer and streams them to the window that owns the
 * chat, and answers the agent's requests: files inside the project, terminals
 * shown in tool cards, and permissions the person answers in the chat
 * (`allow_always` / `reject_always` are remembered per agent and tool kind).
 *
 * A chat belongs to the folder open in the window that created it; another
 * window can read it but only a window with that folder open can continue it.
 * No desktop host here: windows are `WindowPort`s and everything the IDE provides
 * (files, terminals, trust, checkpoints, MCP servers) is injected, so the
 * whole flow is unit-tested against an in-process fake agent.
 */

/** The window side of a chat: where its events go. `id` is the webContents id. */
/** #824: the agent a chat's MCP servers are being built for, as its `initialize` answer described it. */
export interface AgentMcpContext {
    readonly agentRef: string;
    /** `agentCapabilities` from `initialize` (`mcpCapabilities.http` / `.sse`). */
    readonly agentCapabilities: unknown;
}

export interface WindowPort {
    readonly id: number;
    send(message: AgentSessionMessage): void;
    isDestroyed(): boolean;
}

export interface KeyValueStore {
    get<T>(key: string): T | undefined;
    update(key: string, value: unknown): Promise<void>;
}

export interface AgentSessionServiceOptions {
    readonly catalog: AgentCatalog;
    /** #311/#314: how local model servers are asked for their models (Node's fetch by default; tests inject one). */
    readonly localFetch?: FetchFn;
    /** AF2: installs presets' adapters on request; absent in the smoke run (no download may happen). */
    readonly installer?: AgentInstaller;
    readonly store: SessionStore;
    /**
     * #942 (M1): the snoozed chats (`SessionSnooze` by chat id), kept beside
     * the chat store, never in the agent's session. Absent, snoozing refuses.
     */
    readonly snoozes?: KeyValueStore;
    /** Where `allow_always` / `reject_always` answers are kept. */
    readonly decisions: KeyValueStore;
    /** #770: the `agents.rememberDecisions` setting; false, a new "always" answer applies once and is not stored. Absent: on. */
    readonly rememberDecisions?: () => Promise<boolean>;
    /** The folder open in the window, or null. */
    readonly rootOf: (window: WindowPort) => string | null;
    readonly isTrusted: (window: WindowPort) => boolean;
    /** The text the agent reads for a file: the window's unsaved buffer when the IDE has one, else the disk. */
    readonly readText: (absolutePath: string) => Promise<string>;
    readonly writeText: (absolutePath: string, content: string) => Promise<void>;
    /**
     * Runs an agent's login command in a new terminal of the window (terminal
     * login methods): resolves once it runs, with a promise of its exit code.
     */
    /**
     * #297: runs a login program directly (no shell) in a terminal of the window.
     */
    readonly openTerminal: (window: WindowPort, request: { readonly command: string; readonly args: readonly string[]; readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly title: string; readonly cols: number; readonly rows: number }) => Promise<{ readonly terminal: LoginTerminal; readonly exited: Promise<number> }>;
    /**
     * The MCP servers a chat gets in `session/new`, `session/load` and fork:
     * the IDE's own server, plus (#824) the servers the person turned on for
     * that agent, filtered by what it advertised in `initialize`. Default none.
     */
    readonly mcpServers?: (workspaceRoot: string | null, agent: AgentMcpContext) => readonly McpServer[] | Promise<readonly McpServer[]>;
    /** Takes a checkpoint before a prompt is sent (AF6); its id is recorded on the person's message. */
    readonly beforePrompt?: (sessionId: string, workspaceRoot: string) => Promise<{ readonly checkpointId: string } | null>;
    /**
     * After each turn: how many files the agent changed that still await
     * review (AF5), sent as `pending-changes`. `turnId` is the id of the
     * turn-end item, for `attachMetricDelta` (AF9).
     */
    readonly afterTurn?: (sessionId: string, workspaceRoot: string, turnId: string) => Promise<number | null>;
    /**
     * AF12: the IDE's own folder for chat worktrees (`<userData>/worktrees`),
     * outside every project; absent, a chat cannot have a worktree.
     */
    readonly worktreeStorageDir?: string;
    /** The review of a chat's changes and its checkpoints (AF5, AF6); absent, the review calls refuse. */
    readonly review?: ChangeReview;
    /**
     * #946: git and the backend's functions mode on a set of files, for
     * comparing a chat's folder against the last commit or a branch (the
     * Changes view's "Compare against"); absent, those calls refuse.
     */
    readonly branchCompare?: { readonly git: GitRunner; readonly measure: FileSetMetricsRunner; readonly maxFiles?: number };
    /**
     * Agent Flow (#319, AG7): sees every event of every chat (the XR scene's
     * live trace sources) and opens a chat on the table. Absent, "Watch in XR"
     * refuses.
     */
    /**
     * #456: whether Claude Code chats start with Remote Control (the
     * `agents.claude.remoteControl` setting). #986: `ask` is answered the
     * first time a chat is opened on claude.ai, never when a chat starts.
     * Absent, chats start without it.
     */
    /**
     * #953: sync with the agents' own tools: the `agents.chatSync.<tool>`
     * settings (off by default), a nudge to the watcher when one changes, and
     * where the sessions removed from the list are remembered. Absent (the
     * smoke run), nothing syncs.
     */
    readonly chatSync?: {
        enabled(tool: ChatSyncToolId): Promise<boolean>;
        set(tool: ChatSyncToolId, on: boolean): Promise<void>;
        changed?(): void;
        readonly dismissed: { get<T>(key: string): T | undefined; update(key: string, value: unknown): Promise<void> };
    };
    /** #984: which apps Open in links can reach on this computer (Claude Code for VS Code, the Codex app). Absent, they count as present. */
    readonly openInApps?: () => Promise<Partial<Record<LinkAppId, boolean>>>;
    readonly claudeRemoteControl?: {
        mode(): Promise<AutoRemoteControlMode>;
        remember(mode: 'always' | 'never'): Promise<void>;
    };
    readonly agentFlow?: {
        onEvent(info: { readonly state: AgentSessionState; readonly root: string; readonly workRoot: string }, event: SessionEvent): void;
        watch(info: { readonly state: AgentSessionState; readonly root: string; readonly workRoot: string }): number;
        forget(sessionId: string, agentSessionId?: string | null): void;
    };
    /**
     * #523: the part of a chat's reported cost not recorded yet, in US dollars
     * (the usage ledger's unit; other currencies show in the chat only).
     * Absent, reported costs are only shown.
     */
    readonly recordCost?: (call: { readonly agent: string; readonly provider: string; readonly model: string; readonly reportedCost: number }) => void;
    /** #522: the live data behind `@hotspots`, `@metrics:<file>`, `@diff` and the library's placeholders; absent, they say they are unavailable. */
    readonly contextSources?: ContextSources;
    /** #528: the prompt library of a project; default `.codexr/prompts/*.md` on disk plus the built-in prompts. */
    readonly promptLibrary?: (root: string) => Promise<PromptTemplate[]>;
    /** Starts an agent (tests connect to an in-process agent instead). */
    readonly connect?: (launch: AgentLaunch, cwd: string, handlers: AcpClientHandlers) => AcpConnection;
    /** False in the smoke run: no agent process may start. */
    readonly spawnAllowed: boolean;
    /** An empty folder of the IDE's own where agents are probed and logged in. */
    readonly probeDir: string;
    readonly homeDir: string;
    /** "Open in": opens an agent app's deep link (vscode://anthropic.claude-code/..., codex://threads/...) with the OS. Absent, no app link opens. */
    readonly openExternal?: (url: string) => Promise<void>;
    /** The environment of the commands agents run in terminals. */
    readonly terminalEnv: Readonly<Record<string, string>>;
    /** O22 (#524): where the commands agents run are reported, so the Rust core kills them if this process dies. */
    readonly agentProcesses?: AgentProcessRegistry;
    readonly platform?: NodeJS.Platform;
    readonly log?: (line: string) => void;
    readonly now?: () => string;
    /** How long an agent has to start (`initialize` plus `session/new`), ms. */
    readonly startTimeoutMs?: number;
    /** How long a cancelled turn may take to end before the agent is stopped, ms. */
    readonly cancelGraceMs?: number;
    /** #1096: the reconnection back-off (tests shorten it); the shared RECONNECT_POLICY otherwise. */
    readonly reconnectPolicy?: { readonly maxAttempts: number; readonly baseDelayMs: number; readonly maxDelayMs: number };
}

/** What the chat needs from the checkpoints (AF5, AF6): `SessionChanges` in the IDE. Paths are project-relative. */
export interface ChangeReview {
    pending(sessionId: string, root: string): Promise<ChatChanges>;
    diff(sessionId: string, root: string, path: string): Promise<{ readonly oldText: string | null; readonly newText: string | null }>;
    keep(sessionId: string, root: string, paths: readonly string[] | 'all'): Promise<void>;
    undo(sessionId: string, root: string, paths: readonly string[] | 'all'): Promise<unknown>;
    /** #521: per-hunk Keep/Undo of one file (absent: the review offers per-file decisions only). */
    keepHunks?(sessionId: string, root: string, path: string, hunkIds: readonly string[]): Promise<void>;
    undoHunks?(sessionId: string, root: string, path: string, hunkIds: readonly string[]): Promise<void>;
    previewRestore(root: string, checkpointId: string): Promise<string[]>;
    restoreCheckpoint(root: string, checkpointId: string): Promise<string[]>;
    forget?(sessionId: string): Promise<void>;
}

const MAX_REVIEW_PATHS = 5000;
const MAX_HUNK_IDS = 5000;

/** #521: hunk ids from the renderer (core/agent-review `hunkId`): a non-empty list of short strings. */
function hunkIds(value: unknown): readonly string[] {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_HUNK_IDS) {
        throw new Error('Invalid list of changes.');
    }
    return [...new Set(value.map((entry) => requireString(entry, 'change id', 64)))];
}

/** Paths from the renderer: an array of project-relative paths (normalised), or 'all'. */
function reviewPaths(value: unknown): readonly string[] | 'all' {
    if (value === 'all') {
        return 'all';
    }
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REVIEW_PATHS) {
        throw new Error('Invalid list of files.');
    }
    return [...new Set(value.map((entry) => normalizeProjectPath(requireString(entry, 'file path'))))];
}

interface PendingPermission {
    readonly options: readonly PermissionOptionView[];
    readonly toolKind: ToolKind;
    readonly resolve: (response: RequestPermissionResponse) => void;
}

interface AgentRuntime {
    readonly connection: AcpConnection;
    readonly sessionId: string;
    readonly init: InitializeResponse;
    readonly terminals: AgentTerminals;
}

/** #522: the renderer's attachments, checked and sorted by what they become. */
interface ParsedAttachments {
    readonly resolved: ResolvedAttachment[];
    readonly labels: string[];
    readonly contexts: ContextRequest[];
    readonly images: { readonly mimeType: string; readonly data: string }[];
    readonly imageViews: MessageImageView[];
    readonly snapshots: { -readonly [K in keyof PlaceholderSnapshots]: PlaceholderSnapshots[K] };
    /** #591: notes pinned on scene nodes, checked; they become one text block. */
    readonly sceneNotes: SceneNoteInput[];
    /** #949: elements picked in the local preview, checked; they become one text block, their screenshots images. */
    readonly pageElements: { readonly element: PageElementInput; readonly screenshot?: { readonly mimeType: string; readonly data: string } }[];
}

/** #522/#528: what `prompt` sends and records. */
interface PreparedMessage {
    /** What the agent receives (a library command expanded). */
    readonly text: string;
    readonly resolved: readonly ResolvedAttachment[];
    readonly labels: readonly string[];
    readonly contexts: readonly { readonly label: string; readonly text: string }[];
    readonly images: readonly { readonly mimeType: string; readonly data: string }[];
    readonly imageViews: readonly MessageImageView[];
    /** #949: picked page elements; their block is written once the agent says whether it takes images (`withPageElements`). */
    readonly pageElements: ParsedAttachments['pageElements'];
}

/**
 * #949: the message's picked elements as one more context block, after the
 * rest; a screenshot goes as an image only to an agent that accepts images.
 */
function withPageElements(message: PreparedMessage, acceptsImages: boolean): { contexts: PreparedMessage['contexts']; images: PreparedMessage['images'] } {
    if (message.pageElements.length === 0) {
        return { contexts: message.contexts, images: message.images };
    }
    const images = [...message.images];
    const shots = message.pageElements.map((entry) => acceptsImages && entry.screenshot !== undefined && images.length < MAX_PROMPT_IMAGES && images.push(entry.screenshot) > 0);
    return { contexts: [...message.contexts, { label: 'picked elements', text: pageElementsPrompt(message.pageElements.map((entry) => entry.element), shots) }], images };
}

interface Live {
    state: AgentSessionState;
    /** #1096: the next close of the agent was asked for (a stop of a hung turn): no reconnection. */
    closeRequested: boolean;
    /** #1096: automatic reconnection after an unexpected stop. */
    readonly reconnect: { attempts: number; timer: ReturnType<typeof setTimeout> | null; connectedAt: number };
    readonly root: string;
    ownerId: number | null;
    agent: AgentRuntime | null;
    starting: Promise<AgentRuntime> | null;
    turnActive: boolean;
    cancelRequested: boolean;
    cancelTimer: ReturnType<typeof setTimeout> | null;
    replaying: boolean;
    /** #298: the person's messages of an imported history arrive in chunks; they are joined here. */
    importedUser: string | null;
    /** #431: a message typed on claude.ai (Remote Control) arrives in chunks too. */
    remoteUser: string | null;
    /** #987: the agent was started with Remote Control, which Claude Code connects by itself after the session opens. */
    remoteAtStartup: boolean;
    /** #987: the answer to a `/remote-control` the IDE sent itself, kept out of the transcript. */
    remoteCommand: { text: string } | null;
    /** #987: one Remote Control change at a time; a second request waits for the first. */
    remoteChange: Promise<RemoteControlView> | null;
    /** #987: who waits for the next Remote Control state (the adapter's own notice). */
    remoteWaiters: ((view: RemoteControlView | null) => void)[];
    configRaw: readonly SessionConfigOption[];
    readonly permissions: Map<string, PendingPermission>;
    readonly terminalBuffer: Map<string, { output: string; exitCode?: number | null; truncated: boolean }>;
    terminalTimer: ReturnType<typeof setTimeout> | null;
    /** #531: the session cursors the running agent announced (they die with its process). */
    cursors: Map<string, StoredCursor>;
    /** #531: the agent's id of a user message -> the chat's own message id. */
    readonly agentUserIds: Map<string, string>;
    /** #531: the agent's user message ids met in a `session/load` replay, in order. */
    replayUserIds: string[];
    /** #531: whether the agent forks sessions (null until it started once). */
    forkWhole: boolean | null;
    /** #531: sessions forked off this chat's agent, whose updates belong to other chats. */
    readonly foreignSessions: Set<string>;
    /** #587: the subagent sessions the running agent announced; their own updates stay out of this transcript. */
    readonly subagentSessions: Set<string>;
    /** #953: until when (ms) the tool's updated time of this session may move because of this IDE (a turn, a reload, its agent exiting). */
    ownWriteUntil: number;
    /** #944: the MCP servers passed when the agent's session last started (null until then). */
    mcpServers: readonly ContextMcpServerView[] | null;
    /** #943: the running turn is being stopped by "Send now": its end is marked interrupted. */
    sendNowCancel: boolean;
    /** #592: side questions in flight, by the forked session's id (their updates never reach this transcript). */
    readonly sides: Map<string, SideQuestion>;
}

/** #592: one side question, asked in a fork of the chat's session on the chat's own agent. */
interface SideQuestion {
    readonly id: string;
    readonly forkSessionId: string;
    readonly agent: AgentRuntime;
    /** The window that asked: it alone hears the answer. */
    readonly windowId: number;
    cancelled: boolean;
}

/** #943: the agent takes a message into its running turn (`_session/steering`, advertised in `initialize`'s `_meta`). */
export function supportsSteering(init: InitializeResponse): boolean {
    const meta = (init as { readonly _meta?: unknown })._meta;
    const steering = meta && typeof meta === 'object' ? (meta as Record<string, unknown>)['steering'] : undefined;
    return !!steering && typeof steering === 'object' && (steering as Record<string, unknown>)['supported'] === true;
}

/** #944: an MCP server as the context inspector names it (never its command, arguments or headers). */
function mcpServerView(server: McpServer): ContextMcpServerView {
    const type = (server as { readonly type?: unknown }).type;
    return { name: server.name, transport: type === 'http' || type === 'sse' ? type : 'stdio' };
}

/** #531: `session/fork` (unstable) and a way to reopen the fork in its own process (`session/load`). */
function supportsFork(init: InitializeResponse): boolean {
    const capabilities = init.agentCapabilities as { readonly loadSession?: unknown; readonly sessionCapabilities?: { readonly fork?: unknown } } | undefined;
    const fork = capabilities?.sessionCapabilities?.fork;
    return capabilities?.loadSession === true && !!fork && typeof fork === 'object';
}

function supportsClose(init: InitializeResponse): boolean {
    const close = (init.agentCapabilities as { readonly sessionCapabilities?: { readonly close?: unknown } } | undefined)?.sessionCapabilities?.close;
    return !!close && typeof close === 'object';
}

const DECISIONS_KEY = 'decisions';
const MAX_PROMPT_LENGTH = 200_000;
const MAX_ATTACHMENTS = 50;
const MAX_EMBEDDED_FILE = 256 * 1024;
const MAX_READ_FILE = 10 * 1024 * 1024;
const TERMINAL_FLUSH_MS = 50;
/** #987: how long a chat waits for Claude Code to finish connecting Remote Control by itself. */
const REMOTE_STARTUP_WAIT_MS = 20_000;
/** #537: how often the other windows hear which chats' agents moved on (one batched message). */
const ACTIVITY_BROADCAST_MS = 500;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
/** #297: how often to ask `auth/status` again while the agent answers `unknown`. */
const AUTH_STATUS_ATTEMPTS = 4;
const AUTH_STATUS_RETRY_MS = 750;
/** #298: at most this many chats are offered for import, read in at most this many pages. */
const MAX_IMPORT = 200;
/** #953: where the sessions removed from the IDE's list are kept (per folder), so sync does not bring them back. */
const DISMISSED_KEY = 'dismissed';
const MAX_DISMISSED = 500;
const MAX_IMPORT_PAGES = 20;

/** #298: an imported chat's title: the agent's, cleaned, or a neutral one. */
function importTitle(value: unknown): string {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text ? (text.length > 80 ? `${text.slice(0, 79)}...` : text) : 'Imported chat';
}

/** Fails with `message` when `promise` takes longer than `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), ms);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error: unknown) => {
                clearTimeout(timer);
                reject(error instanceof Error ? error : new Error(errorMessage(error)));
            },
        );
    });
}

function requireString(value: unknown, what: string, max = 4096): string {
    if (typeof value !== 'string' || !value || value.length > max) {
        throw new Error(`Invalid ${what}.`);
    }
    return value;
}

async function isDirectory(dir: string): Promise<boolean> {
    return (await fs.promises.stat(dir).catch(() => null))?.isDirectory() === true;
}

/** AF12: the project's current branch (where a merge lands), or null when detached or unknown. */
async function currentBranch(repoRoot: string): Promise<string | null> {
    try {
        const result = await runWorktreeGit(repoRoot, ['symbolic-ref', '-q', '--short', 'HEAD'], { okExitCodes: [1] });
        return result.exitCode === 0 ? result.stdout.trim() || null : null;
    } catch {
        return null;
    }
}

/** A handler set that refuses everything: probes and logins never run a turn. */
const REFUSING_HANDLERS: AcpClientHandlers = {
    onUpdate: () => undefined,
    requestPermission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
    readTextFile: () => Promise.reject(new Error('No project is open for this agent.')),
    writeTextFile: () => Promise.reject(new Error('No project is open for this agent.')),
    createTerminal: () => Promise.reject(new Error('No project is open for this agent.')),
    terminalOutput: () => {
        throw new Error('Unknown terminal.');
    },
    waitForTerminalExit: () => Promise.reject(new Error('Unknown terminal.')),
    killTerminal: () => undefined,
    releaseTerminal: () => undefined,
};

/** #1004: why the Worktree bar cannot commit, merge or discard an alternative future's worktree. */
export const FUTURES_OWNED_WORKTREE = 'This worktree belongs to an alternative futures session. Adopt or discard it from the Futures board.';

export class AgentSessionService {
    private readonly options: AgentSessionServiceOptions;
    private readonly live = new Map<string, Live>();
    private readonly ports = new Map<number, WindowPort>();
    /** #538: the latest chat search of each window; an older one still reading stops. */
    private readonly searchGenerations = new Map<number, number>();
    private readonly platform: NodeJS.Platform;
    private readonly now: () => string;
    private sessionsChangedTimer: ReturnType<typeof setTimeout> | null = null;
    /** #537: chats whose step changed since the last activity broadcast, with the window that owned them then. */
    private readonly activity = new Map<string, number | null>();
    private activityTimer: ReturnType<typeof setTimeout> | null = null;
    private stopped = false;
    /** #456: the one pending "continue Claude Code chats on claude.ai?" question. */
    private storageReal: string | null | undefined = undefined;
    /** #1004: in-process observers of one chat's events (the futures board's agent port). */
    private readonly observers = new Map<string, Set<(event: SessionEvent, state: AgentSessionState) => void>>();

    constructor(options: AgentSessionServiceOptions) {
        this.options = options;
        this.platform = options.platform ?? process.platform;
        this.now = options.now ?? (() => new Date().toISOString());
    }

    // ---- Agents -------------------------------------------------------------

    async listAgents(window: WindowPort): Promise<readonly AgentView[]> {
        this.remember(window);
        return Promise.all((await this.options.catalog.list()).map((view) => this.withChatSync(view)));
    }

    async probeAgent(window: WindowPort, ref: unknown): Promise<AgentView> {
        this.remember(window);
        const agentRef = requireString(ref, 'agent', 200);
        const builtin = agentRef.startsWith('builtin:') ? await this.options.catalog.builtinView(agentRef) : null;
        if (builtin) {
            return builtin;
        }
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Unknown agent.');
        }
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found || !this.options.spawnAllowed) {
            return this.withChatSync(await this.options.catalog.view(definition));
        }
        const connection = await this.openScratchConnection(resolution.launch);
        try {
            await this.checkLogin(agentRef, connection);
        } finally {
            connection.close();
        }
        this.broadcast({ kind: 'agents-changed' });
        return this.withChatSync(await this.options.catalog.view(definition));
    }

    async saveCustomAgent(window: WindowPort, input: unknown, id: unknown, confirm: (commandLine: string) => Promise<boolean>): Promise<AgentView> {
        this.remember(window);
        const existing = typeof id === 'string' ? this.options.catalog.customAgents().find((agent) => agent.id === id) : undefined;
        const parsedLine = (() => {
            const value = input as { command?: unknown; args?: unknown } | null;
            const parts = [String(value?.command ?? ''), ...(Array.isArray(value?.args) ? value.args.map(String) : [])];
            return parts.map((part) => (/\s|^$/.test(part) ? `"${part}"` : part)).join(' ');
        })();
        // The command line came from the page: the person confirms it in a dialog the page cannot answer,
        // unless it is exactly what was confirmed before.
        const unchanged = existing && JSON.stringify([existing.command, existing.args, existing.env ?? {}]) === JSON.stringify([(input as { command?: unknown })?.command, (input as { args?: unknown })?.args ?? [], (input as { env?: unknown })?.env ?? {}]);
        if (!unchanged && !(await confirm(parsedLine))) {
            throw new Error('The agent was not saved.');
        }
        const definition = await this.options.catalog.saveCustom(input, id);
        this.broadcast({ kind: 'agents-changed' });
        return this.options.catalog.view(definition);
    }

    async removeCustomAgent(window: WindowPort, id: unknown): Promise<void> {
        this.remember(window);
        await this.options.catalog.removeCustom(id);
        this.broadcast({ kind: 'agents-changed' });
    }

    /** #313: local models run the IDE's own agent bundle, so no command line needs confirming. */
    async saveLocalModel(window: WindowPort, input: unknown, id: unknown): Promise<AgentView> {
        this.remember(window);
        const definition = await this.options.catalog.saveLocal(input, id);
        this.broadcast({ kind: 'agents-changed' });
        return this.options.catalog.view(definition);
    }

    async removeLocalModel(window: WindowPort, id: unknown): Promise<void> {
        this.remember(window);
        await this.options.catalog.removeLocal(id);
        this.broadcast({ kind: 'agents-changed' });
    }

    private localFetch(): FetchFn {
        return this.options.localFetch ?? ((input, init) => fetch(input, init));
    }

    /** #311: the models a local server offers; a saved model's stored key is used when none is typed. */
    async listLocalModels(window: WindowPort, server: unknown, baseUrl: unknown, apiKey: unknown, id: unknown): Promise<LocalModelList> {
        this.remember(window);
        if (!isLocalServerId(server)) {
            return { ok: false, error: 'Pick the server that runs the model.' };
        }
        let url: string;
        try {
            url = normalizeLocalBaseUrl(typeof baseUrl === 'string' && baseUrl.length <= 2048 ? baseUrl : '');
        } catch (error) {
            return { ok: false, error: errorMessage(error) };
        }
        const typed = typeof apiKey === 'string' && apiKey.trim() && apiKey.length <= 4096 ? apiKey.trim() : undefined;
        const stored = !typed && typeof id === 'string' ? this.options.catalog.localKey(id) : undefined;
        return listLocalModels(url, { fetch: this.localFetch(), apiKey: typed ?? stored, serverId: server });
    }

    /** #314: probes the known servers' default ports on this machine, only now that the person asked. */
    async detectLocalServers(window: WindowPort): Promise<DetectedLocalServer[]> {
        this.remember(window);
        const found = await detectLocalServers(this.localFetch());
        return found.map((entry) => ({ server: entry.serverId, label: entry.label, baseUrl: entry.baseUrl, models: entry.models }));
    }

    async login(window: WindowPort, ref: unknown, methodId: unknown, cols?: unknown, rows?: unknown): Promise<LoginTerminal | null> {
        this.remember(window);
        const agentRef = requireString(ref, 'agent', 200);
        const method = requireString(methodId, 'login method', 200);
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Only an ACP agent signs in here; the built-in agent uses the keys of the Agents view.');
        }
        if (!this.options.spawnAllowed) {
            throw new Error('Agents cannot start in this mode.');
        }
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found) {
            throw new Error(resolution.detail);
        }
        if (!this.options.catalog.state(agentRef)?.authMethods) {
            await this.probeAgent(window, agentRef);
        }
        const spec = this.options.catalog.state(agentRef)?.authMethods?.find((candidate) => candidate.view.id === method);
        if (!spec) {
            throw new Error('The agent does not offer that login method.');
        }
        if (spec.view.type === 'env') {
            throw new Error(`${spec.view.name}: put the key in the agent's environment (a custom agent's environment, or the environment the IDE starts with), then try again.`);
        }
        if (spec.view.type === 'terminal') {
            const launch = resolution.launch;
            const program = await nativeLoginProgram(loginProgram(launch, spec), {
                platform: this.platform,
                arch: process.arch,
                env: launch.env,
                exists: (file) => fs.promises.stat(file).then((stat) => stat.isFile(), () => false),
            });
            const cwd = this.options.rootOf(window) ?? this.options.homeDir;
            const size = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 1000 ? value : fallback);
            const opened = await this.options.openTerminal(window, {
                ...program,
                cwd,
                env: { ...launch.env, ...(spec.env ?? {}) },
                title: `${definition.name}: ${spec.view.name}`,
                cols: size(cols, 100),
                rows: size(rows, 30),
            });
            // Once the login command ends, the agent is probed again; the picker hears `agents-changed`.
            void opened.exited
                .then(() => this.probeAgent(window, agentRef))
                .catch((error: unknown) => this.options.log?.(`Could not check ${definition.name} after its login: ${errorMessage(error)}`));
            return opened.terminal;
        }
        const connection = await this.openScratchConnection(resolution.launch);
        try {
            // ACP: `initialize` first; Gemini CLI loads its configuration there and Codex starts its server.
            const init = await withTimeout(connection.initialize(), this.options.startTimeoutMs ?? 60_000, 'The agent did not answer initialize in time.');
            await withTimeout(connection.authenticate(method), LOGIN_TIMEOUT_MS, 'The login took too long.');
            await this.checkLogin(agentRef, connection, init);
        } finally {
            connection.close();
        }
        this.broadcast({ kind: 'agents-changed' });
        return null;
    }

    /**
     * #297: an `api-key` method. The key is kept by the catalog (OS secret
     * store) and given to this agent alone as its provider's environment
     * variable, then the agent authenticates with that method in a scratch
     * connection started with it. The key never reaches the page again.
     */
    async signInWithKey(window: WindowPort, ref: unknown, methodId: unknown, apiKey: unknown): Promise<AgentView> {
        this.remember(window);
        const agentRef = requireString(ref, 'agent', 200);
        const method = requireString(methodId, 'login method', 200);
        const key = typeof apiKey === 'string' ? apiKey.trim() : '';
        if (!key || key.length > 1000 || /\s/.test(key)) {
            throw new Error('Paste the key: one line, with no spaces.');
        }
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Only an ACP agent signs in here; the built-in agent uses the keys of the Agents view.');
        }
        if (!this.options.spawnAllowed) {
            throw new Error('Agents cannot start in this mode.');
        }
        if (!this.options.catalog.state(agentRef)?.authMethods) {
            await this.probeAgent(window, agentRef);
        }
        const spec = this.options.catalog.state(agentRef)?.authMethods?.find((candidate) => candidate.view.id === method);
        if (!spec || spec.view.type !== 'api-key' || !spec.view.provider) {
            throw new Error('The agent does not take a key with that login method.');
        }
        await this.options.catalog.saveKey(agentRef, spec.view.provider, key);
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found) {
            throw new Error(resolution.detail);
        }
        const connection = await this.openScratchConnection(resolution.launch);
        try {
            await withTimeout(connection.initialize(), this.options.startTimeoutMs ?? 60_000, 'The agent did not answer initialize in time.');
            await withTimeout(connection.authenticate(method), LOGIN_TIMEOUT_MS, 'The login took too long.');
        } catch (error) {
            connection.close();
            // A key the agent refused is not kept.
            await this.options.catalog.forgetKey(agentRef);
            this.broadcast({ kind: 'agents-changed' });
            throw new Error(`${definition.name} did not accept the key: ${errorMessage(error)}`);
        }
        connection.close();
        return this.probeAgent(window, agentRef);
    }

    /** #297: the agent starts without the key it was given from now on. */
    async forgetKey(window: WindowPort, ref: unknown): Promise<AgentView> {
        this.remember(window);
        const agentRef = requireString(ref, 'agent', 200);
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Unknown agent.');
        }
        await this.options.catalog.forgetKey(agentRef);
        this.broadcast({ kind: 'agents-changed' });
        return this.probeAgent(window, agentRef);
    }

    // ---- Installing presets (AF2) ------------------------------------------

    private requireInstaller(): AgentInstaller {
        if (!this.options.installer) {
            throw new Error('Installing agents is not available in this mode.');
        }
        return this.options.installer;
    }

    /** What installing a preset would download: read from the registry now, because the person asked. */
    describeInstall(window: WindowPort, presetId: unknown): Promise<InstallDescription> {
        this.remember(window);
        const id = parsePresetId(presetId);
        return this.requireInstaller().describe(id);
    }

    /**
     * Installs or updates a preset after `confirm` (a native dialog the page
     * cannot answer) accepted the description. npm's output streams to every
     * window as `install-progress`; the agents list hears `agents-changed`.
     */
    async installAgent(window: WindowPort, presetIdInput: unknown, confirm: (description: InstallDescription) => Promise<boolean>): Promise<boolean> {
        this.remember(window);
        const presetId = parsePresetId(presetIdInput);
        const installer = this.requireInstaller();
        const progress = (extra: { line?: string; done?: boolean; error?: string }): void => this.broadcast({ kind: 'install-progress', presetId, action: 'install', ...extra });
        let started = false;
        try {
            const done = await installer.install(presetId, async (description) => {
                started = await confirm(description);
                return started;
            }, (line) => progress({ line }));
            if (started) {
                progress({ done: true });
            }
            return done;
        } catch (error) {
            if (started) {
                progress({ done: true, error: errorMessage(error) });
            }
            throw error;
        } finally {
            if (started) {
                this.options.catalog.forget(`acp:${presetId}`);
                this.broadcast({ kind: 'agents-changed' });
            }
        }
    }

    /** Removes a preset the IDE installed, after `confirm`. */
    async uninstallAgent(window: WindowPort, presetIdInput: unknown, confirm: (packageName: string, version: string) => Promise<boolean>): Promise<boolean> {
        this.remember(window);
        const presetId = parsePresetId(presetIdInput);
        const installer = this.requireInstaller();
        const progress = (extra: { line?: string; done?: boolean; error?: string }): void => this.broadcast({ kind: 'install-progress', presetId, action: 'uninstall', ...extra });
        let started = false;
        try {
            const done = await installer.uninstall(presetId, async (packageName, version) => {
                started = await confirm(packageName, version);
                return started;
            }, (line) => progress({ line }));
            if (started) {
                progress({ done: true });
            }
            return done;
        } catch (error) {
            if (started) {
                progress({ done: true, error: errorMessage(error) });
            }
            throw error;
        } finally {
            if (started) {
                this.options.catalog.forget(`acp:${presetId}`);
                this.broadcast({ kind: 'agents-changed' });
            }
        }
    }

    /** Starts an agent in the IDE's own empty folder, initialised and recorded in the catalogue. */
    private async openScratchConnection(launch: AgentLaunch): Promise<AcpConnection> {
        await fs.promises.mkdir(this.options.probeDir, { recursive: true });
        const connection = this.connectAgent(launch, this.options.probeDir, REFUSING_HANDLERS);
        return connection;
    }

    /** `initialize` then `session/new`: ready, needs a login, or failing (and why). */
    private async checkLogin(agentRef: string, connection: AcpConnection, initialized?: InitializeResponse): Promise<void> {
        const timeout = this.options.startTimeoutMs ?? 60_000;
        let init: InitializeResponse;
        try {
            init = initialized ?? (await withTimeout(connection.initialize(), timeout, 'The agent did not answer initialize in time.'));
        } catch (error) {
            this.options.catalog.setState(agentRef, { availability: 'error', detail: errorMessage(error) });
            return;
        }
        const authMethods = mapAuthMethods(init.authMethods ?? []);
        // #297: an agent may open a session while signed out and only refuse the
        // first prompt (Claude Code does), so ask who is signed in when it can say.
        const status = await readAuthStatus(connection, init, timeout);
        if (status.state === 'unauthenticated') {
            this.options.catalog.setState(agentRef, { availability: 'needs-login', detail: 'Not signed in. Use one of its sign-in buttons.', authMethods });
            return;
        }
        try {
            await withTimeout(connection.newSession(this.options.probeDir, []), timeout, 'The agent did not open a session in time.');
            this.options.catalog.setState(agentRef, { availability: 'ready', authMethods, ...(status.account ? { detail: `Signed in as ${status.account}.` } : {}) });
        } catch (error) {
            this.options.catalog.setState(agentRef, isAuthRequiredError(error)
                ? { availability: 'needs-login', detail: 'Log in to use this agent.', authMethods }
                : { availability: 'error', detail: errorMessage(error), authMethods });
        }
    }

    /** #298: the joined message of the person in an imported replay becomes a message of the chat. */
    private flushImportedUser(live: Live): void {
        const text = live.importedUser;
        live.importedUser = null;
        if (text !== null && text.trim()) {
            this.emit(live, { type: 'user', id: randomUUID(), text, at: live.state.updatedAt });
        }
    }

    /**
     * #298: the chats the agent keeps in its own history for the open folder
     * (ACP `session/list`), less those already in the IDE. The agent reads its
     * own files; the IDE never opens them.
     */
    async listImportable(window: WindowPort, ref: unknown): Promise<ImportableSession[]> {
        this.remember(window);
        const agentRef = requireString(ref, 'agent', 200);
        const root = this.options.rootOf(window);
        if (!root) {
            throw new Error('Open a folder to import its chats.');
        }
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to start an agent.');
        }
        const known = await this.linkedAgentSessions(root, agentRef);
        const listed = await this.listAgentSessions(agentRef, root);
        return listed
            .filter((info) => !known.has(info.sessionId))
            .map((info) => ({ agentSessionId: info.sessionId, title: importTitle(info.title), updatedAt: info.updatedAt ?? null }))
            .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
            .slice(0, MAX_IMPORT);
    }

    /**
     * #298, #953: the sessions the agent keeps in its own history for `root`
     * (ACP `session/list`, every page up to a bound), read by the agent itself:
     * the IDE never opens the tool's files.
     */
    private async listAgentSessions(agentRef: string, root: string): Promise<ListedToolSession[]> {
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Only an ACP agent keeps a history to import.');
        }
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found) {
            throw new Error(resolution.detail);
        }
        const connection = this.connectAgent(resolution.launch, root, REFUSING_HANDLERS);
        const timeout = this.options.startTimeoutMs ?? 60_000;
        try {
            const init = await withTimeout(connection.initialize(), timeout, 'The agent did not answer initialize in time.');
            if (!agentSupportsSync(init.agentCapabilities)) {
                throw new Error(`${definition.name} cannot list or reopen its earlier chats, so there is nothing to import.`);
            }
            const found: ListedToolSession[] = [];
            let cursor: string | undefined;
            for (let page = 0; page < MAX_IMPORT_PAGES; page += 1) {
                const response = await withTimeout(connection.listSessions(root, cursor), timeout, 'The agent did not list its chats in time.');
                for (const info of response.sessions) {
                    if (typeof info.sessionId !== 'string' || !info.sessionId || info.sessionId.length > 200) {
                        continue;
                    }
                    // Only the chats of this folder: an agent may ignore the filter.
                    if (typeof info.cwd === 'string' && !isSameOrInside(root, info.cwd, this.platform)) {
                        continue;
                    }
                    found.push({ sessionId: info.sessionId, cwd: typeof info.cwd === 'string' ? info.cwd : null, title: typeof info.title === 'string' ? info.title : null, updatedAt: typeof info.updatedAt === 'string' ? info.updatedAt : null });
                }
                cursor = typeof response.nextCursor === 'string' && response.nextCursor ? response.nextCursor : undefined;
                if (!cursor || found.length >= MAX_IMPORT) {
                    break;
                }
            }
            return found;
        } catch (error) {
            if (isAuthRequiredError(error)) {
                throw new Error(`${definition.name} needs you to sign in first.`);
            }
            throw error;
        } finally {
            connection.close();
        }
    }

    /** #298: adds chats of the agent's history to the folder's list; each reads its messages when first opened. */
    async importSessions(window: WindowPort, ref: unknown, sessions: unknown): Promise<number> {
        this.remember(window);
        const agentRef = requireString(ref, 'agent', 200);
        const root = this.options.rootOf(window);
        if (!root) {
            throw new Error('Open a folder to import its chats.');
        }
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Only an ACP agent keeps a history to import.');
        }
        if (!Array.isArray(sessions) || sessions.length > MAX_IMPORT) {
            throw new Error(`Import at most ${MAX_IMPORT} chats at a time.`);
        }
        const known = await this.linkedAgentSessions(root, agentRef);
        let added = 0;
        for (const raw of sessions as unknown[]) {
            const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
            const agentSessionId = record['agentSessionId'];
            if (typeof agentSessionId !== 'string' || !agentSessionId || agentSessionId.length > 200 || known.has(agentSessionId)) {
                continue;
            }
            const updatedAt = typeof record['updatedAt'] === 'string' && !Number.isNaN(Date.parse(record['updatedAt'])) ? new Date(record['updatedAt']).toISOString() : this.now();
            const base = emptySession({ id: randomUUID(), title: importTitle(record['title']), agentRef, agentName: definition.name, workspaceRoot: root, createdAt: updatedAt, updatedAt });
            const state: AgentSessionState = { ...base, agentSessionId, historyPending: true };
            known.add(agentSessionId);
            this.track(state, root, window.id);
            await this.options.store.saveNow(state);
            added += 1;
        }
        if (added > 0) {
            this.sessionsChanged();
        }
        return added;
    }

    // ---- #953: chat sync with the agents' own tools --------------------------

    /** The tool behind an agent, when it is a preset Code-XR can sync with. */
    private syncToolOf(agentRef: string): ChatSyncToolId | null {
        const preset = this.options.catalog.definition(agentRef)?.preset;
        return isChatSyncTool(preset) ? preset : null;
    }

    private async syncEnabled(tool: ChatSyncToolId): Promise<boolean> {
        return canSync(tool) && (await this.options.chatSync?.enabled(tool)) === true;
    }

    /** #953: the agent's sync with its own tool, for the setup card and the chat header. */
    private async withChatSync(view: AgentView): Promise<AgentView> {
        const tool = isChatSyncTool(view.preset) ? view.preset : null;
        if (!tool || !this.options.chatSync) {
            return view;
        }
        const info = CHAT_SYNC_TOOLS[tool];
        const command = continueCommand(tool, 'SESSION');
        // #984: Open in lists only what works on this computer.
        const environment = await this.openInEnvironment(tool, view);
        return {
            ...view,
            chatSync: {
                tool: info.name,
                verdict: info.verdict,
                enabled: await this.syncEnabled(tool),
                folder: chatSyncStoreFolder(tool, { home: this.options.homeDir, env: process.env }),
                continueCommand: command ? command.line.replace('SESSION', '{id}') : null,
                openIn: usableOpenTargets(openTargets(tool, 'SESSION'), environment).map((target) => ({
                    id: target.id,
                    label: target.label,
                    kind: target.kind,
                    why: target.why,
                })),
            },
        };
    }

    /** #984: the CLIs, apps and claude.ai setting Open in depends on, as found now. */
    private async openInEnvironment(tool: ChatSyncToolId, view: AgentView): Promise<OpenTargetEnvironment> {
        const command = continueCommand(tool, 'SESSION');
        const installed = view.availability !== 'missing';
        let cli = installed;
        if (tool !== 'claude' && command) {
            // Claude Code's terminal is the adapter's own CLI; the others are found on PATH.
            cli = !!(await findOnPath(command.bin, process.env, this.platform, diskProbe).catch(() => null));
        }
        const apps = this.options.openExternal ? await (this.options.openInApps?.() ?? Promise.resolve({})) : { 'claude-vscode': false, 'codex-app': false };
        const mode = tool === 'claude' ? await this.options.claudeRemoteControl?.mode() : undefined;
        return {
            cli: { [tool]: cli },
            apps,
            ...(tool === 'claude' ? { claudeAi: mode === 'never' ? 'off' as const : 'ready' as const } : {}),
        };
    }

    /**
     * #953: turns sync with the agent's own tool on or off (#985: on by
     * default, and without a confirmation). Off, the chats stay in the list as they
     * are, without the sync marks.
     */
    async setChatSync(window: WindowPort, ref: unknown, on: unknown): Promise<AgentView | false> {
        this.remember(window);
        const agentRef = requireString(ref, 'agent', 200);
        const definition = this.options.catalog.definition(agentRef);
        const tool = this.syncToolOf(agentRef);
        if (!definition || !tool || !this.options.chatSync) {
            throw new Error('Only Claude Code and Codex chats can be synced with their own tools.');
        }
        if (!canSync(tool)) {
            throw new Error(CHAT_SYNC_TOOLS[tool].why);
        }
        // #985: local and reversible (it reads the tool's own list, writes nothing there), so nothing is asked.
        const turnOn = on === true;
        await this.options.chatSync.set(tool, turnOn);
        const root = this.options.rootOf(window);
        if (!turnOn && root) {
            for (const live of await this.chatsOf(root, agentRef)) {
                if (live.state.sync) {
                    this.emit(live, { type: 'sync', sync: null });
                    await this.options.store.saveNow(live.state);
                }
            }
            this.sessionsChanged();
        }
        this.broadcast({ kind: 'agents-changed' });
        this.options.chatSync.changed?.();
        return this.withChatSync(await this.options.catalog.view(definition));
    }

    /** #953: the windows whose folder may sync now: open, with a folder, trusted. */
    syncTargets(): { readonly window: WindowPort; readonly root: string }[] {
        const targets: { window: WindowPort; root: string }[] = [];
        const roots = new Set<string>();
        for (const [id, port] of this.ports) {
            if (port.isDestroyed()) {
                this.ports.delete(id);
                continue;
            }
            const root = this.options.rootOf(port);
            if (root && !roots.has(root) && this.options.isTrusted(port)) {
                roots.add(root);
                targets.push({ window: port, root });
            }
        }
        return targets;
    }

    /** The folder's chats with `agentRef`, loaded (tracked) so events reach their windows. */
    private async chatsOf(root: string, agentRef: string): Promise<Live[]> {
        const projects = await this.options.store.listProjects(root);
        const chats: Live[] = [];
        for (const summary of projects.find((project) => project.root === root)?.sessions ?? []) {
            if (summary.agentRef !== agentRef) {
                continue;
            }
            let live = this.live.get(summary.id);
            if (!live) {
                const state = await this.options.store.load(root, summary.id);
                if (!state) {
                    continue;
                }
                live = this.live.get(summary.id) ?? this.track(state, root, null);
            }
            chats.push(live);
        }
        return chats;
    }

    /**
     * #953: one sync pass of the window's folder with the agent's own tool.
     * The agent lists its sessions (ACP `session/list`); sessions started in
     * the tool become chats here, marked as the tool's, and a chat the tool
     * changed since the IDE last read it is marked "Updated in <tool>" and
     * reads its history again from the agent (`session/load`). When the IDE
     * holds that session open too, it stops its own agent and warns instead
     * of writing over the tool's turn (one writer at a time).
     */
    async syncChats(window: WindowPort, ref: unknown): Promise<{ readonly added: number; readonly updated: number }> {
        this.remember(window);
        const agentRef = requireString(ref, 'agent', 200);
        const tool = this.syncToolOf(agentRef);
        const root = this.options.rootOf(window);
        if (!tool || !root || !(await this.syncEnabled(tool)) || !this.options.isTrusted(window) || !this.options.spawnAllowed) {
            return { added: 0, updated: 0 };
        }
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            return { added: 0, updated: 0 };
        }
        const name = CHAT_SYNC_TOOLS[tool].name;
        const listed = await this.listAgentSessions(agentRef, root);
        const chats = (await this.chatsOf(root, agentRef)).filter((live) => !!live.state.agentSessionId);
        const byAgentSession = new Map(chats.map((live) => [live.state.agentSessionId ?? '', live]));
        const plan = planChatSync(root, chats.map((live) => ({
            agentSessionId: live.state.agentSessionId ?? '',
            baseline: live.state.sync?.baseline ?? null,
            ownWriteUntil: live.ownWriteUntil,
            turnActive: live.turnActive,
            connected: live.agent !== null || live.starting !== null,
        })), listed, { dismissed: this.dismissedSessions(root), isInside: (parent, child) => isSameOrInside(parent, child, this.platform) });
        for (const adopt of plan.adopt) {
            const live = byAgentSession.get(adopt.agentSessionId);
            if (live) {
                this.emit(live, { type: 'sync', sync: { ...(live.state.sync ?? {}), tool: name, baseline: adopt.updatedAt } });
                this.options.store.save(live.state);
            }
        }
        let updated = 0;
        for (const change of plan.updated) {
            const live = byAgentSession.get(change.agentSessionId);
            if (!live) {
                continue;
            }
            updated += 1;
            const fromTool = live.state.sync?.fromTool === true;
            if (change.conflict) {
                // One writer at a time: the tool wrote while this IDE holds the session open.
                this.emit(live, { type: 'notice', id: randomUUID(), level: 'warning', text: `${name} also wrote to this session while it was open here. The IDE let go of it so it does not write over ${name}'s turn, and reads the conversation again from ${name}. Close it in one place before you continue in the other.` });
                await this.stopAgent(live);
                live.ownWriteUntil = Date.now() + OWN_WRITE_GRACE_MS;
            }
            this.emit(live, { type: 'sync', sync: { tool: name, baseline: change.updatedAt, updatedElsewhere: true, ...(change.conflict ? { conflict: true } : {}), ...(fromTool ? { fromTool: true } : {}) }, reload: true });
            await this.options.store.saveNow(live.state);
            this.reloadIfOpen(live, window);
        }
        let added = 0;
        for (const session of plan.add) {
            const updatedAt = session.updatedAt && !Number.isNaN(Date.parse(session.updatedAt)) ? new Date(session.updatedAt).toISOString() : this.now();
            const base = emptySession({ id: randomUUID(), title: importTitle(session.title), agentRef, agentName: definition.name, workspaceRoot: root, createdAt: updatedAt, updatedAt });
            const state: AgentSessionState = { ...base, agentSessionId: session.sessionId, historyPending: true, sync: { tool: name, baseline: updatedAt, fromTool: true } };
            this.track(state, root, null);
            await this.options.store.saveNow(state);
            added += 1;
        }
        if (added > 0 || updated > 0) {
            this.sessionsChanged();
        }
        return { added, updated };
    }

    /** #953: a chat the tool changed reads its history again now if a window shows it; its agent lets go after the replay. */
    private reloadIfOpen(live: Live, window: WindowPort): void {
        if (live.ownerId === null || live.agent || live.starting || this.options.rootOf(window) !== live.root) {
            return;
        }
        void this.ensureAgent(live, window)
            .then(() => {
                if (!live.turnActive) {
                    void this.stopAgent(live);
                    live.ownWriteUntil = Date.now() + OWN_WRITE_GRACE_MS;
                }
            })
            .catch((error: unknown) => this.reportStartFailure(live, error));
    }

    /** #953: sessions removed from the IDE's list, which sync never adds back (the tool keeps them). */
    private dismissedSessions(root: string): Set<string> {
        const stored = this.options.chatSync?.dismissed.get<Record<string, unknown>>(DISMISSED_KEY);
        const list = stored && typeof stored === 'object' ? stored[root] : undefined;
        return new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []);
    }

    private async dismiss(root: string, agentSessionId: string): Promise<void> {
        const store = this.options.chatSync?.dismissed;
        if (!store) {
            return;
        }
        const stored = store.get<Record<string, unknown>>(DISMISSED_KEY);
        const all: Record<string, unknown> = stored && typeof stored === 'object' ? { ...stored } : {};
        const ids = [...this.dismissedSessions(root)].filter((id) => id !== agentSessionId);
        all[root] = [...ids, agentSessionId].slice(-MAX_DISMISSED);
        await store.update(DISMISSED_KEY, all);
    }

    /**
     * #431: shares the chat with claude.ai/code and the Claude mobile app, or
     * stops sharing it. Claude Code's ACP adapter serves `/remote-control`
     * itself and answers without a model turn.
     *
     * #986: the person is asked only while the setting is `ask` (once: "every
     * chat" stores `always`, and later chats start shared); `never` refuses.
     *
     * #987: the command never enters the transcript and its refusal is never a
     * chat error. A chat whose agent starts with Remote Control waits for the
     * adapter's own connection instead of sending the command into it, and a
     * command refused because a change is in flight waits for that change.
     */
    async setRemoteControl(window: WindowPort, sessionId: unknown, on: unknown, consent: () => Promise<'once' | 'always' | false>): Promise<RemoteControlView | false> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        this.assertContinuable(live, window);
        if (live.state.remoteControl?.available === false || (!live.state.remoteControl && !this.startsAsClaude(live))) {
            throw new Error(`${live.state.agentName} cannot open this chat on claude.ai. It needs Claude Code's ACP adapter 0.110 or later (Update it in the agent setup) and a claude.ai sign-in.`);
        }
        const turnOn = on === true;
        if (turnOn && !live.state.remoteControl?.active) {
            const mode = (await this.options.claudeRemoteControl?.mode()) ?? 'ask';
            if (mode === 'never') {
                throw new Error('Opening chats on claude.ai is off. Turn it on in Settings > Agents > Continue Claude Code chats on claude.ai.');
            }
            if (mode === 'ask') {
                const answer = await consent();
                if (!answer) {
                    return false;
                }
                if (answer === 'always') {
                    await this.options.claudeRemoteControl?.remember('always');
                }
            }
        }
        live.remoteChange ??= this.changeRemoteControl(live, window, turnOn).finally(() => {
            live.remoteChange = null;
        });
        return live.remoteChange;
    }

    /** #987: whether a chat that has not reported its commands yet belongs to Claude Code (whose adapter serves Remote Control). */
    private startsAsClaude(live: Live): boolean {
        return this.options.catalog.definition(live.state.agentRef)?.preset === 'claude';
    }

    /** #987: runs one Remote Control change and returns the chat's state after it. */
    private async changeRemoteControl(live: Live, window: WindowPort, on: boolean): Promise<RemoteControlView> {
        const agent = await this.ensureAgent(live, window);
        const current = (): RemoteControlView => live.state.remoteControl ?? { available: true, active: false, url: null };
        if (on && current().active) {
            return current();
        }
        if (on && live.remoteAtStartup) {
            // Claude Code connects Remote Control by itself right after the session opens and holds commands meanwhile.
            const settled = await this.nextRemoteState(live, REMOTE_STARTUP_WAIT_MS);
            if (settled?.active) {
                return settled;
            }
        }
        for (let attempt = 0; ; attempt += 1) {
            if (live.turnActive) {
                throw new Error('The agent is still answering; wait for it or stop it first.');
            }
            if (live.agent !== agent || agent.connection.isClosed) {
                throw new Error('The agent stopped. Try again.');
            }
            const command = { text: '' };
            live.turnActive = true;
            live.remoteCommand = command;
            let reply: RemoteControlReply;
            try {
                await agent.connection.prompt(agent.sessionId, [{ type: 'text', text: remoteControlPrompt(on) }]);
                reply = parseRemoteControlReply(command.text) ?? { state: 'failed', reason: command.text.trim() || 'Claude Code did not answer.' };
            } catch (error) {
                const message = errorMessage(error);
                if (attempt === 0 && isRemoteControlInFlight(message)) {
                    live.turnActive = false;
                    live.remoteCommand = null;
                    const settled = await this.nextRemoteState(live, REMOTE_STARTUP_WAIT_MS);
                    if (settled && settled.active === on && !settled.error) {
                        return settled;
                    }
                    continue;
                }
                reply = { state: 'failed', reason: message };
            } finally {
                live.turnActive = false;
                live.remoteCommand = null;
            }
            this.applyRemoteReply(live, reply);
            return current();
        }
    }

    /** #987: resolves with the next Remote Control state the chat reports, or null after `ms` or when its agent ends. */
    private nextRemoteState(live: Live, ms: number): Promise<RemoteControlView | null> {
        return new Promise((resolve) => {
            const timer = setTimeout(() => finish(null), ms);
            const finish = (view: RemoteControlView | null): void => {
                clearTimeout(timer);
                live.remoteWaiters = live.remoteWaiters.filter((waiter) => waiter !== finish);
                resolve(view);
            };
            live.remoteWaiters.push(finish);
        });
    }

    /**
     * #431: brings a claude.ai/code session into the folder with `claude
     * --teleport <id>`, run by the agent's own Claude CLI (the adapter's
     * `--cli`) in a new terminal of the window. Once there it is a local
     * session the person adds with Import chats (#298).
     */
    async importFromWeb(window: WindowPort, ref: unknown, link: unknown, cols: unknown, rows: unknown, confirm: (commandLine: string) => Promise<boolean>): Promise<LoginTerminal | null> {
        this.remember(window);
        const agentRef = requireString(ref, 'agent', 200);
        const cloudId = typeof link === 'string' && link.length <= 2000 ? parseCloudSessionRef(link) : null;
        if (!cloudId) {
            throw new Error('Paste a claude.ai/code session link or its id (session_...).');
        }
        if (!this.options.rootOf(window)) {
            throw new Error('Open a folder to import a chat into it.');
        }
        const args = teleportArgs(cloudId);
        if (!(await confirm(commandLine(args)))) {
            return null;
        }
        return this.openClaudeCli(window, agentRef, args, 'Claude Code: import from claude.ai', cols, rows);
    }

    /**
     * #431: continues the chat in a terminal with the Claude CLI (`claude
     * --resume`). The IDE lets go of the chat's agent first, so only one
     * process writes the session; the next message here starts it again and
     * reads what was done meanwhile.
     */
    async continueInTerminal(window: WindowPort, sessionId: unknown, cols: unknown, rows: unknown): Promise<LoginTerminal> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        this.assertContinuable(live, window);
        const agentSessionId = live.state.agentSessionId;
        if (!agentSessionId) {
            throw new Error('This chat has not reached Claude Code yet: send a first message.');
        }
        if (live.turnActive) {
            throw new Error('The agent is still answering; wait for it or stop it first.');
        }
        // #953: Codex and Gemini CLI continue in their own CLI (`codex resume <id>`, `gemini --resume <id>`), found on PATH.
        const tool = this.syncToolOf(live.state.agentRef);
        if (tool && tool !== 'claude') {
            const name = CHAT_SYNC_TOOLS[tool].name;
            const opened = await this.openToolCli(window, live, tool, agentSessionId, cols, rows);
            this.stopAgent(live);
            this.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Continued in ${name} in a terminal. The next message here picks up what was done there; close that ${name} session first.` });
            return opened;
        }
        const args = resumeArgs(agentSessionId);
        const opened = await this.openClaudeCli(window, live.state.agentRef, args, `Claude Code: ${live.state.title}`, cols, rows, this.workRoot(live));
        this.stopAgent(live);
        this.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: 'Continued in a terminal. The next message here picks up what was done there; close that terminal session first.' });
        return opened;
    }

    /**
     * "Open in" (12-dic): opens the chat in an official app of its agent
     * through that app's deep link (Claude Code for VS Code, the Codex app).
     * The link is built here from the chat's own session id, never taken from
     * the page. Like Continue in terminal, the IDE lets go of the session
     * first, so only one process writes it.
     */
    async openInApp(window: WindowPort, sessionId: unknown, targetId: unknown): Promise<string> {
        this.remember(window);
        if (!isOpenTargetId(targetId)) {
            throw new Error('Unknown app.');
        }
        const live = await this.open(window, sessionId);
        this.assertContinuable(live, window);
        const tool = this.syncToolOf(live.state.agentRef);
        const agentSessionId = live.state.agentSessionId;
        if (!tool || !agentSessionId) {
            throw new Error('This chat has not reached its agent yet: send a first message.');
        }
        const target = openTarget(tool, targetId, agentSessionId);
        if (!target) {
            throw new Error(`${live.state.agentName} chats do not open in that app.`);
        }
        if (target.kind !== 'link' || !target.link) {
            throw new Error(`${target.label}: ${target.why}`);
        }
        if (!this.options.openExternal) {
            throw new Error('This IDE cannot open other apps\' links in this mode.');
        }
        if (live.turnActive) {
            throw new Error('The agent is still answering; wait for it or stop it first.');
        }
        await this.options.openExternal(target.link);
        this.stopAgent(live);
        this.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Opened in ${target.label}. The next message here picks up what was done there; close the chat there first.` });
        return target.label;
    }

    /** #953: a tool's own CLI (found on PATH) continuing `agentSessionId`, in a new terminal of the window. */
    private async openToolCli(window: WindowPort, live: Live, tool: ChatSyncToolId, agentSessionId: string, cols: unknown, rows: unknown): Promise<LoginTerminal> {
        const command = continueCommand(tool, agentSessionId);
        if (!command) {
            throw new Error(`${CHAT_SYNC_TOOLS[tool].name} cannot continue a session from the command line.`);
        }
        if (!this.options.spawnAllowed) {
            throw new Error('Agents cannot start in this mode.');
        }
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to start an agent.');
        }
        const definition = this.options.catalog.definition(live.state.agentRef);
        const resolution = definition ? await this.options.catalog.resolve(definition) : null;
        const env: Record<string, string> = resolution?.found ? { ...resolution.launch.env } : {};
        const found = await findOnPath(command.bin, { ...process.env, ...env }, this.platform, diskProbe);
        if (!found) {
            throw new Error(`${CHAT_SYNC_TOOLS[tool].name}'s own command line (${command.bin}) is not on PATH. Install it, or run this in a terminal: ${command.line}`);
        }
        const viaShell = this.platform === 'win32' && /\.(cmd|bat)$/i.test(found);
        const size = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 1000 ? value : fallback);
        const opened = await this.options.openTerminal(window, {
            command: viaShell ? (process.env['ComSpec'] ?? 'cmd.exe') : found,
            args: viaShell ? ['/d', '/c', found, ...command.args] : [...command.args],
            cwd: this.workRoot(live),
            env: { ...(process.env as Record<string, string>), ...env },
            title: `${CHAT_SYNC_TOOLS[tool].name}: ${live.state.title}`,
            cols: size(cols, 100),
            rows: size(rows, 30),
        });
        return opened.terminal;
    }

    /** #431: the Claude CLI that Claude Code's ACP adapter wraps, with `args`, in a new terminal of the window. */
    private async openClaudeCli(window: WindowPort, agentRef: string, args: readonly string[], title: string, cols: unknown, rows: unknown, cwd?: string): Promise<LoginTerminal> {
        const definition = this.options.catalog.definition(agentRef);
        if (!definition || definition.preset !== 'claude') {
            throw new Error('Only Claude Code chats move between claude.ai, the terminal and the IDE.');
        }
        if (!this.options.spawnAllowed) {
            throw new Error('Agents cannot start in this mode.');
        }
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to start an agent.');
        }
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found) {
            throw new Error(resolution.detail);
        }
        const launch = resolution.launch;
        const program = await nativeLoginProgram(loginProgram(launch, { args: ['--cli', ...args] }), {
            platform: this.platform,
            arch: process.arch,
            env: launch.env,
            exists: (file) => fs.promises.stat(file).then((stat) => stat.isFile(), () => false),
        });
        const size = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 1000 ? value : fallback);
        const opened = await this.options.openTerminal(window, {
            ...program,
            cwd: cwd ?? this.options.rootOf(window) ?? this.options.homeDir,
            env: { ...launch.env },
            title,
            cols: size(cols, 100),
            rows: size(rows, 30),
        });
        return opened.terminal;
    }

    /**
     * #431: keeps the chat's Remote Control state in step with the agent: its
     * commands (available or not), its answer to `/remote-control`, and the
     * notice Claude Code sends when Remote Control starts with the session.
     */
    private trackRemoteControl(live: Live, event: SessionEvent): void {
        const current = live.state.remoteControl;
        if (event.type === 'commands') {
            const available = offersRemoteControl(event.commands);
            if (current?.available !== available) {
                this.emit(live, { type: 'remote-control', remote: { available, active: available && (current?.active ?? false), url: available ? current?.url ?? null : null } });
            }
            return;
        }
        let reply: RemoteControlReply | null = null;
        if (event.type === 'notice') {
            reply = parseRemoteControlReply(event.text);
        } else if (event.type === 'turn-end') {
            const items = live.state.items;
            let userIndex = -1;
            for (let index = items.length - 1; index >= 0; index -= 1) {
                if (items[index]?.kind === 'user') {
                    userIndex = index;
                    break;
                }
            }
            const user = items[userIndex];
            if (!user || user.kind !== 'user' || user.remote || !isRemoteControlPrompt(user.text)) {
                return;
            }
            const answer = items.slice(userIndex + 1).map((item) => (item.kind === 'assistant' ? item.text : '')).join('\n');
            reply = parseRemoteControlReply(answer) ?? (event.stopReason === 'error' ? { state: 'failed', reason: 'Claude Code did not answer.' } : null);
        }
        if (!reply) {
            return;
        }
        this.applyRemoteReply(live, reply);
    }

    /** #431, #987: records how a Remote Control change went and tells whoever waits for it. */
    private applyRemoteReply(live: Live, reply: RemoteControlReply): void {
        const available = live.state.remoteControl?.available ?? true;
        const next: RemoteControlView = reply.state === 'on'
            ? { available, active: true, url: reply.url }
            : reply.state === 'off'
              ? { available, active: false, url: null }
              : { available, active: false, url: null, error: reply.reason, ...(needsClaudeAiSignIn(reply.reason) ? { signIn: true } : {}) };
        this.emit(live, { type: 'remote-control', remote: next });
        for (const waiter of [...live.remoteWaiters]) {
            waiter(next);
        }
    }

    /**
     * #456: whether this chat's agent starts with Remote Control: only Claude
     * Code chats, only with `always`. #986: nothing is asked when a chat
     * starts; `ask` waits until the person first opens a chat on claude.ai.
     */
    private async startsWithRemoteControl(preset: string | undefined): Promise<boolean> {
        const policy = this.options.claudeRemoteControl;
        if (!policy || preset !== 'claude') {
            return false;
        }
        return (await policy.mode()) === 'always';
    }

    /** #431: the agent ended, and its Remote Control with it. */
    private endRemoteControl(live: Live): void {
        live.remoteAtStartup = false;
        for (const waiter of [...live.remoteWaiters]) {
            waiter(null);
        }
        const current = live.state.remoteControl;
        if (current?.active) {
            this.emit(live, { type: 'remote-control', remote: { available: current.available, active: false, url: null } });
        }
    }

    /** #431: a message typed on claude.ai, joined from its chunks, becomes the chat's message. */
    private flushRemoteUser(live: Live): void {
        const text = live.remoteUser;
        live.remoteUser = null;
        if (text !== null && text.trim()) {
            this.emit(live, { type: 'user', id: randomUUID(), text, at: this.now(), remote: true });
        }
    }

    /** The agent-side ids of the folder's chats with `agentRef`, so a chat is not imported twice. */
    private async linkedAgentSessions(root: string, agentRef: string): Promise<Set<string>> {
        const ids = new Set<string>();
        const projects = await this.options.store.listProjects(root);
        for (const summary of projects.find((project) => project.root === root)?.sessions ?? []) {
            if (summary.agentRef !== agentRef) {
                continue;
            }
            const state = this.live.get(summary.id)?.state ?? (await this.options.store.load(root, summary.id));
            if (state?.agentSessionId) {
                ids.add(state.agentSessionId);
            }
        }
        return ids;
    }

    private connectAgent(launch: AgentLaunch, cwd: string, handlers: AcpClientHandlers): AcpConnection {
        if (!this.options.spawnAllowed || this.stopped) {
            throw new Error('Agents cannot start in this mode.');
        }
        return this.options.connect ? this.options.connect(launch, cwd, handlers) : AcpConnection.spawn(launch, cwd, handlers, (line) => this.options.log?.(line));
    }

    // ---- Chats --------------------------------------------------------------

    async listProjects(window: WindowPort): Promise<readonly ProjectSessions[]> {
        this.remember(window);
        const now = new Date();
        return this.options.store.listProjects(this.options.rootOf(window), (summary) => {
            const live = this.live.get(summary.id);
            return this.withSnooze(live ? summarize(live.state) : summary, now);
        });
    }

    /** #942: the chat with its snooze, while it lasts; an ended snooze is forgotten here. */
    private withSnooze(summary: SessionSummary, now: Date): SessionSummary {
        const snoozes = this.options.snoozes;
        const stored = snoozes ? parseSnooze(snoozes.get<unknown>(summary.id)) : null;
        if (!snoozes || !stored) {
            return summary;
        }
        if (snoozeEnded(stored, summary, now)) {
            void snoozes.update(summary.id, undefined).catch(() => undefined);
            return summary;
        }
        return { ...summary, snooze: stored };
    }

    /** #942 (M1): snoozes a chat (`hour`, `tomorrow` or `change`); the time is computed here, never taken from the page. */
    async snooze(window: WindowPort, sessionId: unknown, kind: unknown): Promise<void> {
        this.remember(window);
        const snoozes = this.options.snoozes;
        if (!snoozes) {
            throw new Error('Chats cannot be snoozed in this mode.');
        }
        if (!SNOOZE_KINDS.includes(kind as SnoozeKind)) {
            throw new Error('Unknown snooze.');
        }
        const live = await this.open(window, sessionId);
        await snoozes.update(live.state.id, createSnooze(live.state, kind as SnoozeKind, new Date()));
        this.sessionsChanged();
    }

    /** #942 (M1): brings a snoozed chat back now. */
    async unsnooze(window: WindowPort, sessionId: unknown): Promise<void> {
        this.remember(window);
        if (!isSessionId(sessionId)) {
            throw new Error('Unknown chat.');
        }
        if (this.options.snoozes?.get<unknown>(sessionId) === undefined) {
            return;
        }
        await this.options.snoozes.update(sessionId, undefined);
        this.sessionsChanged();
    }

    async get(window: WindowPort, sessionId: unknown): Promise<AgentSessionState> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        // #298: an imported chat reads its messages from the agent when it is first opened.
        if (live.state.historyPending && this.options.spawnAllowed && this.options.isTrusted(window) && this.options.rootOf(window) === live.root) {
            void this.ensureAgent(live, window).catch((error: unknown) => this.reportStartFailure(live, error));
        }
        return live.state;
    }

    async create(window: WindowPort, agentRef: unknown, createOptions?: unknown): Promise<AgentSessionState> {
        this.remember(window);
        const ref = requireString(agentRef, 'agent', 200);
        if (ref.startsWith('builtin:')) {
            throw new Error('Use the Agents view for the built-in agent for now.');
        }
        const root = this.options.rootOf(window);
        if (!root) {
            throw new Error('Open a folder to start a chat.');
        }
        const definition = this.options.catalog.definition(ref);
        if (!definition) {
            throw new Error('Unknown agent.');
        }
        const wantsWorktree = !!createOptions && typeof createOptions === 'object' && (createOptions as { worktree?: unknown }).worktree === true;
        const id = randomUUID();
        let worktree: SessionWorktree | null = null;
        let dirty = false;
        if (wantsWorktree) {
            ({ worktree, dirty } = await this.newWorktree(window, root, id, definition.name));
        }
        const at = this.now();
        // #953: a chat of a synced tool is that tool's own session from the start.
        const syncTool = this.syncToolOf(ref);
        const sync = syncTool && (await this.syncEnabled(syncTool)) ? { sync: { tool: CHAT_SYNC_TOOLS[syncTool].name, baseline: null } } : {};
        const state = emptySession({ id, title: 'New chat', agentRef: ref, agentName: definition.name, workspaceRoot: root, createdAt: at, updatedAt: at, ...(worktree ? { worktree } : {}), ...sync });
        const live = this.track(state, root, window.id);
        if (worktree && dirty) {
            this.dirtyWorktreeNotice(live, worktree);
        }
        await this.options.store.saveNow(live.state);
        this.sessionsChanged();
        // The agent starts now, so its modes, models and commands are there before the first message.
        if (this.options.spawnAllowed && this.options.isTrusted(window)) {
            void this.ensureAgent(live, window).catch((error: unknown) => this.reportStartFailure(live, error));
        }
        return live.state;
    }

    /** AF12: a worktree and branch for a new chat; only a trusted folder gets one. */
    private async newWorktree(window: WindowPort, root: string, id: string, label: string): Promise<{ worktree: SessionWorktree; dirty: boolean }> {
        // AF12: git creates the worktree with no hook of the repository; still, only a trusted folder gets one.
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to start a chat in its own worktree.');
        }
        const created = await this.worktreeCall(() => createWorktree({ projectRoot: root, storageDir: this.requireWorktreeStorage(), sessionId: id, label }));
        return { worktree: { branch: created.branch, path: created.path, cwd: created.cwd, baseCommit: created.baseCommit, repoRoot: created.repoRoot }, dirty: created.dirty };
    }

    private dirtyWorktreeNotice(live: Live, worktree: SessionWorktree): void {
        this.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: `This chat works on the branch ${worktree.branch}, started from the project's last commit. Your uncommitted changes in the project are not in its worktree.` });
    }

    /**
     * #531 (O28): "Fork from here". A new chat of the same project, titled
     * "<title> (fork)", whose history is this chat's up to the end of
     * `messageId`'s turn and whose agent session is the agent's own fork of
     * this one (`session/fork`, at a cursor for an earlier message). Without a
     * worktree the project's files go back to that point first, which needs the
     * person's consent (`restore`), asked by the renderer with the list of files.
     */
    async fork(window: WindowPort, sessionId: unknown, messageId: unknown, forkOptions?: unknown): Promise<AgentSessionState> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        this.assertContinuable(live, window);
        const message = requireString(messageId, 'message', 200);
        const flags = forkOptions && typeof forkOptions === 'object' ? (forkOptions as { worktree?: unknown; restore?: unknown }) : {};
        const wantsWorktree = flags.worktree === true;
        if (live.turnActive) {
            throw new Error('The agent is still working. Stop it or wait for it to finish, then fork.');
        }
        const agent = await this.ensureAgent(live, window);
        if (!supportsFork(agent.init)) {
            throw new Error(`${live.state.agentName} cannot fork chats.`);
        }
        const target = forkTargets(live.state.items, { whole: true, cursors: this.forkCursors(live) }).find((candidate) => candidate.messageId === message);
        if (!target) {
            throw new Error(`${live.state.agentName} cannot fork this chat from that message.`);
        }
        // The files only go back when the fork shares the project folder with this chat.
        const restore = !wantsWorktree && !live.state.worktree ? target.restoreCheckpoint : null;
        if (restore && flags.restore !== true) {
            throw new Error('Forking from this message puts the project\'s files back as they were then; confirm it first.');
        }
        if (restore && !this.options.review) {
            throw new Error('Checkpoints are not available here.');
        }
        const root = live.root;
        const id = randomUUID();
        const created = wantsWorktree ? await this.newWorktree(window, root, id, live.state.agentName) : null;
        const worktree = created?.worktree ?? null;
        let forked: ForkSessionResult;
        try {
            const mcpServers = [...((await this.hook('mcpServers', () => this.options.mcpServers?.(root, { agentRef: live.state.agentRef, agentCapabilities: agent.init.agentCapabilities }))) ?? [])];
            forked = await withTimeout(
                agent.connection.forkSession(agent.sessionId, worktree?.cwd ?? root, mcpServers, target.cursorId),
                this.options.startTimeoutMs ?? 60_000,
                'The agent did not fork the chat in time.',
            );
        } catch (error) {
            if (worktree) {
                await removeWorktree(this.worktreeInfoOf(id, live.state.agentName, worktree), { deleteBranch: true }).catch(() => undefined);
            }
            throw error;
        }
        // The fork reopens in its own process; this chat's agent lets go of it.
        live.foreignSessions.add(forked.sessionId);
        if (supportsClose(agent.init)) {
            void agent.connection.closeSession(forked.sessionId).catch(() => undefined);
        }
        if (restore && this.options.review) {
            await this.options.review.restoreCheckpoint(root, restore);
            await this.refreshChanges(live, this.options.review).catch((error: unknown) => this.options.log?.(`Could not refresh the changes of ${live.state.id}: ${errorMessage(error)}`));
        }
        // Checkpoints belong to the folder they were taken in: they stay only when both chats work in the project.
        const keepCheckpoints = !worktree && !live.state.worktree;
        const items = live.state.items.slice(0, target.endIndex).map((item): TranscriptItem => {
            if (item.kind === 'permission' && item.outcome === undefined) {
                return { ...item, outcome: 'cancelled' };
            }
            if (item.kind === 'user' && item.checkpoint && !keepCheckpoints) {
                const { checkpoint: _dropped, ...rest } = item;
                return rest;
            }
            return item;
        });
        const at = this.now();
        const state: AgentSessionState = {
            ...emptySession({ id, title: forkTitle(live.state.title), agentRef: live.state.agentRef, agentName: live.state.agentName, workspaceRoot: root, createdAt: at, updatedAt: at, ...(worktree ? { worktree } : {}) }),
            items,
            modes: live.state.modes,
            configOptions: live.state.configOptions,
            commands: live.state.commands,
            agentSessionId: forked.sessionId,
            forkedFrom: { sessionId: live.state.id, title: live.state.title },
        };
        const fork = this.track(state, root, window.id);
        if (worktree && created?.dirty) {
            this.dirtyWorktreeNotice(fork, worktree);
        }
        await this.options.store.saveNow(fork.state);
        this.sessionsChanged();
        if (this.options.spawnAllowed && this.options.isTrusted(window)) {
            void this.ensureAgent(fork, window).catch((error: unknown) => this.reportStartFailure(fork, error));
        }
        return fork.state;
    }

    /** #531: the agent's cursors, matched to the chat's own messages. */
    private forkCursors(live: Live): ForkCursor[] {
        return [...live.cursors.values()].map((cursor) => ({
            id: cursor.id,
            anchorType: cursor.anchorType,
            position: cursor.position,
            itemId: cursor.messageId ? (live.agentUserIds.get(cursor.messageId) ?? null) : null,
            fork: cursor.fork,
        }));
    }

    /** #531: tells the renderer which messages can be forked from now, when that changed. */
    private refreshForkSupport(live: Live): void {
        if (live.forkWhole === null) {
            return;
        }
        const messages = forkTargets(live.state.items, { whole: live.forkWhole, cursors: this.forkCursors(live) }).map((target) => target.messageId);
        const current = live.state.forkable;
        if (current && current.length === messages.length && current.every((id, index) => id === messages[index])) {
            return;
        }
        this.emit(live, { type: 'fork-support', messages });
    }

    /**
     * #586: a `prompt_suggestions_update` of this chat's own session. Not part
     * of history: one arriving in a replay is dropped, and a malformed one is
     * ignored. Links to files of the chat's folder become file mentions.
     */
    private onPromptSuggestions(live: Live, sessionId: string, raw: unknown): void {
        if (live.foreignSessions.has(sessionId) || live.replaying || live.state.historyPending) {
            return;
        }
        const suggestions = mapPromptSuggestions(raw, this.flowRoot(live));
        if (!suggestions || (suggestions.length === 0 && !live.state.promptSuggestions)) {
            return;
        }
        this.emit(live, { type: 'prompt-suggestions', suggestions });
    }

    /** #531: a `cursor_update` of this chat's own session. */
    private onCursorUpdate(live: Live, sessionId: string, raw: unknown): void {
        if (live.foreignSessions.has(sessionId) || live.subagentSessions.has(sessionId)) {
            return;
        }
        const update = parseCursorUpdate(raw);
        if (!update) {
            return;
        }
        const isNew = !live.cursors.has(update.cursorId);
        live.cursors = applyCursorUpdate(live.cursors, update);
        const messageId = update.anchor?.messageId;
        // Outside a replay the agent names a message the IDE sent: the one of the turn it is in (or just ended).
        if (isNew && messageId && update.anchor?.type === 'user_message' && !live.replaying && !live.agentUserIds.has(messageId)) {
            const latest = [...live.state.items].reverse().find((item) => item.kind === 'user');
            if (latest && ![...live.agentUserIds.values()].includes(latest.id)) {
                live.agentUserIds.set(messageId, latest.id);
            }
        }
        if (!live.replaying) {
            this.refreshForkSupport(live);
        }
    }

    async prompt(window: WindowPort, sessionId: unknown, text: unknown, attachments: unknown): Promise<void> {
        this.remember(window);
        if (typeof text !== 'string' || text.length > MAX_PROMPT_LENGTH || (!text.trim() && !(Array.isArray(attachments) && attachments.length))) {
            throw new Error('A message needs text of at most 200,000 characters.');
        }
        const live = await this.open(window, sessionId);
        this.assertContinuable(live, window);
        if (live.turnActive) {
            throw new Error('The agent is still answering; wait for it or stop it first.');
        }
        live.turnActive = true;
        live.cancelRequested = false;
        live.sendNowCancel = false;
        let message: PreparedMessage;
        try {
            message = await this.prepareMessage(live, text, attachments);
        } catch (error) {
            live.turnActive = false;
            throw error;
        }
        const { resolved, labels } = message;
        try {
            // #298, #953: a history still to read from the agent comes first, so the new message follows it.
            if (live.state.historyPending) {
                await this.ensureAgent(live, window);
            }
            if (live.state.sync?.updatedElsewhere) {
                this.emit(live, { type: 'sync', sync: { ...live.state.sync, updatedElsewhere: false, conflict: false } });
            }
            const checkpoint = await this.hook('beforePrompt', () => this.options.beforePrompt?.(live.state.id, this.workRoot(live))).then((result) => result?.checkpointId ?? null);
            const firstMessage = !live.state.items.some((item) => item.kind === 'user');
            this.emit(live, { type: 'user', id: randomUUID(), text, at: this.now(), ...(labels.length ? { attachments: [...labels] } : {}), ...(checkpoint ? { checkpoint } : {}), ...(message.imageViews.length ? { images: message.imageViews } : {}) });
            if (firstMessage && live.state.title === 'New chat') {
                this.emit(live, { type: 'title', title: titleFromPrompt(text) });
            }
            this.sessionsChanged();
            const agent = await this.ensureAgent(live, window);
            const embedded = agent.init.agentCapabilities?.promptCapabilities?.embeddedContext === true;
            if (message.images.length && agent.init.agentCapabilities?.promptCapabilities?.image !== true) {
                throw new Error(`${live.state.agentName} does not accept images; the message was not sent.`);
            }
            const outgoing = withPageElements(message, agent.init.agentCapabilities?.promptCapabilities?.image === true);
            const response = await agent.connection.prompt(agent.sessionId, buildPromptBlocks(message.text, resolved, embedded, outgoing));
            this.flushTerminalOutput(live);
            const turnId = randomUUID();
            this.emit(live, { type: 'turn-end', id: turnId, stopReason: live.cancelRequested ? 'cancelled' : stopReasonOf(response.stopReason), at: this.now(), ...(live.cancelRequested && live.sendNowCancel ? { interrupted: true } : {}) });
            await this.reportPendingChanges(live, turnId);
        } catch (error) {
            this.flushTerminalOutput(live);
            this.cancelPermissions(live);
            const turnId = randomUUID();
            if (live.cancelRequested) {
                this.emit(live, { type: 'turn-end', id: turnId, stopReason: 'cancelled', at: this.now(), ...(live.sendNowCancel ? { interrupted: true } : {}) });
            } else {
                this.reportFailure(live, error);
                this.emit(live, { type: 'turn-end', id: turnId, stopReason: 'error', at: this.now() });
            }
            await this.reportPendingChanges(live, turnId);
        } finally {
            live.turnActive = false;
            live.ownWriteUntil = Date.now() + OWN_WRITE_GRACE_MS;
            live.cancelRequested = false;
            live.sendNowCancel = false;
            if (live.cancelTimer) {
                clearTimeout(live.cancelTimer);
                live.cancelTimer = null;
            }
            this.refreshForkSupport(live);
            await this.options.store.saveNow(live.state).catch((error: unknown) => this.options.log?.(`Could not save chat ${live.state.id}: ${errorMessage(error)}`));
            this.sessionsChanged();
        }
    }

    async cancel(window: WindowPort, sessionId: unknown, cancelOptions?: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        if (!live.turnActive) {
            return;
        }
        live.cancelRequested = true;
        // #943: "Send now" on an agent that cannot steer: the turn's end says why it stopped.
        live.sendNowCancel ||= !!cancelOptions && typeof cancelOptions === 'object' && (cancelOptions as { sendNow?: unknown }).sendNow === true;
        // ACP: after session/cancel the client answers every pending permission with `cancelled`.
        this.cancelPermissions(live);
        const agent = live.agent;
        if (!agent) {
            return;
        }
        await agent.connection.cancel(agent.sessionId).catch(() => undefined);
        // An agent that does not end the turn is stopped; the next message starts it again.
        live.cancelTimer ??= setTimeout(() => {
            live.cancelTimer = null;
            if (live.turnActive && live.agent === agent) {
                live.closeRequested = true;
                agent.connection.close();
            }
        }, this.options.cancelGraceMs ?? 15_000);
    }

    /**
     * #943: "Send now" into the running turn (`_session/steering`). The
     * message is prepared as a prompt is (attachments, context mentions) and
     * recorded in the transcript once the agent took it, marked as steered.
     * `idle` when no turn runs (the renderer sends it as usual), `unsupported`
     * when the agent cannot steer (the renderer interrupts and sends).
     */
    async steer(window: WindowPort, sessionId: unknown, text: unknown, attachments: unknown): Promise<'injected' | 'idle' | 'unsupported'> {
        this.remember(window);
        if (typeof text !== 'string' || text.length > MAX_PROMPT_LENGTH || (!text.trim() && !(Array.isArray(attachments) && attachments.length))) {
            throw new Error('A message needs text of at most 200,000 characters.');
        }
        const live = await this.open(window, sessionId);
        this.assertContinuable(live, window);
        const agent = live.agent;
        if (!live.turnActive || !agent) {
            return 'idle';
        }
        if (!supportsSteering(agent.init)) {
            return 'unsupported';
        }
        const message = await this.prepareMessage(live, text, attachments);
        if (message.images.length && agent.init.agentCapabilities?.promptCapabilities?.image !== true) {
            throw new Error(`${live.state.agentName} does not accept images; the message was not sent.`);
        }
        const embedded = agent.init.agentCapabilities?.promptCapabilities?.embeddedContext === true;
        const outcome = await agent.connection.steer(agent.sessionId, buildPromptBlocks(message.text, message.resolved, embedded, { contexts: message.contexts, images: message.images }));
        if (outcome !== 'injected' || !live.turnActive) {
            return outcome === 'injected' ? 'injected' : 'idle';
        }
        this.emit(live, { type: 'user', id: randomUUID(), text, at: this.now(), steered: true, ...(message.labels.length ? { attachments: [...message.labels] } : {}), ...(message.imageViews.length ? { images: message.imageViews } : {}) });
        return 'injected';
    }

    /**
     * #592: a read-only side question. The chat's session is forked on its own
     * agent (the running turn goes on), the fork is put in the agent's
     * read-only mode when it has one, asked the question with an instruction
     * to change nothing, and every permission it asks for is refused. Its
     * answer streams to the asking window as `side` messages, never into the
     * transcript, and the fork is closed when it ends.
     */
    async askSide(window: WindowPort, sessionId: unknown, question: unknown): Promise<{ readonly sideId: string }> {
        this.remember(window);
        if (!validSideQuestion(question)) {
            throw new Error('A side question needs text of at most 4,000 characters.');
        }
        const live = await this.open(window, sessionId);
        this.assertContinuable(live, window);
        const agent = await this.ensureAgent(live, window);
        if (!supportsFork(agent.init)) {
            throw new Error(`${live.state.agentName} cannot answer side questions: it does not fork sessions.`);
        }
        const mcpServers = [...((await this.hook('mcpServers', () => this.options.mcpServers?.(live.root, { agentRef: live.state.agentRef, agentCapabilities: agent.init.agentCapabilities }))) ?? [])];
        const forked = await withTimeout(
            agent.connection.forkSession(agent.sessionId, this.workRoot(live), mcpServers, null),
            this.options.startTimeoutMs ?? 60_000,
            'The agent did not open the side question in time.',
        );
        const side: SideQuestion = { id: randomUUID(), forkSessionId: forked.sessionId, agent, windowId: window.id, cancelled: false };
        live.sides.set(forked.sessionId, side);
        void this.runSide(live, side, forked, question);
        return { sideId: side.id };
    }

    /** #592: stops a side question still answering; its fork is closed when the turn ends. */
    async closeSide(window: WindowPort, sessionId: unknown, sideId: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const side = [...live.sides.values()].find((candidate) => candidate.id === sideId);
        if (!side || side.cancelled) {
            return;
        }
        side.cancelled = true;
        await side.agent.connection.cancel(side.forkSessionId).catch(() => undefined);
    }

    private async runSide(live: Live, side: SideQuestion, forked: ForkSessionResult, question: string): Promise<void> {
        const send = (event: SideQuestionEvent): void => {
            const port = this.ports.get(side.windowId);
            if (port && !port.isDestroyed()) {
                port.send({ kind: 'side', sessionId: live.state.id, sideId: side.id, event });
            }
        };
        let stopReason = 'end_turn';
        let failure: string | undefined;
        try {
            const modeId = readOnlyModeId(forked.modes?.availableModes ?? []);
            if (modeId && forked.modes?.currentModeId !== modeId) {
                await side.agent.connection.setMode(side.forkSessionId, modeId).catch((error: unknown) => this.options.log?.(`Side question: could not switch the fork to ${modeId}: ${errorMessage(error)}`));
            }
            if (!side.cancelled) {
                const response = await side.agent.connection.prompt(side.forkSessionId, [{ type: 'text', text: sideQuestionPrompt(question) }]);
                stopReason = side.cancelled ? 'cancelled' : response.stopReason;
            } else {
                stopReason = 'cancelled';
            }
        } catch (error) {
            stopReason = side.cancelled ? 'cancelled' : 'error';
            failure = side.cancelled ? undefined : errorMessage(error);
        } finally {
            live.sides.delete(side.forkSessionId);
            // The fork was only ever a vehicle for one answer: the agent lets go of it.
            live.foreignSessions.add(side.forkSessionId);
            if (supportsClose(side.agent.init) && !side.agent.connection.isClosed) {
                void side.agent.connection.closeSession(side.forkSessionId).catch(() => undefined);
            }
            send({ type: 'end', stopReason, ...(failure ? { error: failure } : {}) });
        }
    }

    /** #592: an update of a side question's fork: its answer and what it reads, for the asking window only. */
    private onSideUpdate(live: Live, side: SideQuestion, update: SessionUpdate): void {
        const port = this.ports.get(side.windowId);
        if (!port || port.isDestroyed()) {
            return;
        }
        const send = (event: SideQuestionEvent): void => port.send({ kind: 'side', sessionId: live.state.id, sideId: side.id, event });
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' && update.content.text) {
            send({ type: 'text', text: update.content.text });
        } else if (update.sessionUpdate === 'tool_call' && typeof update.title === 'string' && update.title) {
            send({ type: 'activity', text: update.title.slice(0, 200) });
        }
    }

    /** #592: a side question's fork asks to act: refused, it only reads. */
    private refuseSidePermission(live: Live, side: SideQuestion, params: RequestPermissionRequest): RequestPermissionResponse {
        const title = (typeof params.toolCall.title === 'string' && params.toolCall.title) || 'An action';
        const port = this.ports.get(side.windowId);
        if (port && !port.isDestroyed()) {
            port.send({ kind: 'side', sessionId: live.state.id, sideId: side.id, event: { type: 'refused', title: title.slice(0, 200) } });
        }
        const optionId = refusalOption(params.options.map((option) => ({ optionId: option.optionId, kind: option.kind })));
        return optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } };
    }

    /**
     * #587: stops one subagent's current work (`session/cancel` for the child's
     * session), leaving the main agent and the other subagents running. Only
     * for a child that advertised `capabilities.cancel`.
     */
    async cancelSubagent(window: WindowPort, sessionId: unknown, subagentId: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const child = typeof subagentId === 'string' ? live.state.subagents?.find((candidate) => candidate.sessionId === subagentId) : undefined;
        if (!child?.canCancel || !live.subagentSessions.has(child.sessionId)) {
            throw new Error('This subagent cannot be stopped from the IDE.');
        }
        await live.agent?.connection.cancel(child.sessionId);
    }

    /** #587: the agent's subagents end with its process. */
    private resetSubagents(live: Live): void {
        live.subagentSessions.clear();
        if (live.state.subagents) {
            this.emit(live, { type: 'subagents-reset' });
        }
    }

    async respondPermission(window: WindowPort, sessionId: unknown, requestId: unknown, optionId: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const id = requireString(requestId, 'request', 200);
        const option = requireString(optionId, 'option', 200);
        const pending = live.permissions.get(id);
        if (!pending) {
            throw new Error('That request was already answered.');
        }
        const chosen = pending.options.find((candidate) => candidate.id === option);
        if (!chosen) {
            throw new Error('That option is not one the agent offered.');
        }
        if (chosen.kind === 'allow_always' || chosen.kind === 'reject_always') {
            await this.rememberDecision(live.state.agentRef, pending.toolKind, chosen.kind === 'allow_always' ? 'allow' : 'reject');
        }
        this.settlePermission(live, id, { outcome: { outcome: 'selected', optionId: chosen.id } }, chosen.id);
    }

    async setMode(window: WindowPort, sessionId: unknown, modeId: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const mode = requireString(modeId, 'mode', 200);
        this.assertContinuable(live, window);
        const agent = await this.ensureAgent(live, window);
        await agent.connection.setMode(agent.sessionId, mode);
        this.emit(live, { type: 'modes', current: mode });
    }

    async setConfigOption(window: WindowPort, sessionId: unknown, optionId: unknown, valueId: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const configId = requireString(optionId, 'option', 200);
        const value = requireString(valueId, 'value', 400);
        this.assertContinuable(live, window);
        const agent = await this.ensureAgent(live, window);
        const raw = live.configRaw.find((option) => option.id === configId);
        const response = await agent.connection.setConfigOption(agent.sessionId, configId, raw?.type === 'boolean' ? value === 'true' : value);
        live.configRaw = response.configOptions;
        this.emit(live, { type: 'config', options: mapConfigOptions(response.configOptions) });
    }

    async rename(window: WindowPort, sessionId: unknown, title: unknown): Promise<SessionSummary> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const next = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
        if (!next || next.length > 200) {
            throw new Error('A chat title needs 1 to 200 characters.');
        }
        this.emit(live, { type: 'title', title: next });
        await this.options.store.saveNow(live.state);
        this.sessionsChanged();
        return summarize(live.state);
    }

    async remove(window: WindowPort, sessionId: unknown, removeOptions?: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const removeWorktreeToo = !!removeOptions && typeof removeOptions === 'object' && (removeOptions as { removeWorktree?: unknown }).removeWorktree === true;
        const worktree = live.state.worktree;
        if (removeWorktreeToo && worktree && !worktree.removed) {
            if (worktree.owner === 'futures') {
                throw new Error(FUTURES_OWNED_WORKTREE);
            }
            // AF12: the worktree goes first, so a refusal keeps the chat that names it.
            if (this.options.rootOf(window) !== live.root) {
                throw new Error(`This chat belongs to ${live.root}; open that folder to remove its worktree.`);
            }
            this.stopAgent(live);
            await this.worktreeCall(() => removeWorktree(this.worktreeInfo(live), { deleteBranch: true }));
        }
        this.stopAgent(live);
        this.live.delete(live.state.id);
        // #953: the tool keeps its session; sync must not bring the chat back into the list.
        if (live.state.agentSessionId && this.syncToolOf(live.state.agentRef)) {
            await this.dismiss(live.root, live.state.agentSessionId);
        }
        this.options.agentFlow?.forget(live.state.id, live.state.agentSessionId);
        await this.options.store.remove(live.root, live.state.id);
        if (this.options.snoozes?.get<unknown>(live.state.id) !== undefined) {
            await this.options.snoozes.update(live.state.id, undefined);
        }
        await this.hook('review.forget', () => this.options.review?.forget?.(live.state.id));
        this.sessionsChanged();
    }

    /**
     * Agent Flow (#319, AG7): opens the chat on the table of the XR scenes of
     * its project. Resolves with how many scenes it reached (0: no scene of
     * that project is open).
     */
    async watchInXr(window: WindowPort, sessionId: unknown): Promise<{ readonly scenes: number }> {
        this.remember(window);
        const feed = this.options.agentFlow;
        if (!feed) {
            throw new Error('Agent Flow is not available in this window.');
        }
        const live = await this.open(window, sessionId);
        return { scenes: feed.watch({ state: live.state, root: live.root, workRoot: this.flowRoot(live) }) };
    }

    /** #523: whether `sessionId` is a chat running in this window (a system notification names only its own chats). */
    ownsChat(window: WindowPort, sessionId: unknown): boolean {
        return typeof sessionId === 'string' && this.live.get(sessionId)?.ownerId === window.id;
    }

    /** #528: the chat's project's prompt library, read now (so an edited prompt file shows the next time the list opens). */
    async listPrompts(window: WindowPort, sessionId: unknown): Promise<PromptCommandView[]> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        return promptCommandViews(await this.loadPromptLibrary(live.root));
    }

    /**
     * #944: the instruction files the chat's agent loads from the folder it
     * works in (its worktree, or the project) and the folders above it up to
     * the repository root, read now so an edited file shows at once, and the
     * MCP servers its session got. Sizes are estimates (core/agent-context).
     */
    async contextFiles(window: WindowPort, sessionId: unknown): Promise<ContextInspectionView> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const report = await readInstructionFiles(this.workRoot(live));
        const root = this.options.rootOf(window);
        return {
            folder: report.folder,
            repoRoot: report.repoRoot,
            threshold: report.threshold,
            totalTokens: report.totalTokens,
            files: report.files.map((file) => {
                const relative = root ? relativeTo(root, file.path) : null;
                return { ...file, readBy: file.readBy.map((reader) => READER_NAMES[reader]), workspacePath: relative || null };
            }),
            mcpServers: live.mcpServers,
        };
    }

    /**
     * #538: the chats whose title or transcript holds `query`, over the same
     * projects as `listProjects`, read one stored chat at a time (an open chat
     * from memory). A newer search from the same window makes this one stop
     * at the next chat and resolve `cancelled`; at most `MAX_CHAT_SEARCH_HITS`.
     */
    async searchChats(window: WindowPort, query: unknown): Promise<ChatSearchResult> {
        this.remember(window);
        const text = typeof query === 'string' ? query.slice(0, MAX_QUERY_LENGTH) : '';
        const generation = (this.searchGenerations.get(window.id) ?? 0) + 1;
        this.searchGenerations.set(window.id, generation);
        const hits: ChatSearchHitView[] = [];
        if (normalizeQuery(text) === '') {
            return { query: text, hits, cancelled: false, truncated: false };
        }
        const seen = new Set<string>();
        for await (const stored of this.options.store.states(this.options.rootOf(window))) {
            if (this.searchGenerations.get(window.id) !== generation || this.stopped) {
                return { query: text, hits: [], cancelled: true, truncated: false };
            }
            if (seen.has(stored.id)) {
                continue;
            }
            seen.add(stored.id);
            const hit = searchChat(this.live.get(stored.id)?.state ?? stored, text);
            if (!hit) {
                continue;
            }
            if (hits.length >= MAX_CHAT_SEARCH_HITS) {
                return { query: text, hits, cancelled: false, truncated: true };
            }
            hits.push(hit);
        }
        return { query: text, hits, cancelled: false, truncated: false };
    }

    /** #538: the chat as Markdown, the file name to suggest, and its project folder (where the save dialog starts). */
    async transcriptMarkdown(window: WindowPort, sessionId: unknown, options: TranscriptMarkdownOptions = {}): Promise<{ readonly text: string; readonly fileName: string; readonly root: string }> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        return { text: renderTranscriptMarkdown(live.state, options), fileName: markdownFileName(live.state.title), root: live.root };
    }

    private loadPromptLibrary(root: string): Promise<PromptTemplate[]> {
        return (this.options.promptLibrary ?? readPromptLibrary)(root);
    }

    async markRead(window: WindowPort, sessionId: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        if (!live.state.unread) {
            return;
        }
        this.emit(live, { type: 'read' });
        this.sessionsChanged();
    }

    // ---- Review of changes and checkpoints (AF5, AF6, AF9) ---------------------

    async changes(window: WindowPort, sessionId: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, false);
        return this.refreshChanges(live, review);
    }

    async changeDiff(window: WindowPort, sessionId: unknown, filePath: unknown): Promise<ChangeDiffView> {
        const { live, review } = await this.reviewOf(window, sessionId, false);
        const relative = normalizeProjectPath(requireString(filePath, 'file path'));
        const { oldText, newText } = await review.diff(live.state.id, this.workRoot(live), relative);
        return { path: relative, oldText, newText };
    }

    async keepChanges(window: WindowPort, sessionId: unknown, paths: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        await review.keep(live.state.id, this.workRoot(live), reviewPaths(paths));
        return this.refreshChanges(live, review);
    }

    async undoChanges(window: WindowPort, sessionId: unknown, paths: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        await review.undo(live.state.id, this.workRoot(live), reviewPaths(paths));
        return this.refreshChanges(live, review);
    }

    /** #521: keeps some hunks of one file (its base takes them). */
    async keepHunks(window: WindowPort, sessionId: unknown, filePath: unknown, ids: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        const relative = normalizeProjectPath(requireString(filePath, 'file path'));
        const chosen = hunkIds(ids);
        if (!review.keepHunks) {
            throw new Error('Keeping part of a file is not available here.');
        }
        await review.keepHunks(live.state.id, this.workRoot(live), relative, chosen);
        return this.refreshChanges(live, review);
    }

    /** #521: undoes some hunks of one file (written to disk). */
    async undoHunks(window: WindowPort, sessionId: unknown, filePath: unknown, ids: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        const relative = normalizeProjectPath(requireString(filePath, 'file path'));
        const chosen = hunkIds(ids);
        if (!review.undoHunks) {
            throw new Error('Undoing part of a file is not available here.');
        }
        await review.undoHunks(live.state.id, this.workRoot(live), relative, chosen);
        return this.refreshChanges(live, review);
    }

    /**
     * #948 (M8): the file edit a tool call asks permission for, against the
     * file as it is now. Only a file inside the chat's project is read; any
     * other path, or a call without a file edit, is null.
     */
    async pendingEdit(window: WindowPort, sessionId: unknown, toolCallId: unknown): Promise<PendingEditView | null> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const diffs = pendingDiffs(live.state.items, requireString(toolCallId, 'tool call id', 500));
        const first = diffs[0];
        if (!first) {
            return null;
        }
        const file = await this.insideRoot(live, first.path).catch(() => null);
        if (!file) {
            return null;
        }
        const stat = await fs.promises.stat(file).catch(() => null);
        if (stat && (!stat.isFile() || stat.size > MAX_READ_FILE)) {
            return null;
        }
        const current = stat ? await this.options.readText(file) : null;
        const relativePath = path.relative(this.workRoot(live), file).split(path.sep).join('/');
        return { path: first.path, relativePath, before: current, after: applyDiffs(current, diffs) };
    }

    // ---- Compare against the last commit or a branch (#946) -------------------

    /** The chat's folder and a git runner in it, for the comparison calls. */
    private async compareContext(window: WindowPort, sessionId: unknown): Promise<{ readonly root: string; readonly git: GitTextRunner; readonly measure: FileSetMetricsRunner; readonly maxFiles?: number }> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const compare = this.options.branchCompare;
        if (!compare) {
            throw new Error('Comparing against a branch is not available here.');
        }
        const root = this.workRoot(live);
        const git: GitTextRunner = async (args) => (await compare.git(root, args, { timeoutMs: 60_000 })).stdout;
        return { root, git, measure: compare.measure, ...(compare.maxFiles !== undefined ? { maxFiles: compare.maxFiles } : {}) };
    }

    async compareBases(window: WindowPort, sessionId: unknown): Promise<CompareBasesView> {
        const { git } = await this.compareContext(window, sessionId);
        return listCompareBases(git);
    }

    async compareChanges(window: WindowPort, sessionId: unknown, request: unknown): Promise<BranchCompareView> {
        const record = request && typeof request === 'object' ? request as { mode?: unknown; ref?: unknown } : {};
        if (record.mode !== 'commit' && record.mode !== 'branch') {
            throw new Error('Choose what to compare against.');
        }
        const ref = record.mode === 'branch' ? requireString(record.ref, 'branch', 250) : null;
        const { root, git, measure, maxFiles } = await this.compareContext(window, sessionId);
        return compareBranchMetrics({ mode: record.mode, ref }, { git, run: measure, root, isSource: sourcePathCheck(isSupportedExtension), ...(maxFiles !== undefined ? { maxFiles } : {}) });
    }

    async compareDiff(window: WindowPort, sessionId: unknown, commit: unknown, filePath: unknown, oldPath: unknown): Promise<ChangeDiffView> {
        if (!isCommitHash(commit)) {
            throw new Error('Not a commit to compare against.');
        }
        const relative = normalizeProjectPath(requireString(filePath, 'file path'));
        const previous = oldPath === null || oldPath === undefined ? relative : normalizeProjectPath(requireString(oldPath, 'file path'));
        const { root, git } = await this.compareContext(window, sessionId);
        const [oldText, newText] = await Promise.all([
            readBaseVersion(git, commit, previous),
            fs.promises.readFile(path.join(root, ...relative.split('/')), 'utf8').catch(() => null),
        ]);
        return { path: relative, oldText, newText };
    }

    async previewRestore(window: WindowPort, sessionId: unknown, checkpointId: unknown): Promise<readonly string[]> {
        const { live, review } = await this.reviewOf(window, sessionId, false);
        return review.previewRestore(this.workRoot(live), this.checkpointOf(live, checkpointId));
    }

    async restoreCheckpoint(window: WindowPort, sessionId: unknown, checkpointId: unknown): Promise<readonly string[]> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        const written = await review.restoreCheckpoint(this.workRoot(live), this.checkpointOf(live, checkpointId));
        await this.refreshChanges(live, review).catch((error: unknown) => this.options.log?.(`Could not refresh the changes of ${live.state.id}: ${errorMessage(error)}`));
        return written;
    }

    /** AF9: attaches a metric delta to one of the chat's finished turns (quietly ignored once the chat is gone). */
    attachMetricDelta(sessionId: string, turnId: string, delta: TurnMetricDeltaView): void {
        const live = this.live.get(sessionId);
        if (!live || !live.state.items.some((item) => item.kind === 'turn-end' && item.id === turnId)) {
            return;
        }
        this.emit(live, { type: 'metric-delta', turnId, delta });
    }

    /** Only a checkpoint recorded on one of the chat's own messages can be restored. */
    private checkpointOf(live: Live, checkpointId: unknown): string {
        const id = requireString(checkpointId, 'checkpoint', 128);
        if (!live.state.items.some((item) => item.kind === 'user' && item.checkpoint === id)) {
            throw new Error('That checkpoint is not part of this chat.');
        }
        return id;
    }

    // ---- Alternative futures (#1004) ------------------------------------------------

    /**
     * #1004: a normal chat bound to a worktree that already exists (an
     * alternative future's, created by the futures service), titled `title`.
     * Not reachable from the page: the futures service calls it with a record
     * it created itself, and the record must still lie in the IDE's worktree
     * folder. The chat never removes, merges or commits that worktree (its
     * owner is `futures`); the futures service does, then calls
     * `markWorktreeRemoved`.
     */
    async createInWorktree(window: WindowPort, agentRef: string, worktree: SessionWorktree, title: string): Promise<AgentSessionState> {
        this.remember(window);
        const root = this.options.rootOf(window);
        if (!root) {
            throw new Error('Open a folder to start a chat.');
        }
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to start a chat in its own worktree.');
        }
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Unknown agent.');
        }
        const bound: SessionWorktree = { branch: worktree.branch, path: worktree.path, cwd: worktree.cwd, baseCommit: worktree.baseCommit, repoRoot: worktree.repoRoot, owner: 'futures' };
        this.checkWorktreeLocation(bound);
        const at = this.now();
        const next = title.replace(/\s+/g, ' ').trim().slice(0, 200) || 'New chat';
        const state = emptySession({ id: randomUUID(), title: next, agentRef, agentName: definition.name, workspaceRoot: root, createdAt: at, updatedAt: at, worktree: bound });
        const live = this.track(state, root, window.id);
        await this.options.store.saveNow(live.state);
        this.sessionsChanged();
        if (this.options.spawnAllowed) {
            void this.ensureAgent(live, window).catch((error: unknown) => this.reportStartFailure(live, error));
        }
        return live.state;
    }

    /** #1004: every event of one chat, as it is applied (the listener sees the state after it). */
    observe(sessionId: string, listener: (event: SessionEvent, state: AgentSessionState) => void): () => void {
        let set = this.observers.get(sessionId);
        if (!set) {
            set = new Set();
            this.observers.set(sessionId, set);
        }
        set.add(listener);
        return () => {
            const current = this.observers.get(sessionId);
            current?.delete(listener);
            if (current && current.size === 0) {
                this.observers.delete(sessionId);
            }
        };
    }

    /**
     * #1004: the futures service removed the worktree of a chat it owns (a
     * future was adopted or the session discarded): the chat stops and stays,
     * read-only, like a chat whose worktree was discarded.
     */
    async markWorktreeRemoved(window: WindowPort, sessionId: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        const worktree = live.state.worktree;
        if (!worktree || worktree.removed || worktree.owner !== 'futures') {
            return;
        }
        this.stopAgent(live);
        this.emit(live, { type: 'worktree', worktree: { ...worktree, removed: true } });
        this.setPendingCount(live, 0);
        await this.hook('review.forget', () => this.options.review?.forget?.(live.state.id));
        await this.options.store.saveNow(live.state);
        this.sessionsChanged();
    }

    // ---- Worktrees (AF12) -------------------------------------------------------

    /** Whether a new chat of the window's folder can have its own worktree. */
    async worktreeAvailability(window: WindowPort): Promise<WorktreeAvailabilityView> {
        this.remember(window);
        const root = this.options.rootOf(window);
        if (!root) {
            return { ok: false, message: 'Open a folder to start a chat in a worktree.' };
        }
        if (!this.options.worktreeStorageDir) {
            return { ok: false, message: 'Worktrees are not available here.' };
        }
        if (!this.options.isTrusted(window)) {
            return { ok: false, message: 'Trust this folder to start chats in their own worktree.' };
        }
        const availability = await canUseWorktrees(root);
        return availability.ok ? { ok: true, message: null } : { ok: false, message: availability.message };
    }

    async worktreeStatus(window: WindowPort, sessionId: unknown): Promise<WorktreeStatusView> {
        const { live, worktree } = await this.worktreeOf(window, sessionId);
        const into = await currentBranch(worktree.repoRoot);
        if (worktree.removed) {
            return { branch: worktree.branch, into, exists: false, removed: true, files: [], ahead: 0, behind: 0, hasUncommitted: false };
        }
        const status = await this.worktreeCall(() => worktreeStatus(this.worktreeInfo(live)));
        return {
            branch: worktree.branch,
            into,
            exists: status.exists,
            removed: false,
            files: status.files.map((file) => ({ path: file.path, status: file.status, committed: file.committed, uncommitted: file.uncommitted })),
            ahead: status.ahead,
            behind: status.behind,
            hasUncommitted: status.hasUncommitted,
        };
    }

    async worktreeCommit(window: WindowPort, sessionId: unknown, message: unknown): Promise<WorktreeCommitView> {
        const { live } = await this.worktreeOf(window, sessionId, true);
        const text = typeof message === 'string' ? message.trim() : '';
        if (!text || text.length > 10_000 || text.includes('\0')) {
            throw new Error('A commit needs a message of at most 10,000 characters.');
        }
        const result = await this.worktreeCall(() => commitAll(this.worktreeInfo(live), text));
        return { commit: result?.commit ?? null, fileCount: result?.fileCount ?? 0 };
    }

    async worktreeMerge(window: WindowPort, sessionId: unknown, strategy: unknown): Promise<WorktreeMergeView> {
        const { live } = await this.worktreeOf(window, sessionId, true);
        if (strategy !== 'merge' && strategy !== 'squash') {
            throw new Error('Unknown merge strategy.');
        }
        // The merge into the person's branch runs their hooks: only in a trusted folder.
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to merge an agent\'s branch into it.');
        }
        const message = strategy === 'squash' ? live.state.title : undefined;
        const result = await this.worktreeCall(() => mergeIntoCurrent(this.worktreeInfo(live), { strategy, message }));
        return { strategy: result.strategy, into: result.into, commit: result.commit, nothingToMerge: result.nothingToMerge };
    }

    /** Removes the chat's worktree and deletes its branch; the chat stays, read-only. */
    async worktreeDiscard(window: WindowPort, sessionId: unknown): Promise<void> {
        const { live, worktree } = await this.worktreeOf(window, sessionId, true);
        this.stopAgent(live);
        await this.worktreeCall(() => removeWorktree(this.worktreeInfo(live), { deleteBranch: true }));
        this.emit(live, { type: 'worktree', worktree: { ...worktree, removed: true } });
        this.setPendingCount(live, 0);
        await this.hook('review.forget', () => this.options.review?.forget?.(live.state.id));
        await this.options.store.saveNow(live.state);
        this.sessionsChanged();
    }

    /** The chat and its worktree, for a worktree call of a window that has the chat's folder open. */
    private async worktreeOf(window: WindowPort, sessionId: unknown, mutating = false): Promise<{ live: Live; worktree: SessionWorktree }> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        if (this.options.rootOf(window) !== live.root) {
            throw new Error(`This chat belongs to ${live.root}; open that folder to manage its worktree.`);
        }
        const worktree = live.state.worktree;
        if (!worktree) {
            throw new Error('This chat does not have a worktree.');
        }
        if (mutating) {
            if (worktree.removed) {
                throw new Error('The worktree of this chat was discarded.');
            }
            if (worktree.owner === 'futures') {
                throw new Error(FUTURES_OWNED_WORKTREE);
            }
            if (live.turnActive) {
                throw new Error('The agent is still working. Stop it or wait for it to finish, then try again.');
            }
        }
        this.checkWorktreeLocation(worktree);
        return { live, worktree };
    }

    /** #531: what worktreeManager needs for a worktree made for a chat that is not tracked yet. */
    private worktreeInfoOf(sessionId: string, label: string, worktree: SessionWorktree): WorktreeInfo {
        this.checkWorktreeLocation(worktree);
        return { sessionId, label, repoRoot: worktree.repoRoot, path: worktree.path, cwd: worktree.cwd, branch: worktree.branch, baseCommit: worktree.baseCommit, createdAt: 0 };
    }

    /** What worktreeManager needs, rebuilt from the chat's stored record (never from the page). */
    private worktreeInfo(live: Live): WorktreeInfo {
        const worktree = live.state.worktree;
        if (!worktree) {
            throw new Error('This chat does not have a worktree.');
        }
        this.checkWorktreeLocation(worktree);
        return { sessionId: live.state.id, label: live.state.title, repoRoot: worktree.repoRoot, path: worktree.path, cwd: worktree.cwd, branch: worktree.branch, baseCommit: worktree.baseCommit, createdAt: 0 };
    }

    /** A worktree record is only acted on when it lies in the IDE's own worktree folder. */
    private checkWorktreeLocation(worktree: SessionWorktree): void {
        const storage = this.options.worktreeStorageDir;
        const inside = (dir: string): boolean => isSameOrInside(dir, worktree.path, this.platform) && path.resolve(worktree.path) !== path.resolve(dir);
        if (!storage || !(inside(path.resolve(storage)) || inside(this.realStorageDir(storage))) || !isSameOrInside(worktree.path, worktree.cwd, this.platform)) {
            throw new Error('The worktree of this chat is not one the IDE created.');
        }
    }

    private realStorageDir(storage: string): string {
        if (this.storageReal === undefined) {
            try {
                this.storageReal = fs.realpathSync.native(storage);
            } catch {
                // Not created yet: try again next time.
                return path.resolve(storage);
            }
        }
        return this.storageReal ?? path.resolve(storage);
    }

    private requireWorktreeStorage(): string {
        if (!this.options.worktreeStorageDir) {
            throw new Error('Worktrees are not available here.');
        }
        return this.options.worktreeStorageDir;
    }

    /** Runs a worktreeManager call; its refusals reach the page as plain errors with the files involved. */
    private async worktreeCall<T>(run: () => Promise<T>): Promise<T> {
        try {
            return await run();
        } catch (error) {
            if (error instanceof WorktreeError) {
                const files = error.files.length === 0 ? '' : ` Files: ${error.files.slice(0, 8).join(', ')}${error.files.length > 8 ? ` and ${error.files.length - 8} more` : ''}.`;
                throw new Error(`${error.message}${files}`);
            }
            throw new Error(errorMessage(error));
        }
    }

    /** The folder the chat's agent works in: its worktree (AF12), or the project. */
    private workRoot(live: Live): string {
        const worktree = live.state.worktree;
        if (!worktree) {
            return live.root;
        }
        if (worktree.removed) {
            throw new Error('The worktree of this chat was discarded, so it cannot continue. Start a new chat.');
        }
        this.checkWorktreeLocation(worktree);
        return worktree.cwd;
    }

    // ---- Windows and shutdown -------------------------------------------------

    /** A window closed: its chats' agents stop (a running turn ends in error and is saved). */
    windowClosed(windowId: number): void {
        this.ports.delete(windowId);
        for (const live of this.live.values()) {
            if (live.ownerId === windowId) {
                this.stopAgent(live);
                live.ownerId = null;
            }
        }
    }

    /** A window opened another folder: agents of chats of the previous folder stop. */
    folderChanged(windowId: number, root: string | null): void {
        for (const live of this.live.values()) {
            if (live.ownerId === windowId && live.root !== root) {
                this.stopAgent(live);
                live.ownerId = null;
            }
        }
    }

    /** The app quits: every agent stops and every chat is written. */
    async stopAll(): Promise<void> {
        this.stopped = true;
        // O22 (#524): the commands agents ran end with them: their process groups are waited for (SIGKILL after a grace).
        const stopped = [...this.live.values()].map((live) => this.stopAgent(live));
        await Promise.all([this.options.store.flush(), ...stopped]);
    }

    // ---- Internals ------------------------------------------------------------

    private remember(window: WindowPort): void {
        this.ports.set(window.id, window);
    }

    private track(state: AgentSessionState, root: string, ownerId: number | null): Live {
        const live: Live = {
            state,
            root,
            ownerId,
            agent: null,
            starting: null,
            turnActive: false,
            cancelRequested: false,
            cancelTimer: null,
            replaying: false,
            importedUser: null,
            remoteUser: null,
            remoteAtStartup: false,
            remoteCommand: null,
            remoteChange: null,
            remoteWaiters: [],
            configRaw: [],
            permissions: new Map(),
            terminalBuffer: new Map(),
            terminalTimer: null,
            closeRequested: false,
            reconnect: { attempts: 0, timer: null, connectedAt: 0 },
            cursors: new Map(),
            agentUserIds: new Map(),
            replayUserIds: [],
            forkWhole: null,
            foreignSessions: new Set(),
            subagentSessions: new Set(),
            ownWriteUntil: 0,
            sendNowCancel: false,
            sides: new Map(),
            mcpServers: null,
        };
        this.live.set(state.id, live);
        return live;
    }

    /** The chat, loaded from disk when it is not open yet; the calling window becomes its owner when it has the chat's folder. */
    private async open(window: WindowPort, sessionId: unknown): Promise<Live> {
        if (!isSessionId(sessionId)) {
            throw new Error('Invalid chat.');
        }
        const root = this.options.rootOf(window);
        let live = this.live.get(sessionId);
        if (!live) {
            const state = await this.options.store.find(sessionId, root);
            if (!state || !state.workspaceRoot) {
                throw new Error('That chat no longer exists.');
            }
            live = this.live.get(sessionId) ?? this.track(state, state.workspaceRoot, null);
        }
        if (root !== null && live.root === root) {
            live.ownerId = window.id;
        } else if (live.ownerId === null) {
            live.ownerId = window.id;
        }
        return live;
    }

    private assertContinuable(live: Live, window: WindowPort): void {
        if (this.options.rootOf(window) !== live.root) {
            throw new Error(`This chat belongs to ${live.root}; open that folder to continue it.`);
        }
        if (live.state.worktree?.removed) {
            throw new Error('The worktree of this chat was discarded, so it cannot continue. Start a new chat.');
        }
    }

    /** #523: hands the ledger what a cumulative cost adds to the one this chat reported before. */
    private recordCost(state: AgentSessionState, cost: SessionCost): void {
        if (!this.options.recordCost || cost.currency.toUpperCase() !== 'USD') {
            return;
        }
        const previous = state.usage?.cost;
        const added = newAgentCost(previous && previous.currency.toUpperCase() === 'USD' ? previous.amount : undefined, cost.amount);
        if (added <= 0) {
            return;
        }
        const model = state.configOptions.find((option) => option.category === 'model' || option.id === 'model');
        try {
            this.options.recordCost({ agent: state.agentName, provider: state.agentName, model: model?.current ?? state.agentRef, reportedCost: added });
        } catch (error) {
            this.options.log?.(`Could not record the cost of ${state.id}: ${errorMessage(error)}`);
        }
    }

    private emit(live: Live, event: SessionEvent): void {
        const updatedAt = this.now();
        if (event.type === 'usage' && event.cost) {
            this.recordCost(live.state, event.cost);
        }
        live.state = applySessionEvent(live.state, event, updatedAt);
        const port = live.ownerId === null ? undefined : this.ports.get(live.ownerId);
        if (port && !port.isDestroyed()) {
            port.send({ kind: 'event', sessionId: live.state.id, event, updatedAt });
        }
        this.options.store.save(live.state);
        if (event.type === 'title' || event.type === 'status' || event.type === 'permission' || event.type === 'pending-changes') {
            this.sessionsChanged();
        }
        if (changesAgentStep(event.type)) {
            this.activityChanged(live.state.id, live.ownerId);
        }
        this.feedAgentFlow(live, event);
        this.notifyObservers(live, event);
        if (event.type === 'commands' || event.type === 'notice' || event.type === 'turn-end') {
            this.trackRemoteControl(live, event);
        }
    }

    /** #1004: the chat's in-process observers; a failure there never reaches the chat. */
    private notifyObservers(live: Live, event: SessionEvent): void {
        const set = this.observers.get(live.state.id);
        if (!set) {
            return;
        }
        for (const listener of [...set]) {
            try {
                listener(event, live.state);
            } catch {
                // An observer is a view of the chat, never a reason to fail it.
            }
        }
    }

    /** Agent Flow sees the event; a failure there never reaches the chat. */
    private feedAgentFlow(live: Live, event: SessionEvent): void {
        const feed = this.options.agentFlow;
        if (!feed) {
            return;
        }
        try {
            feed.onEvent({ state: live.state, root: live.root, workRoot: this.flowRoot(live) }, event);
        } catch {
            // The scene is a view of the chat, never a reason to fail it.
        }
    }

    /** The folder the chat's paths are under; a discarded worktree still names where they were. */
    private flowRoot(live: Live): string {
        return live.state.worktree?.cwd ?? live.root;
    }

    private broadcast(message: AgentSessionMessage): void {
        for (const [id, port] of this.ports) {
            if (port.isDestroyed()) {
                this.ports.delete(id);
            } else {
                port.send(message);
            }
        }
    }

    /** The sessions sidebar of every window refreshes, at most once per 100 ms. */
    private sessionsChanged(): void {
        if (this.sessionsChangedTimer) {
            return;
        }
        this.sessionsChangedTimer = setTimeout(() => {
            this.sessionsChangedTimer = null;
            this.broadcast({ kind: 'sessions-changed' });
        }, 100);
        this.sessionsChangedTimer.unref?.();
    }

    /** #537: the other windows' agent boards hear of the chat's new step, batched every ACTIVITY_BROADCAST_MS. */
    private activityChanged(sessionId: string, ownerId: number | null): void {
        this.activity.set(sessionId, ownerId);
        if (this.activityTimer) {
            return;
        }
        this.activityTimer = setTimeout(() => {
            this.activityTimer = null;
            const pending = [...this.activity];
            this.activity.clear();
            for (const [id, port] of this.ports) {
                if (port.isDestroyed()) {
                    this.ports.delete(id);
                    continue;
                }
                // The owner already applied the events themselves.
                const sessionIds = pending.filter(([, owner]) => owner !== id).map(([sessionId]) => sessionId);
                if (sessionIds.length > 0) {
                    port.send({ kind: 'sessions-activity', sessionIds });
                }
            }
        }, ACTIVITY_BROADCAST_MS);
        this.activityTimer.unref?.();
    }

    private ensureAgent(live: Live, window: WindowPort): Promise<AgentRuntime> {
        if (live.agent && !live.agent.connection.isClosed) {
            return Promise.resolve(live.agent);
        }
        live.starting ??= this.startAgent(live, window).finally(() => {
            live.starting = null;
        });
        return live.starting;
    }

    private async startAgent(live: Live, window: WindowPort): Promise<AgentRuntime> {
        const { catalog } = this.options;
        if (!this.options.spawnAllowed) {
            throw new Error('Agents cannot start in this mode.');
        }
        if (this.options.rootOf(window) !== live.root) {
            throw new Error(`This chat belongs to ${live.root}; open that folder to continue it.`);
        }
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to let a coding agent work in it.');
        }
        const agentRef = live.state.agentRef;
        const definition = catalog.definition(agentRef);
        if (!definition) {
            throw new Error('The agent of this chat no longer exists.');
        }
        const resolution = await catalog.resolve(definition);
        if (!resolution.found) {
            throw new Error(resolution.detail);
        }
        // #456: Remote Control with the session when the setting is `always` (#986: never a question here).
        const startShared = await this.startsWithRemoteControl(definition.preset);
        const sessionMeta = remoteControlSessionMeta(startShared);
        // AF12: a worktree chat's agent works, reads, writes and runs commands in its worktree only.
        const workRoot = this.workRoot(live);
        if (live.state.worktree && !(await isDirectory(workRoot))) {
            throw new Error(`The worktree of this chat is missing (${workRoot}). Discard it from the Worktree bar and start a new chat.`);
        }
        const terminals = new AgentTerminals({
            root: workRoot,
            env: this.options.terminalEnv,
            isInside: (root, candidate) => isSameOrInside(root, candidate, this.platform),
            ...(this.options.agentProcesses ? { processes: this.options.agentProcesses } : {}),
            events: { onOutput: (terminalId, chunk, exitCode, truncated) => this.queueTerminalOutput(live, terminalId, chunk, exitCode, truncated) },
        });
        // #531: cursors belong to one agent process. #587: so do subagents.
        live.cursors = new Map();
        live.agentUserIds.clear();
        live.replayUserIds = [];
        this.resetSubagents(live);
        if (live.state.connection?.state !== 'reconnecting') {
            this.emit(live, { type: 'connection', connection: { state: 'connecting' } });
        }
        const connection = this.connectAgent(resolution.launch, workRoot, this.handlersFor(live, terminals));
        connection.onClose((error) => {
            void terminals.disposeAll();
            // #953: the agent may still write the session as it exits (Claude Code records its costs).
            live.ownWriteUntil = Date.now() + OWN_WRITE_GRACE_MS;
            if (live.agent?.connection === connection) {
                live.agent = null;
                live.cursors = new Map();
                this.resetSubagents(live);
                this.refreshForkSupport(live);
                this.cancelPermissions(live);
                live.remoteUser = null;
                this.endRemoteControl(live);
                // #1096: an unexpected stop reconnects on its own (with back-off); a requested one only says so.
                const requested = live.closeRequested || this.stopped;
                live.closeRequested = false;
                if (!this.stopped) {
                    if (shouldReconnect({ error: error !== null, requested })) {
                        this.scheduleReconnect(live, errorMessage(error));
                    } else {
                        this.emit(live, { type: 'connection', connection: { state: 'disconnected' } });
                    }
                }
            }
        });
        const timeout = this.options.startTimeoutMs ?? 60_000;
        try {
            const init = await withTimeout(connection.initialize(), timeout, 'The agent did not answer initialize in time.');
            const authMethods = mapAuthMethods(init.authMethods ?? []);
            catalog.setState(agentRef, { availability: catalog.state(agentRef)?.availability ?? 'available', authMethods });
            // AF12: the analysis follows the project, not a chat's worktree, so the MCP server gets the project.
            const mcpServers = [...((await this.hook('mcpServers', () => this.options.mcpServers?.(live.root, { agentRef, agentCapabilities: init.agentCapabilities }))) ?? [])];
            live.mcpServers = mcpServers.map(mcpServerView);
            const previous = live.state.agentSessionId;
            let sessionId: string | null = null;
            if (previous && init.agentCapabilities?.loadSession) {
                // #298: an imported chat keeps what the agent replays: that is its history.
                const importing = live.state.historyPending === true;
                live.replaying = !importing;
                try {
                    const loaded = await withTimeout(connection.loadSession(previous, workRoot, mcpServers, sessionMeta), timeout, 'The agent did not reopen the chat in time.');
                    sessionId = previous;
                    if (importing) {
                        this.flushImportedUser(live);
                        this.emit(live, { type: 'history', pending: false });
                    }
                    this.applySessionSetup(live, loaded.modes, loaded.configOptions);
                } catch (error) {
                    if (isAuthRequiredError(error)) {
                        throw error;
                    }
                    this.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: `${definition.name} could not reopen its earlier session (${errorMessage(error)}); it starts a new one and does not remember the earlier messages.` });
                    if (importing) {
                        this.emit(live, { type: 'history', pending: false });
                    }
                } finally {
                    live.replaying = false;
                    live.importedUser = null;
                }
            }
            if (!sessionId) {
                const created = await withTimeout(connection.newSession(workRoot, mcpServers, sessionMeta), timeout, 'The agent did not open a session in time.');
                sessionId = created.sessionId;
                const hadHistory = live.state.items.some((item) => item.kind === 'turn-end');
                if (hadHistory && !(previous && init.agentCapabilities?.loadSession)) {
                    this.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: `${definition.name} cannot reopen earlier sessions, so it starts a new one and does not remember the earlier messages of this chat.` });
                }
                this.emit(live, { type: 'agent-session', agentSessionId: sessionId });
                this.applySessionSetup(live, created.modes, created.configOptions);
            }
            const previousState = catalog.state(agentRef)?.availability;
            catalog.setState(agentRef, { availability: 'ready', authMethods });
            if (previousState !== 'ready') {
                this.broadcast({ kind: 'agents-changed' });
            }
            const runtime: AgentRuntime = { connection, sessionId, init, terminals };
            live.agent = runtime;
            live.remoteAtStartup = startShared;
            live.ownWriteUntil = Date.now() + OWN_WRITE_GRACE_MS;
            // #522: the composer offers images only to an agent that accepts them.
            this.emit(live, { type: 'prompt-capabilities', image: init.agentCapabilities?.promptCapabilities?.image === true, steer: supportsSteering(init), side: supportsFork(init) });
            live.forkWhole = supportsFork(init);
            this.refreshForkSupport(live);
            // #1096: connected; a reconnection says so in the transcript.
            if (live.reconnect.attempts > 0 && live.state.connection?.state === 'reconnecting') {
                this.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Reconnected to ${definition.name}.` });
            }
            live.reconnect.connectedAt = Date.now();
            this.emit(live, { type: 'connection', connection: { state: 'connected' } });
            return runtime;
        } catch (error) {
            connection.close();
            if (live.state.connection?.state !== 'reconnecting') {
                this.emit(live, { type: 'connection', connection: { state: 'disconnected', reason: errorMessage(error) } });
            }
            throw error;
        }
    }

    /**
     * #1096: the agent stopped while nobody asked: try again after the shared
     * back-off (1 s, 2 s, 4 s), resuming the same agent session, then give up
     * and leave Reconnect to the person. An agent that ran for a while counts
     * as healthy, so its attempts start over.
     */
    private scheduleReconnect(live: Live, reason: string): void {
        const retry = live.reconnect;
        if (retry.timer) {
            clearTimeout(retry.timer);
            retry.timer = null;
        }
        if (Date.now() - retry.connectedAt > RECONNECT_POLICY.healthyAfterMs) {
            retry.attempts = 0;
        }
        const policy = this.options.reconnectPolicy ?? RECONNECT_POLICY;
        const attempt = retry.attempts + 1;
        const delay = reconnectDelay(attempt, policy);
        if (delay === null) {
            this.emit(live, { type: 'connection', connection: { state: 'disconnected', reason } });
            this.emit(live, { type: 'notice', id: randomUUID(), level: 'warning', text: `${live.state.agentName} stopped and did not come back after ${policy.maxAttempts} attempts (${reason}). Press Reconnect, or send a message to start it again.` });
            return;
        }
        retry.attempts = attempt;
        this.emit(live, { type: 'connection', connection: { state: 'reconnecting', attempt, of: policy.maxAttempts, reason } });
        retry.timer = setTimeout(() => {
            retry.timer = null;
            const port = live.ownerId === null ? undefined : this.ports.get(live.ownerId);
            if (!port || port.isDestroyed() || this.stopped || (live.agent && !live.agent.connection.isClosed)) {
                if (!live.agent) {
                    this.emit(live, { type: 'connection', connection: { state: 'disconnected', reason } });
                }
                return;
            }
            this.ensureAgent(live, port).catch((error: unknown) => {
                if (this.stopped || live.agent) {
                    return;
                }
                // Signing in is the person's to do: no more attempts then.
                if (isAuthRequiredError(error)) {
                    this.emit(live, { type: 'connection', connection: { state: 'disconnected', reason: errorMessage(error) } });
                    return;
                }
                this.scheduleReconnect(live, errorMessage(error));
            });
        }, delay);
        retry.timer.unref?.();
    }

    /** #1096: Reconnect: starts the chat's agent now, resuming its session. */
    async reconnect(window: WindowPort, sessionId: unknown): Promise<void> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        this.assertContinuable(live, window);
        if (live.reconnect.timer) {
            clearTimeout(live.reconnect.timer);
            live.reconnect.timer = null;
        }
        live.reconnect.attempts = 0;
        if (live.agent && !live.agent.connection.isClosed) {
            this.emit(live, { type: 'connection', connection: { state: 'connected' } });
            return;
        }
        this.emit(live, { type: 'connection', connection: { state: 'connecting' } });
        await this.ensureAgent(live, window);
    }

    private applySessionSetup(live: Live, modes: SessionModeState | null | undefined, configOptions: readonly SessionConfigOption[] | null | undefined): void {
        if (modes) {
            const mapped = mapModes(modes);
            this.emit(live, { type: 'modes', current: mapped.current, available: mapped.available });
        }
        if (configOptions) {
            live.configRaw = configOptions;
            this.emit(live, { type: 'config', options: mapConfigOptions(configOptions) });
        }
    }

    private handlersFor(live: Live, terminals: AgentTerminals): AcpClientHandlers {
        const ctx: MappingContext = { newId: () => randomUUID(), terminal: (id) => terminals.snapshot(id) };
        return {
            onUpdate: (sessionId, update) => {
                // #592: a side question's fork streams to its panel, never into this transcript.
                const side = live.sides.get(sessionId);
                if (side) {
                    this.onSideUpdate(live, side, update);
                    return;
                }
                // #531: a session forked off this agent is another chat's.
                // #587: a subagent's own messages and tools are its session's, not this transcript's:
                // the strip shows the state its parent reports (a nested subagent's announcement included).
                if (live.foreignSessions.has(sessionId) || live.subagentSessions.has(sessionId)) {
                    return;
                }
                // A fork being set up (#531, #592) announces itself before the IDE knows its id: only the chat's own session speaks here.
                if (live.agent && sessionId !== live.agent.sessionId) {
                    return;
                }
                if (update.sessionUpdate === 'subagent_update' && update.sessionId !== sessionId && live.subagentSessions.size < MAX_SUBAGENTS) {
                    live.subagentSessions.add(update.sessionId);
                }
                this.onUpdate(live, update, ctx);
            },
            onCursorUpdate: (sessionId, update) => this.onCursorUpdate(live, sessionId, update),
            onPromptSuggestions: (sessionId, update) => this.onPromptSuggestions(live, sessionId, update),
            requestPermission: (params, signal) => {
                const side = live.sides.get(params.sessionId);
                return side ? Promise.resolve(this.refuseSidePermission(live, side, params)) : this.onPermission(live, params, signal, ctx);
            },
            readTextFile: (params) => this.onReadText(live, params),
            // #592: a side question only reads.
            writeTextFile: (params) => (live.sides.has(params.sessionId) ? Promise.reject(new Error('A side question is read-only.')) : this.onWriteText(live, params)),
            createTerminal: (params) => {
                if (live.sides.has(params.sessionId)) {
                    return Promise.reject(new Error('A side question is read-only: it cannot run commands.'));
                }
                this.flushTerminalOutput(live);
                return Promise.resolve({ terminalId: terminals.create(params) });
            },
            terminalOutput: (params) => terminals.output(params.terminalId),
            waitForTerminalExit: (params, signal) => terminals.waitForExit(params.terminalId, signal),
            killTerminal: (params) => terminals.kill(params.terminalId),
            releaseTerminal: (params) => {
                this.flushTerminalOutput(live);
                void terminals.release(params.terminalId);
            },
        };
    }

    private onUpdate(live: Live, update: SessionUpdate, ctx: MappingContext): void {
        // #987: the adapter answers the IDE's own `/remote-control` in agent text, which is not the chat's.
        if (live.remoteCommand && update.sessionUpdate === 'agent_message_chunk') {
            live.remoteCommand.text += update.content.type === 'text' ? update.content.text : '';
            return;
        }
        if (live.state.historyPending) {
            // #298: the replay of an imported chat. The person's messages come as
            // chunks the live mapping ignores (the IDE records its own), so they
            // are joined here and become the chat's messages.
            if (update.sessionUpdate === 'user_message_chunk') {
                const text = update.content.type === 'text' ? update.content.text : '';
                live.importedUser = (live.importedUser ?? '') + text;
                return;
            }
            if (!['available_commands_update', 'current_mode_update', 'config_option_update', 'usage_update'].includes(update.sessionUpdate)) {
                this.flushImportedUser(live);
            }
        }
        if (live.replaying && update.sessionUpdate === 'user_message_chunk') {
            // #531: the replay names the person's messages in order: the k-th one the agent names is the chat's k-th.
            const agentId = (update as { messageId?: unknown }).messageId;
            if (typeof agentId === 'string' && agentId && !live.replayUserIds.includes(agentId)) {
                live.replayUserIds.push(agentId);
                const ours = live.state.items.filter((item) => item.kind === 'user')[live.replayUserIds.length - 1];
                if (ours) {
                    live.agentUserIds.set(agentId, ours.id);
                }
            }
        }
        if (live.replaying && !['available_commands_update', 'current_mode_update', 'config_option_update', 'usage_update'].includes(update.sessionUpdate)) {
            // `session/load` replays the history the IDE already has.
            return;
        }
        // #431: outside a replay, the adapter sends the person's message only when it
        // was typed in another client of the session (claude.ai, over Remote Control).
        if (update.sessionUpdate === 'user_message_chunk' && !live.state.historyPending) {
            const text = update.content.type === 'text' ? update.content.text : '';
            live.remoteUser = (live.remoteUser ?? '') + text;
            return;
        }
        if (live.remoteUser !== null && !['available_commands_update', 'current_mode_update', 'config_option_update', 'usage_update'].includes(update.sessionUpdate)) {
            this.flushRemoteUser(live);
        }
        if (update.sessionUpdate === 'config_option_update') {
            live.configRaw = update.configOptions;
        }
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
            this.flushTerminalOutput(live);
        }
        for (const event of mapSessionUpdate(update, ctx)) {
            this.emit(live, event);
        }
    }

    private async onPermission(live: Live, params: RequestPermissionRequest, signal: AbortSignal, ctx: MappingContext): Promise<RequestPermissionResponse> {
        const toolCall = params.toolCall;
        const existing = live.state.items.find((item) => item.kind === 'tool' && item.id === toolCall.toolCallId);
        const card = toolEvent(toolCall, ctx, !existing);
        if (!existing || Object.keys(card).length > 2) {
            this.emit(live, card);
        }
        const toolKind = toolCall.kind ? toolKindOf(toolCall.kind) : existing?.kind === 'tool' ? existing.toolKind : 'other';
        const options: PermissionOptionView[] = params.options.map((option) => ({ id: option.optionId, name: option.name, kind: option.kind }));
        const remembered = this.decisionFor(live.state.agentRef, toolKind);
        if (remembered) {
            const kinds = remembered === 'allow' ? ['allow_always', 'allow_once'] : ['reject_always', 'reject_once'];
            const option = kinds.map((kind) => options.find((candidate) => candidate.kind === kind)).find((candidate) => candidate !== undefined);
            if (option) {
                return { outcome: { outcome: 'selected', optionId: option.id } };
            }
        }
        if (live.cancelRequested || signal.aborted) {
            return { outcome: { outcome: 'cancelled' } };
        }
        const id = randomUUID();
        const title = (typeof toolCall.title === 'string' && toolCall.title) || (existing?.kind === 'tool' ? existing.title : '') || 'The agent asks for permission';
        this.emit(live, { type: 'permission', id, title, options, toolCallId: toolCall.toolCallId });
        return new Promise<RequestPermissionResponse>((resolve) => {
            live.permissions.set(id, { options, toolKind, resolve });
            signal.addEventListener('abort', () => this.settlePermission(live, id, { outcome: { outcome: 'cancelled' } }, 'cancelled'), { once: true });
        });
    }

    private settlePermission(live: Live, id: string, response: RequestPermissionResponse, outcome: string): void {
        const pending = live.permissions.get(id);
        if (!pending) {
            return;
        }
        live.permissions.delete(id);
        this.emit(live, { type: 'permission-resolved', id, outcome });
        pending.resolve(response);
    }

    private cancelPermissions(live: Live): void {
        for (const id of [...live.permissions.keys()]) {
            this.settlePermission(live, id, { outcome: { outcome: 'cancelled' } }, 'cancelled');
        }
    }

    private decisionFor(agentRef: string, toolKind: ToolKind): 'allow' | 'reject' | null {
        return decisionIn(this.options.decisions.get<unknown>(DECISIONS_KEY), agentRef, toolKind);
    }

    private async rememberDecision(agentRef: string, toolKind: ToolKind, decision: 'allow' | 'reject'): Promise<void> {
        // #770: with agents.rememberDecisions off, "always" answers this request only.
        if (this.options.rememberDecisions && !(await this.options.rememberDecisions().catch(() => true))) {
            return;
        }
        await this.options.decisions.update(DECISIONS_KEY, withDecision(this.options.decisions.get<unknown>(DECISIONS_KEY), agentRef, toolKind, decision, new Date()));
        this.broadcast({ kind: 'decisions-changed' });
    }

    /** #770: every remembered "always" answer, newest first, with the agent's name. */
    async listDecisions(): Promise<RememberedDecision[]> {
        return listRememberedDecisions(this.options.decisions.get<unknown>(DECISIONS_KEY), (ref) => this.options.catalog.definition(ref)?.name ?? null);
    }

    /** #770: forgets one remembered answer: that agent asks again for that kind of tool. */
    async revokeDecision(agentRef: unknown, toolKind: unknown): Promise<RememberedDecision[]> {
        const ref = requireString(agentRef, 'agent', 300);
        const kind = requireString(toolKind, 'tool kind', 40);
        const { store, removed } = withoutDecision(this.options.decisions.get<unknown>(DECISIONS_KEY), ref, kind);
        if (removed) {
            await this.options.decisions.update(DECISIONS_KEY, store);
            this.broadcast({ kind: 'decisions-changed' });
        }
        return this.listDecisions();
    }

    /** #770: forgets every remembered answer; answers how many there were. */
    async clearDecisions(): Promise<number> {
        const count = (await this.listDecisions()).length;
        await this.options.decisions.update(DECISIONS_KEY, {});
        if (count > 0) {
            this.broadcast({ kind: 'decisions-changed' });
        }
        return count;
    }

    /** An absolute path the agent named, refused unless it is inside the chat's project (symbolic links followed). */
    private async insideRoot(live: Live, requested: unknown): Promise<string> {
        if (typeof requested !== 'string' || !requested || requested.includes('\0')) {
            throw new Error('Invalid path.');
        }
        const api = this.platform === 'win32' ? path.win32 : path.posix;
        if (!api.isAbsolute(requested)) {
            throw new Error(`Paths must be absolute: ${requested}`);
        }
        const target = api.resolve(requested);
        const root = this.workRoot(live);
        const refuse = (): Error => new Error(`${requested} is outside the ${live.state.worktree ? 'chat\'s worktree' : 'project folder'} ${root}; agents only read and write inside it.`);
        if (!isSameOrInside(root, target, this.platform)) {
            throw refuse();
        }
        // A link inside the project must not lead outside it: check the real path of the nearest existing ancestor.
        let existing = target;
        for (;;) {
            try {
                const real = await fs.promises.realpath(existing);
                const realRoot = await fs.promises.realpath(root).catch(() => root);
                if (!isSameOrInside(realRoot, real, this.platform)) {
                    throw refuse();
                }
                break;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                    throw error;
                }
                const parent = api.dirname(existing);
                if (parent === existing) {
                    break;
                }
                existing = parent;
            }
        }
        return target;
    }

    private async onReadText(live: Live, params: ReadTextFileRequest): Promise<ReadTextFileResponse> {
        const file = await this.insideRoot(live, params.path);
        const stat = await fs.promises.stat(file).catch(() => null);
        if (stat && stat.size > MAX_READ_FILE) {
            throw new Error(`${params.path} is larger than 10 MB.`);
        }
        const text = await this.options.readText(file);
        return { content: sliceLines(text, params.line, params.limit) };
    }

    private async onWriteText(live: Live, params: WriteTextFileRequest): Promise<void> {
        const file = await this.insideRoot(live, params.path);
        if (typeof params.content !== 'string') {
            throw new Error('Invalid content.');
        }
        await this.options.writeText(file, params.content);
    }

    /**
     * The message as the agent gets it (#522, #528): files and selections
     * resolved inside the folder, context mentions (chips, and any typed in the
     * text) resolved and capped, images checked, and a library command
     * expanded with live values. The person's own text is what the transcript keeps.
     */
    private async prepareMessage(live: Live, text: string, input: unknown): Promise<PreparedMessage> {
        const workRoot = this.workRoot(live);
        const parsed = await this.resolveAttachments(workRoot, input);
        if (parsed.images.length && live.state.promptImages === false) {
            throw new Error(`${live.state.agentName} does not accept images.`);
        }
        const roots = { root: live.root, workRoot };
        const requests = [...parsed.contexts];
        const labels = [...parsed.labels];
        for (const mention of findContextMentions(text)) {
            const request: ContextRequest = mention.kind === 'metrics' ? { context: 'metrics', path: mention.argument ?? '' } : { context: mention.kind };
            if (!requests.some((existing) => existing.context === request.context && (existing.path ?? '') === (request.path ?? ''))) {
                requests.push(request);
            }
        }
        const entries = await Promise.all(requests.map((request) => resolveContext(request, roots, this.options.contextSources)));
        for (const entry of entries) {
            if (!labels.includes(entry.label)) {
                labels.push(entry.label);
            }
        }
        let outgoing = text;
        if (text.trimStart().startsWith('/')) {
            const prompts = await this.loadPromptLibrary(live.root).catch((): PromptTemplate[] => []);
            const expanded = await expandLibraryCommand(text, prompts, live.state.commands.map((command) => command.name), roots, this.options.contextSources, parsed.snapshots);
            outgoing = expanded.text;
        }
        // #591: the scene notes follow the context mentions, as one block (the shared core's text, as the extension copies it).
        const notes = parsed.sceneNotes.length ? [{ label: 'scene notes', text: sceneNotesPrompt(parsed.sceneNotes) }] : [];
        return { text: outgoing, resolved: parsed.resolved, labels, contexts: [...fitContextBlocks(entries), ...notes], images: parsed.images, imageViews: parsed.imageViews, pageElements: parsed.pageElements };
    }

    private async resolveAttachments(root: string, input: unknown): Promise<ParsedAttachments> {
        const parsed: ParsedAttachments = { resolved: [], labels: [], contexts: [], images: [], imageViews: [], snapshots: {}, sceneNotes: [], pageElements: [] };
        if (input === undefined || input === null) {
            return parsed;
        }
        if (!Array.isArray(input) || input.length > MAX_ATTACHMENTS) {
            throw new Error(`At most ${MAX_ATTACHMENTS} attachments.`);
        }
        const { resolved, labels, contexts, images, imageViews, snapshots, sceneNotes, pageElements } = parsed;
        for (const raw of input as unknown[]) {
            const attachment = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
            if (attachment?.['kind'] === 'image') {
                const problem = checkPromptImage(attachment['mimeType'], attachment['data']);
                if (problem) {
                    throw new Error(problem === 'size' ? 'An image is larger than 5 MB.' : problem === 'type' ? 'Only PNG, JPEG, WebP and GIF images can be sent.' : 'Invalid image.');
                }
                if (images.length >= MAX_PROMPT_IMAGES) {
                    throw new Error(`At most ${MAX_PROMPT_IMAGES} images per message.`);
                }
                images.push({ mimeType: attachment['mimeType'] as string, data: attachment['data'] as string });
                const rawName = attachment['name'];
                const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 200) : `image ${images.length}`;
                const thumbnail = attachment['thumbnail'];
                imageViews.push({ name, ...(isImageThumbnail(thumbnail) ? { thumbnail } : {}) });
                continue;
            }
            if (attachment?.['kind'] === 'scene-note') {
                // #591: the node's path is workspace-relative, checked again here like a file's.
                const note = toSceneNoteInput(attachment['note']);
                const api = this.platform === 'win32' ? path.win32 : path.posix;
                if (!note || api.isAbsolute(note.path) || !isSameOrInside(root, api.resolve(root, note.path), this.platform) || sceneNotes.length >= SCENE_NOTE_MAX_NOTES) {
                    throw new Error('Invalid scene note.');
                }
                sceneNotes.push(note);
                labels.push(sceneNoteLabel(note));
                continue;
            }
            if (attachment?.['kind'] === 'page-element') {
                // #949: checked again here (a local page, a sane selector and box); a bad screenshot is refused like any image.
                const element = toPageElementInput(attachment['element']);
                if (!element || pageElements.length >= PAGE_ELEMENT_MAX_ELEMENTS) {
                    throw new Error('Invalid page element.');
                }
                const shot = attachment['screenshot'] as Record<string, unknown> | undefined;
                if (shot !== undefined && (typeof shot !== 'object' || shot === null || checkPromptImage(shot['mimeType'], shot['data']) !== null)) {
                    throw new Error('Invalid page element screenshot.');
                }
                pageElements.push({ element, ...(shot ? { screenshot: { mimeType: shot['mimeType'] as string, data: shot['data'] as string } } : {}) });
                labels.push(pageElementLabel(element));
                continue;
            }
            if (attachment?.['kind'] === 'context') {
                const context = attachment['context'];
                const snapshot = attachment['text'];
                if (!isContextMentionKind(context) || (snapshot !== undefined && (typeof snapshot !== 'string' || snapshot.length > MAX_PROMPT_LENGTH))) {
                    throw new Error('Invalid context attachment.');
                }
                if (attachment['inline'] === true) {
                    if (context === 'problems' && typeof snapshot === 'string') {
                        snapshots.problems = snapshot;
                    }
                    continue;
                }
                if (context === 'metrics') {
                    const file = typeof attachment['path'] === 'string' ? normalizeMentionPath(attachment['path']) : '';
                    if (!file || file.length > 4096 || file.split('/').includes('..')) {
                        throw new Error('Invalid context attachment.');
                    }
                    contexts.push({ context, path: file });
                } else {
                    contexts.push({ context, ...(typeof snapshot === 'string' ? { text: snapshot } : {}) });
                }
                continue;
            }
            const kind = attachment?.['kind'];
            const relative = attachment?.['path'];
            if (!attachment || (kind !== 'file' && kind !== 'selection') || typeof relative !== 'string' || !relative || relative.length > 4096) {
                throw new Error('Invalid attachment.');
            }
            const api = this.platform === 'win32' ? path.win32 : path.posix;
            const absolutePath = api.resolve(root, relative);
            if (!isSameOrInside(root, absolutePath, this.platform)) {
                throw new Error(`${relative} is outside the project folder.`);
            }
            const lineOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined);
            const startLine = lineOf(attachment['startLine']);
            const endLine = lineOf(attachment['endLine']);
            const inline = attachment['inline'] === true;
            if (kind === 'selection') {
                const selected = attachment['text'];
                if (typeof selected !== 'string' || selected.length > MAX_PROMPT_LENGTH) {
                    throw new Error('A selection needs its text.');
                }
                if (inline) {
                    const lines = startLine !== undefined ? ` (lines ${startLine}-${endLine ?? startLine})` : '';
                    snapshots.selection = `${relative}${lines}:\n\`\`\`\n${selected}\n\`\`\``;
                    continue;
                }
                labels.push(attachmentLabel({ kind, path: relative, ...(startLine !== undefined ? { startLine } : {}), ...(endLine !== undefined ? { endLine } : {}) }));
                resolved.push({ kind: 'selection', absolutePath, relativePath: relative, text: selected, ...(startLine !== undefined ? { startLine } : {}), ...(endLine !== undefined ? { endLine } : {}) });
                continue;
            }
            let text: string | null = null;
            const stat = await fs.promises.stat(absolutePath).catch(() => null);
            if (stat?.isFile() && stat.size <= MAX_EMBEDDED_FILE) {
                text = await this.options.readText(absolutePath).catch(() => null);
            }
            if (inline) {
                snapshots.file = text === null ? `${relative} (could not be read, or larger than 256 KB)` : `${relative}:\n\`\`\`\n${text}\n\`\`\``;
                continue;
            }
            labels.push(attachmentLabel({ kind, path: relative }));
            resolved.push({ kind: 'file', absolutePath, relativePath: relative, text });
        }
        return parsed;
    }

    private queueTerminalOutput(live: Live, terminalId: string, chunk: string, exitCode: number | null | undefined, truncated: boolean): void {
        const buffered = live.terminalBuffer.get(terminalId) ?? { output: '', truncated: false };
        buffered.output += chunk;
        buffered.truncated ||= truncated;
        if (exitCode !== undefined) {
            buffered.exitCode = exitCode;
        }
        live.terminalBuffer.set(terminalId, buffered);
        if (exitCode !== undefined) {
            this.flushTerminalOutput(live);
            return;
        }
        live.terminalTimer ??= setTimeout(() => this.flushTerminalOutput(live), TERMINAL_FLUSH_MS);
    }

    private flushTerminalOutput(live: Live): void {
        if (live.terminalTimer) {
            clearTimeout(live.terminalTimer);
            live.terminalTimer = null;
        }
        for (const [terminalId, buffered] of live.terminalBuffer) {
            this.emit(live, {
                type: 'terminal-output',
                terminalId,
                output: buffered.output,
                ...(buffered.exitCode !== undefined ? { exitCode: buffered.exitCode } : {}),
                ...(buffered.truncated ? { truncated: true } : {}),
            });
        }
        live.terminalBuffer.clear();
    }

    /** Runs an optional hook of another feature; its failure is logged and never fails the chat. */
    private async hook<T>(name: string, run: () => T | Promise<T> | undefined): Promise<T | null> {
        try {
            return (await run()) ?? null;
        } catch (error) {
            this.options.log?.(`The ${name} hook failed: ${errorMessage(error)}`);
            return null;
        }
    }

    private async reportPendingChanges(live: Live, turnId: string): Promise<void> {
        const count = await this.hook('afterTurn', () => this.options.afterTurn?.(live.state.id, this.workRoot(live), turnId));
        this.setPendingCount(live, count);
    }

    private setPendingCount(live: Live, count: number | null): void {
        if (typeof count === 'number' && Number.isInteger(count) && count >= 0 && count !== live.state.pendingChanges) {
            this.emit(live, { type: 'pending-changes', count });
        }
    }

    /** The review calls: the window must have the chat's folder open, and the review must exist. */
    private async reviewOf(window: WindowPort, sessionId: unknown, mutating: boolean): Promise<{ live: Live; review: ChangeReview }> {
        this.remember(window);
        const live = await this.open(window, sessionId);
        this.assertContinuable(live, window);
        const review = this.options.review;
        if (!review) {
            throw new Error('Checkpoints are not available here.');
        }
        if (mutating && live.turnActive) {
            throw new Error('The agent is still working. Stop it or wait for it to finish, then try again.');
        }
        return { live, review };
    }

    /** Refreshes the chat's pending count after a review action and returns the list. */
    private async refreshChanges(live: Live, review: ChangeReview): Promise<ChatChanges> {
        const changes = await review.pending(live.state.id, this.workRoot(live));
        if (changes.disabledReason === null) {
            this.setPendingCount(live, changes.files.length);
        }
        return changes;
    }

    private reportFailure(live: Live, error: unknown): void {
        if (isAuthRequiredError(error)) {
            this.markNeedsLogin(live);
            this.emit(live, { type: 'notice', id: randomUUID(), level: 'error', text: `${live.state.agentName} needs you to sign in. Use one of its sign-in buttons in the Agents section of the Chats view, then send the message again.` });
            return;
        }
        this.emit(live, { type: 'notice', id: randomUUID(), level: 'error', text: errorMessage(error) });
    }

    /** A chat's agent could not start in the background (no turn was running). */
    private reportStartFailure(live: Live, error: unknown): void {
        if (!this.live.has(live.state.id)) {
            return;
        }
        this.reportFailure(live, error);
    }

    private markNeedsLogin(live: Live): void {
        const agentRef = live.state.agentRef;
        const state = this.options.catalog.state(agentRef);
        if (state?.availability !== 'needs-login') {
            this.options.catalog.setState(agentRef, { availability: 'needs-login', detail: 'Log in to use this agent.' });
            this.broadcast({ kind: 'agents-changed' });
        }
    }

    /** Stops the chat's agent; resolves once the commands it ran are gone. */
    private stopAgent(live: Live): Promise<void> {
        this.cancelPermissions(live);
        if (live.reconnect.timer) {
            clearTimeout(live.reconnect.timer);
            live.reconnect.timer = null;
        }
        const agent = live.agent;
        live.agent = null;
        live.remoteUser = null;
        if (agent) {
            this.endRemoteControl(live);
            this.resetSubagents(live);
        }
        agent?.connection.close();
        const commands = agent?.terminals.disposeAll() ?? Promise.resolve();
        if (live.terminalTimer) {
            clearTimeout(live.terminalTimer);
            live.terminalTimer = null;
        }
        live.terminalBuffer.clear();
        return commands;
    }
}

/** #297: `auth/status` when the agent advertises it; unknown otherwise or on any failure. */
async function readAuthStatus(connection: AcpConnection, init: InitializeResponse, timeout: number): Promise<{ readonly state: 'authenticated' | 'unauthenticated' | 'unknown'; readonly account?: string }> {
    const capabilities = init.agentCapabilities as { readonly auth?: { readonly status?: unknown } } | undefined;
    if (!capabilities?.auth?.status) {
        return { state: 'unknown' };
    }
    // The first answer may be `unknown` while the agent still reads its login:
    // Codex answers at once and reads in the background, and Claude Code's read
    // of `claude auth status` can outlast its own 5 s bound on a cold start.
    // Asking again starts a new read, so ask a few times before giving up.
    const until = Date.now() + Math.min(timeout, 20_000);
    let status: { readonly state: 'authenticated' | 'unauthenticated' | 'unknown'; readonly account?: string } = { state: 'unknown' };
    for (let attempt = 0; attempt < AUTH_STATUS_ATTEMPTS; attempt += 1) {
        const left = until - Date.now();
        if (left <= 0) {
            break;
        }
        try {
            status = await withTimeout(connection.authStatus(), left, 'The agent did not say whether it is signed in.');
        } catch {
            return { state: 'unknown' };
        }
        if (status.state !== 'unknown') {
            return status;
        }
        await new Promise((resolve) => setTimeout(resolve, AUTH_STATUS_RETRY_MS));
    }
    return status;
}
