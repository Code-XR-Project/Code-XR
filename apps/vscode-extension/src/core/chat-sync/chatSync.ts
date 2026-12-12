/**
 * #953: two-way chat sync between Code-XR (the IDE and the VS Code extension)
 * and the agents' own tools (Claude Code, Codex, ...), opt-in per tool.
 *
 * The rules both hosts share:
 *
 * - Each tool's own session store is the source of truth. A host never keeps
 *   its own copy of a synced conversation's contents and never writes into
 *   another tool's files. The IDE asks the agent itself (ACP `session/list`
 *   and `session/load`) for the list and the contents; the VS Code extension,
 *   which hosts no agent, reads the transcripts with the Agent Flow readers.
 * - Change detection looks at timestamps only (`storeSignature`): when the
 *   store moved, the host asks the agent again.
 * - A tool's updated time also moves when the host itself wrote to the
 *   session (a turn, a reload, the agent closing), so `planChatSync` only
 *   calls a change "external" when it is newer than the host's own writes.
 *
 * Verdicts per tool are documented in docs/agents/chat-sync.md, measured on
 * the real agents on 12 December 2026.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { encodeClaudeProjectDir } from '../agent-flow/claudeCodeTranscript';
import { discoverClaudeCodeSessions, discoverCodexSessions, isWithinRoot, type AgentTraceSource, type DiscoveryOptions } from '../agent-flow/agentTraceSources';

/** The tools Code-XR knows how to sync with (the IDE's preset agents). */
export const CHAT_SYNC_TOOL_IDS = ['claude', 'codex', 'gemini'] as const;
export type ChatSyncToolId = (typeof CHAT_SYNC_TOOL_IDS)[number];

/**
 * - `two-way`: the agent lists its chats over ACP and reopens them; chats
 *   started in Code-XR are the tool's own sessions.
 * - `one-way`: chats started in Code-XR are the tool's own sessions (and show
 *   in the tool), but the agent cannot list the tool's chats to Code-XR.
 * - `not-possible`: neither.
 */
export type ChatSyncVerdict = 'two-way' | 'one-way' | 'not-possible';

export interface ChatSyncTool {
    readonly id: ChatSyncToolId;
    /** The tool's own name, as the person knows it ("Updated in Claude Code"). */
    readonly name: string;
    readonly verdict: ChatSyncVerdict;
    /** Why, in one sentence (shown where sync cannot be turned on). */
    readonly why: string;
    /** The tool's CLI that continues a session, when it has one with a resume-by-id. */
    readonly resumeBin: string | null;
}

export const CHAT_SYNC_TOOLS: Readonly<Record<ChatSyncToolId, ChatSyncTool>> = {
    claude: {
        id: 'claude',
        name: 'Claude Code',
        verdict: 'two-way',
        why: 'Claude Code keeps every session in ~/.claude/projects; its ACP adapter lists and reopens them, and chats started here open with claude --resume.',
        resumeBin: 'claude',
    },
    codex: {
        id: 'codex',
        name: 'Codex',
        verdict: 'two-way',
        why: 'Codex keeps its sessions in ~/.codex; its ACP adapter lists and reopens them once signed in, and chats started here open with codex resume.',
        resumeBin: 'codex',
    },
    gemini: {
        id: 'gemini',
        name: 'Gemini CLI',
        verdict: 'one-way',
        why: 'Gemini CLI saves chats started here in ~/.gemini/tmp (gemini --resume opens them), but its ACP mode cannot list its own chats, so chats started in Gemini CLI cannot appear here.',
        resumeBin: 'gemini',
    },
};

export function isChatSyncTool(id: unknown): id is ChatSyncToolId {
    return typeof id === 'string' && (CHAT_SYNC_TOOL_IDS as readonly string[]).includes(id);
}

/** The setting both hosts use: `agents.chatSync.<tool>` (the extension prefixes it with `codexr.`). Off by default. */
export const CHAT_SYNC_SETTING_PREFIX = 'agents.chatSync.';

export function chatSyncSettingKey(tool: ChatSyncToolId): string {
    return `${CHAT_SYNC_SETTING_PREFIX}${tool}`;
}

/** Whether sync can be turned on for the tool at all. */
export function canSync(tool: ChatSyncToolId): boolean {
    return CHAT_SYNC_TOOLS[tool].verdict === 'two-way';
}

