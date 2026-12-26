import type { InitializeResponse, RequestPermissionResponse, SessionConfigOption } from '@agentclientprotocol/sdk';
import type { AgentSessionMessage, AgentSessionState, ContextMcpServerView, RemoteControlView, SessionEvent, PermissionOptionView, SessionWorktree, ToolKind } from '../../shared/agentSession.ts';
import type { StoredCursor } from '../../shared/sessionFork.ts';
import type { AcpClientHandlers, AcpConnection, AgentLaunch } from './acpConnection.ts';
import type { WindowPort } from './agentSessionPorts.ts';
import type { AgentTerminals } from './agentTerminals.ts';

/** An open chat in the main process: its state, its agent process, and what waits in between. */

export interface PendingPermission {
    readonly options: readonly PermissionOptionView[];
    readonly toolKind: ToolKind;
    readonly resolve: (response: RequestPermissionResponse) => void;
}

export interface AgentRuntime {
    readonly connection: AcpConnection;
    readonly sessionId: string;
    readonly init: InitializeResponse;
    readonly terminals: AgentTerminals;
}

export interface Live {
    state: AgentSessionState;
    /** #1096: the next close of the agent was asked for (a stop of a hung turn): no reconnection. */
    closeRequested: boolean;
    /** #1096: automatic reconnection after an unexpected stop. */
    readonly reconnect: { attempts: number; timer: ReturnType<typeof setTimeout> | null; connectedAt: number };
    readonly root: string;
    ownerId: number | null;
    agent: AgentRuntime | null;
    starting: Promise<AgentRuntime> | null;
    /** The connection of the agent that is starting: closing it is what stops the start. */
    connecting: AcpConnection | null;
    /** Counts `stopAgent` calls, so a start knows that it was stopped meanwhile. */
    stops: number;
    /** Ends a turn's wait for its starting agent (the person pressed Stop). */
    cancelStart: (() => void) | null;
    turnActive: boolean;
    /** What is left of a turn that its window already shows as ended (its files are being compared); an action that needs a quiet chat waits for it. */
    ending: Promise<void> | null;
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
export interface SideQuestion {
    readonly id: string;
    readonly forkSessionId: string;
    readonly agent: AgentRuntime;
    /** The window that asked: it alone hears the answer. */
    readonly windowId: number;
    cancelled: boolean;
}

/** What the parts of the chat service (worktrees, review) ask the service that owns the chats. */
export interface ChatHost {
    /** The chat for a call of a window, loaded from disk when it is not open yet. */
    open(window: WindowPort, sessionId: unknown): Promise<Live>;
    /** Refuses a window that does not have the chat's folder open, and a chat whose worktree is gone. */
    assertContinuable(live: Live, window: WindowPort): void;
    /** The folder the chat's agent works in: its worktree, or the project. */
    workRoot(live: Live): string;
    /** An absolute path the agent named, refused unless it is inside the chat's project. */
    insideRoot(live: Live, requested: unknown): Promise<string>;
    /** How many changed files await review, told to the windows when it moved. */
    setPendingCount(live: Live, count: number | null): void;
    /** Applies an event to the chat, stores it and tells its windows. */
    emit(live: Live, event: SessionEvent): void;
    /** The chat's agent, started when it is not running. */
    ensureAgent(live: Live, window: WindowPort): Promise<AgentRuntime>;
    /** An open chat, or undefined. */
    liveChat(sessionId: string): Live | undefined;
    /** Opens a chat in the service. */
    track(state: AgentSessionState, root: string, ownerId: number | null): Live;
    /** Tells the chat that its agent could not start in the background. */
    reportStartFailure(live: Live, error: unknown): void;
    /** Starts an agent process (refused when agents may not start). */
    connectAgent(launch: AgentLaunch, cwd: string, handlers: AcpClientHandlers): AcpConnection;
    /** Tells every window. */
    broadcast(message: AgentSessionMessage): void;
    /** The list of chats of every window refreshes. */
    sessionsChanged(): void;
    /** Stops the chat's agent; resolves once the commands it ran are gone. */
    stopAgent(live: Live): Promise<void>;
    /** The chat's worktree is gone: the chat stays, read-only. */
    worktreeRemoved(live: Live, worktree: SessionWorktree): Promise<void>;
}
