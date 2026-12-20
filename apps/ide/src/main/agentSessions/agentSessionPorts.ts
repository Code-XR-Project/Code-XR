import type { FetchFn } from '@codexr/local-models/discovery.ts';
import type { McpServer } from '@agentclientprotocol/sdk';
import type { AgentSessionMessage, AgentSessionState, ChatChanges, LoginTerminal, SessionEvent } from '../../shared/agentSession.ts';
import type { FileSetMetricsRunner } from '@codexr/core/metrics/fileVersionMeasure';
import type { GitRunner } from '../git/gitRunner.ts';
import type { AcpConnection} from './acpConnection.ts';
import { type AcpClientHandlers, type AgentLaunch } from './acpConnection.ts';
import type { AgentCatalog } from './agentCatalog.ts';
import type { PromptTemplate } from '@codexr/core/agent-prompts/promptLibrary';
import type { ContextSources } from './promptContext.ts';
import type { AutoRemoteControlMode } from '@codexr/core/claude-sessions/claudeSessionContinuity';
import type { ChatSyncToolId } from '@codexr/core/chat-sync/chatSync';
import type { LinkAppId } from '@codexr/core/chat-sync/openTargets';
import type { AgentInstaller } from './agentInstaller.ts';
import type { AgentProcessRegistry } from './agentTerminals.ts';
import type { SessionStore } from './sessionStore.ts';

/** What the agent chats need from the IDE: their windows, and everything `AgentSessionService` is given. */

/** #824: the agent a chat's MCP servers are being built for, as its `initialize` answer described it. */
export interface AgentMcpContext {
    readonly agentRef: string;
    /** `agentCapabilities` from `initialize` (`mcpCapabilities.http` / `.sse`). */
    readonly agentCapabilities: unknown;
}

/** The window side of a chat: where its events go. `id` is the webContents id. */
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
     * Runs an agent's login program (#297: directly, no shell) in a new terminal
     * of the window (terminal login methods): resolves once it runs, with a
     * promise of its exit code.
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
    /**
     * #456: whether Claude Code chats start with Remote Control (the
     * `agents.claude.remoteControl` setting). #986: `ask` is answered the
     * first time a chat is opened on claude.ai, never when a chat starts.
     * Absent, chats start without it.
     */
    readonly claudeRemoteControl?: {
        mode(): Promise<AutoRemoteControlMode>;
        remember(mode: 'always' | 'never'): Promise<void>;
    };
    /**
     * Agent Flow (#319, AG7): sees every event of every chat (the XR scene's
     * live trace sources) and opens a chat on the table. Absent, "Watch in XR"
     * refuses.
     */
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