/** Whether an agent's `initialize` answer allows sync: it lists its sessions and reopens them. */
export function agentSupportsSync(agentCapabilities: unknown): boolean {
    if (!agentCapabilities || typeof agentCapabilities !== 'object') {
        return false;
    }
    const caps = agentCapabilities as { readonly loadSession?: unknown; readonly sessionCapabilities?: { readonly list?: unknown } | null };
    return caps.loadSession === true && !!caps.sessionCapabilities?.list && typeof caps.sessionCapabilities.list === 'object';
}

/** A session id a command line may carry: letters, digits, `-`, `_`, `.`; never starting with `-`. */
const SESSION_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/;

export function isToolSessionId(id: unknown): id is string {
    return typeof id === 'string' && SESSION_ID.test(id);
}

export interface ContinueCommand {
    readonly bin: string;
    readonly args: readonly string[];
    /** The command to show or copy. */
    readonly line: string;
}

/** The tool's own command that continues a session ("Continue in <tool>"), or null when it has none. */
export function continueCommand(tool: ChatSyncToolId, sessionId: string): ContinueCommand | null {
    if (!isToolSessionId(sessionId)) {
        return null;
    }
    let args: string[];
    switch (tool) {
        case 'claude':
            args = ['--resume', sessionId];
            break;
        case 'codex':
            args = ['resume', sessionId];
            break;
        case 'gemini':
            // Its ACP session id is the session's UUID, which `gemini --resume <uuid>` takes.
            args = ['--resume', sessionId];
            break;
        default:
            return null;
    }
    const bin = CHAT_SYNC_TOOLS[tool].resumeBin ?? tool;
    return { bin, args, line: [bin, ...args].join(' ') };
}

// ---- Where each tool keeps its sessions (timestamps only) ------------------

export interface StoreLocationOptions {
    readonly home?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
}

function homeOf(options: StoreLocationOptions): string {
    return options.home ?? os.homedir();
}

/** Claude Code's projects folder (`$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`). */
export function claudeProjectsDir(options: StoreLocationOptions = {}): string {
    const env = options.env ?? process.env;
    return path.join(env.CLAUDE_CONFIG_DIR || path.join(homeOf(options), '.claude'), 'projects');
}

/** Codex's home (`$CODEX_HOME`, else `~/.codex`). */
export function codexHomeDir(options: StoreLocationOptions = {}): string {
    const env = options.env ?? process.env;
    return env.CODEX_HOME || path.join(homeOf(options), '.codex');
}

/** The folders whose timestamps tell that the tool's sessions of `root` may have changed. */
export function sessionStoreDirs(tool: ChatSyncToolId, root: string, options: StoreLocationOptions = {}): string[] {
    switch (tool) {
        case 'claude': {
            const projects = claudeProjectsDir(options);
            const encoded = encodeClaudeProjectDir(path.resolve(root));
            let names: string[] = [];
            try {
                names = fs.readdirSync(projects).filter((name) => name === encoded || name.startsWith(`${encoded}-`));
            } catch {
                names = [];
            }
            return [projects, ...names.map((name) => path.join(projects, name))];
        }
        case 'codex': {
            const home = codexHomeDir(options);
            return [home, ...newestDayDirs(path.join(home, 'sessions'), 2)];
        }
        case 'gemini':
            return [path.join(homeOf(options), '.gemini', 'tmp')];
    }
}

function numericChildren(dir: string): string[] {
    try {
        return fs.readdirSync(dir).filter((name) => /^\d+$/.test(name)).sort().reverse().map((name) => path.join(dir, name));
    } catch {
        return [];
    }
}

/** The newest `count` YYYY/MM/DD folders of a Codex sessions tree. */
function newestDayDirs(sessions: string, count: number): string[] {
    const days: string[] = [];
    for (const year of numericChildren(sessions)) {
        for (const month of numericChildren(year)) {
            for (const day of numericChildren(month)) {
                days.push(day);
                if (days.length >= count) {
                    return days;
                }
            }
        }
    }
    return days;
}

/**
 * A number that changes when anything in the tool's store for `root` changes:
 * the newest modification time (and the count) of the files in its folders.
 * Reads names and timestamps only, never contents.
 */
export function storeSignature(tool: ChatSyncToolId, root: string, options: StoreLocationOptions = {}): string {
    let newest = 0;
    let count = 0;
    for (const dir of sessionStoreDirs(tool, root, options)) {
        let names: string[];
        try {
            names = fs.readdirSync(dir);
        } catch {
            continue;
        }
        for (const name of names) {
            // Codex's own home: only its session index counts, not its logs.
            if (tool === 'codex' && dir === codexHomeDir(options) && !/^state_\d+\.sqlite/.test(name)) {
                continue;
            }
            try {
                const stat = fs.statSync(path.join(dir, name));
                if (stat.isFile()) {
                    count += 1;
                    newest = Math.max(newest, stat.mtimeMs);
                }
            } catch {
                // Gone between the listing and the stat.
            }
        }
    }
    return `${count}:${Math.floor(newest)}`;
}

// ---- Deciding what changed --------------------------------------------------

/** One session as the agent lists it (ACP `SessionInfo`). */
export interface ListedToolSession {
    readonly sessionId: string;
    readonly cwd?: string | null;
    readonly title?: string | null;
    readonly updatedAt?: string | null;
}

/** A chat of the host that rests on a session of the tool. */
export interface SyncedChatState {
    readonly agentSessionId: string;
    /** The tool's updated time the host has already accounted for (ISO), or null when never synced. */
    readonly baseline: string | null;
    /** Until when (ms) the tool's updated time may move because of the host itself (its turn, reload, or agent exit). */
    readonly ownWriteUntil: number;
    /** A turn is running in the host now. */
    readonly turnActive: boolean;
    /** The host's agent process holds the session open now. */
    readonly connected: boolean;
}

export interface ChatSyncPlan {
    /** Sessions of the folder the host does not show yet. */
    readonly add: readonly ListedToolSession[];
    /** The host's own writes: the new baseline, nothing to show. */
    readonly adopt: readonly { readonly agentSessionId: string; readonly updatedAt: string }[];
    /**
     * Written by the tool since the baseline. `conflict`: the host also holds
     * the session open, so two processes write it: warn, do not overwrite.
     */
    readonly updated: readonly { readonly agentSessionId: string; readonly updatedAt: string; readonly conflict: boolean }[];
}

export interface PlanOptions {
    /** Sessions removed from the host's list: never added back. */
    readonly dismissed?: ReadonlySet<string>;
    readonly isInside?: (root: string, candidate: string) => boolean;
}

function time(iso: string | null | undefined): number {
    const value = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
    return Number.isFinite(value) ? value : Number.NaN;
}

type ChangeKind = 'none' | 'adopt' | 'updated';

/** What one listed session of a known chat means: nothing new, the host's own write, or the tool's. */
function classifyChange(chat: SyncedChatState, updatedAt: string | null | undefined): { kind: ChangeKind; at: number } {
    const at = time(updatedAt);
    const baseline = time(chat.baseline);
    if (!Number.isFinite(at) || (Number.isFinite(baseline) && at <= baseline) || (chat.turnActive && chat.connected)) {
        // Unknown, not newer, or the host's own turn is writing (nothing can be told apart until it ends).
        return { kind: 'none', at };
    }
    return { kind: !Number.isFinite(baseline) || at <= chat.ownWriteUntil ? 'adopt' : 'updated', at };
}

/** Only valid ids, once, and the chats of this folder: an agent may ignore the cwd filter. */
function takesSession(root: string, session: ListedToolSession, seen: Set<string>, inside: (root: string, path: string) => boolean): boolean {
    const outside = typeof session.cwd === 'string' && session.cwd !== '' && !inside(root, session.cwd);
    if (!isToolSessionId(session.sessionId) || seen.has(session.sessionId) || outside) {
        return false;
    }
    seen.add(session.sessionId);
    return true;
}

/**
 * What a sync pass does with the agent's list for `root`: which sessions to
 * add, which changes were the host's own, and which were made in the tool.
 */
export function planChatSync(root: string, chats: readonly SyncedChatState[], listed: readonly ListedToolSession[], options: PlanOptions = {}): ChatSyncPlan {
    const inside = options.isInside ?? isWithinRoot;
    const byId = new Map(chats.map((chat) => [chat.agentSessionId, chat]));
    const add: ListedToolSession[] = [];
    const adopt: { agentSessionId: string; updatedAt: string }[] = [];
    const updated: { agentSessionId: string; updatedAt: string; conflict: boolean }[] = [];
    const seen = new Set<string>();
    for (const session of listed) {
        if (!takesSession(root, session, seen, inside)) {
            continue;
        }
        const chat = byId.get(session.sessionId);
        if (!chat) {
            if (!options.dismissed?.has(session.sessionId)) {
                add.push(session);
            }
            continue;
        }
        const change = classifyChange(chat, session.updatedAt);
        const updatedAt = change.kind === 'none' ? '' : new Date(change.at).toISOString();
        if (change.kind === 'adopt') {
            adopt.push({ agentSessionId: chat.agentSessionId, updatedAt });
        } else if (change.kind === 'updated') {
            updated.push({ agentSessionId: chat.agentSessionId, updatedAt, conflict: chat.connected });
        }
    }
    return { add, adopt, updated };
}

/** How long after the host's own write (agent exit, reload) the tool's time may still move. */
export const OWN_WRITE_GRACE_MS = 15_000;

// ---- The VS Code extension's view (it hosts no agent) -----------------------

export interface ToolChat {
    readonly tool: ChatSyncToolId;
    readonly toolName: string;
    readonly sessionId: string;
    readonly title: string;
    /** ms since the epoch. */
    readonly updatedAt: number;
    /** Written in the last few minutes (probably running in the tool). */
    readonly live: boolean;
    /** The Agent Flow source id, for "Show in Agent Flow". */
    readonly sourceId: string;
}

/** The tool's session id behind an Agent Flow transcript source (`claude-code:<id>`, `codex:rollout-<date>-<id>`). */
export function sessionIdOfSource(sourceId: string): string | null {
    const colon = sourceId.indexOf(':');
    const name = colon >= 0 ? sourceId.slice(colon + 1) : sourceId;
    if (sourceId.startsWith('codex:')) {
        const match = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(name);
        return match ? (match[1] ?? null) : null;
    }
    return isToolSessionId(name) ? name : null;
}

/**
 * The chats of the synced tools for a workspace folder, newest first, read
 * with the Agent Flow readers (timestamps, the cwd and the first prompt).
 */
export function listToolChats(root: string, tools: readonly ChatSyncToolId[], options: DiscoveryOptions = {}): ToolChat[] {
    const sources: { tool: ChatSyncToolId; source: AgentTraceSource }[] = [];
    if (tools.includes('claude')) {
        sources.push(...discoverClaudeCodeSessions(root, options).map((source) => ({ tool: 'claude' as const, source })));
    }
    if (tools.includes('codex')) {
        sources.push(...discoverCodexSessions(root, options).map((source) => ({ tool: 'codex' as const, source })));
    }
    const chats: ToolChat[] = [];
    for (const { tool, source } of sources) {
        const sessionId = sessionIdOfSource(source.id);
        if (!sessionId) {
            continue;
        }
        chats.push({ tool, toolName: CHAT_SYNC_TOOLS[tool].name, sessionId, title: source.label(), updatedAt: source.updatedAt(), live: source.isLive(), sourceId: source.id });
    }
    return chats.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The folder where the tool keeps its sessions, as the consent names it. */
export function chatSyncStoreFolder(tool: ChatSyncToolId, options: StoreLocationOptions = {}): string {
    return tool === 'claude' ? claudeProjectsDir(options) : tool === 'codex' ? path.join(codexHomeDir(options), 'sessions') : path.join(homeOf(options), '.gemini', 'tmp');
}

/** What every host says when sync is turned on for a tool (English; the IDE words it from its own catalogue). */
export function chatSyncConsent(tool: ChatSyncToolId, options: StoreLocationOptions = {}): string {
    const where = chatSyncStoreFolder(tool, options);
    const name = CHAT_SYNC_TOOLS[tool].name;
    return `Chats of this folder that you start in ${name} appear in the chats list on their own, and chats you start here appear in ${name}. ${name} stays the source of truth: its sessions stay in ${where}, Code-XR only watches that folder's timestamps and asks ${name} itself for the conversations. Removing a chat from Code-XR's list never deletes it in ${name}.`;
}
