/**
 * Where agent sessions come from, for one analysed folder:
 *
 * - **Live sources** a host registers (the Code-XR IDE registers one per ACP
 *   chat and pushes its events as they happen);
 * - **Claude Code transcripts** in `~/.claude/projects/<encoded cwd>/*.jsonl`;
 * - **Codex rollouts** in `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`.
 *
 * Transcript sources are followed by polling the file size and parsing only
 * the appended bytes, so a session running in a terminal next to the scene
 * moves the scene as it works. Plain Node (fs, os, path): no vscode, no
 * Electron, shared by both hosts. Reads only the local user's own agent
 * history and never sends it anywhere.
 */
import * as fs from 'fs';
import * as path from 'path';
import { isSameOrInside } from '../common/containment';
import type { AgentTraceEvent, AgentTraceSourceKind, AgentTraceSourceSummary, AgentWaiting } from './agentFlowModels';
import { ClaudeCodeTranscriptParser } from './claudeCodeTranscript';
import { claudeCodeSessionRunning, claudeCodeSessionWaiting } from './claudeCodeSessionRegistry';
import { ClaudeChatReader, CodexChatReader, type AgentChatMessage } from './chatMessages';
import { CodexRolloutParser } from './codexRollout';
import { JsonlTail, append, type LineReader } from './jsonlTail';
import { claudeCodeTranscriptFile, claudeConfigDir, claudeProjectFolders, codexHomeDir, isChatOfRoot, newestCodexDays } from './sessionStores';
import { CLAUDE_PEEK_BYTES, peekOwnTranscript, peekTranscript } from './transcriptPeek';

/** A session that can be opened and followed. */
export interface AgentTraceSource {
    readonly id: string;
    readonly kind: AgentTraceSourceKind;
    readonly agent: string;
    label(): string;
    updatedAt(): number;
    /** True while the session can still grow (a running chat, a transcript written recently). */
    isLive(): boolean;
    /** What it has stopped for until the person acts, when the agent says it outside the session (Claude Code); null while it works. */
    waiting?(): AgentWaiting | null;
    /**
     * Starts delivering events: everything so far (a very long session in
     * several parts), then appended ones. `onReset` says that the session was
     * written again: what was delivered no longer counts, and the new events
     * follow. Returns the stop function.
     */
    follow(onEvents: (events: AgentTraceEvent[]) => void, onReset?: () => void): () => void;
    /** The same for the conversation (#1224): its newest messages, then each new one. Absent where the host shows the chat itself. */
    followMessages?(onMessages: (messages: AgentChatMessage[]) => void): () => void;
    /**
     * The agent's own id for this session, when it is known (an IDE chat
     * running Claude Code over ACP has the id of the transcript Claude Code
     * writes). A transcript with that id is the same session: the listing
     * shows the live source only.
     */
    agentSessionId?(): string | null;
}

/**
 * Without a better signal, a transcript written in the last few minutes is
 * treated as a running session. Claude Code sessions ask Claude Code's process
 * registry first (claudeCodeSessionRegistry.ts): an ended chat is not live
 * even if it was written a minute ago, and an idle one stays live.
 */
export const LIVE_WINDOW_MS = 3 * 60 * 1000;
const POLL_MS = 900;
const MAX_LIST = 25;
const CLAUDE_CODE = 'claude-code:';
/** Codex keeps the chats of every project together: how many are asked which one they are of. */
const MAX_CODEX_CANDIDATES = 1000;
/** How much of a transcript's end is read for the chat panel, which keeps only the newest messages. */
const CHAT_TAIL_BYTES = 2 * 1024 * 1024;

// ---- Live sources registered by a host ------------------------------------

type Listener = () => void;
const liveSources = new Map<string, { root: string; source: AgentTraceSource }>();
const listeners = new Set<Listener>();

function sameRoot(a: string, b: string): boolean {
    const norm = (value: string) => {
        const resolved = path.resolve(value).replace(/[\\/]+$/, '');
        return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
    };
    return norm(a) === norm(b);
}

/** Registers a live source for a root; returns the unregister function. */
export function registerLiveAgentTraceSource(root: string, source: AgentTraceSource): () => void {
    liveSources.set(source.id, { root, source });
    listeners.forEach((listener) => listener());
    return () => {
        if (liveSources.get(source.id)?.source === source) {
            liveSources.delete(source.id);
            listeners.forEach((listener) => listener());
        }
    };
}

/**
 * Agent sessions a host deleted (the IDE's chat bin): Claude Code keeps its own
 * transcript of a chat on disk, and without this it would come back into the
 * picker as a separate session the moment the chat is gone.
 */
const hiddenAgentSessions = new Set<string>();

/** Leaves these agent session ids (Claude Code / Codex) out of every list; the pickers refresh. */
export function hideAgentTraceSessions(ids: Iterable<string | null | undefined>): void {
    let changed = false;
    for (const id of ids) {
        if (id && !hiddenAgentSessions.has(id)) { hiddenAgentSessions.add(id); changed = true; }
    }
    if (changed) { listeners.forEach((listener) => listener()); }
}

/** Called when live sources come and go (the scene's picker refreshes). */
export function onLiveAgentTraceSourcesChanged(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/**
 * A push-driven live source: the host calls `push(events)` as its agent works;
 * followers get the backlog first, then every push.
 */
export class PushAgentTraceSource implements AgentTraceSource {
    private readonly events: AgentTraceEvent[] = [];
    private readonly followers = new Set<(events: AgentTraceEvent[]) => void>();
    private updated = Date.now();
    private title: string;
    private live = true;
    private agentSession: string | null = null;
    public readonly id: string;
    public readonly kind: AgentTraceSourceKind;
    public readonly agent: string;

    // Plain assignments (no parameter properties): the IDE loads core with Node's type stripping.
    constructor(id: string, kind: AgentTraceSourceKind, agent: string, title: string) {
        this.id = id;
        this.kind = kind;
        this.agent = agent;
        this.title = title;
    }

    public label(): string { return this.title; }
    public setLabel(title: string): void { this.title = title; }
    public updatedAt(): number { return this.updated; }
    public isLive(): boolean { return this.live; }
    public setLive(live: boolean): void { this.live = live; }
    public agentSessionId(): string | null { return this.agentSession; }
    public setAgentSessionId(id: string | null | undefined): void { this.agentSession = id || null; }

    public push(events: AgentTraceEvent[]): void {
        if (events.length === 0) { return; }
        append(this.events, events);
        this.updated = Date.now();
        for (const follower of this.followers) { follower(events); }
    }

    public follow(onEvents: (events: AgentTraceEvent[]) => void): () => void {
        if (this.events.length > 0) { onEvents([...this.events]); }
        this.followers.add(onEvents);
        return () => { this.followers.delete(onEvents); };
    }
}

// ---- Transcript files -------------------------------------------------------

export type LineParser = LineReader<AgentTraceEvent>;

/** How long a sub-agent's transcript that just appeared waits for its `.meta.json`: without it, it would be shown apart from its call (#1266). */
const META_WAIT_MS = 3000;

/** Another transcript of the same session (a sub-agent's), followed with its own parser. */
export interface Companion {
    file: string;
    /** False while what says whose it is may still be about to be written. */
    settled?: boolean;
    createParser: () => LineParser;
}

/**
 * Claude Code writes each sub-agent's transcript to
 * `<session>/subagents/agent-<id>.jsonl`, with `agent-<id>.meta.json` naming
 * the Agent/Task call that spawned it (`toolUseId`) and its `description`.
 */
export function claudeSubagentTranscripts(sessionFile: string): Array<{ file: string; settled: boolean; createParser: () => ClaudeCodeTranscriptParser }> {
    const dir = path.join(sessionFile.replace(/\.jsonl$/, ''), 'subagents');
    let names: string[];
    try {
        names = fs.readdirSync(dir).filter((name) => /^agent-[\w-]+\.jsonl$/.test(name)).sort();
    } catch {
        return [];
    }
    return names.map((name) => {
        const file = path.join(dir, name);
        const agentId = name.slice('agent-'.length, -'.jsonl'.length);
        let actor = `agent:${agentId}`;
        let label: string | undefined;
        let settled = true;
        try {
            const meta = JSON.parse(fs.readFileSync(path.join(dir, `agent-${agentId}.meta.json`), 'utf8')) as Record<string, unknown>;
            if (typeof meta.toolUseId === 'string' && meta.toolUseId) { actor = meta.toolUseId; }
            if (typeof meta.description === 'string' && meta.description) { label = meta.description; }
        } catch {
            // No meta yet: the side-chain lines still name the agent. An old transcript never gets one.
            settled = Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) > META_WAIT_MS;
        }
        return { file, settled, createParser: () => new ClaudeCodeTranscriptParser(label ? { actor, actorLabel: label } : { actor }) };
    });
}

export interface JsonlFileSourceOptions {
    id: string;
    kind: AgentTraceSourceKind;
    agent: string;
    file: string;
    /** Empty, or the first command, while the chat has no prompt: `findTitle` is asked until it has one. */
    title: string;
    findTitle?: () => string;
    createParser: () => LineParser;
    /** Reads the conversation of the same file. */
    createChatReader?: () => LineReader<AgentChatMessage>;
    pollMs?: number;
    /** Other transcripts of the session to follow too (Claude Code's sub-agents). */
    companions?: () => Companion[];
    /** Whether the session is running, when the agent says so; null falls back to the transcript's age. */
    liveness?: () => boolean | null;
    waiting?: () => AgentWaiting | null;
}

/** Follows a JSONL file: reads it whole, then only what is appended. */
export class JsonlFileAgentTraceSource implements AgentTraceSource {
    public readonly id: string;
    public readonly kind: AgentTraceSourceKind;
    public readonly agent: string;
    private readonly file: string;
    private title: string;
    private readonly findTitle: (() => string) | undefined;
    private readonly createParser: () => LineParser;
    private readonly createChatReader: (() => LineReader<AgentChatMessage>) | undefined;
    private readonly pollMs: number;
    private readonly companions: (() => Companion[]) | undefined;
    private readonly liveness: (() => boolean | null) | undefined;
    public readonly waiting: (() => AgentWaiting | null) | undefined;

    constructor(options: JsonlFileSourceOptions) {
        this.id = options.id;
        this.kind = options.kind;
        this.agent = options.agent;
        this.file = options.file;
        this.title = options.title;
        this.findTitle = options.findTitle;
        this.createParser = options.createParser;
        this.createChatReader = options.createChatReader;
        this.pollMs = options.pollMs ?? POLL_MS;
        this.companions = options.companions;
        this.liveness = options.liveness;
        this.waiting = options.waiting;
    }

    /** A chat that only has a command yet (`/clear`) takes its name from the first prompt too. */
    public label(): string {
        if (!this.title || this.title.startsWith('/')) { this.title = this.findTitle?.() || this.title; }
        return this.title || `${this.agent} session`;
    }

    public updatedAt(): number {
        try { return fs.statSync(this.file).mtimeMs; } catch { return 0; }
    }

    public isLive(): boolean {
        const known = this.liveness?.() ?? null;
        if (known !== null) { return known; }
        return Date.now() - this.updatedAt() < LIVE_WINDOW_MS;
    }

    public follow(onEvents: (events: AgentTraceEvent[]) => void, onReset?: () => void): () => void {
        const tails = new Map<string, JsonlTail<AgentTraceEvent>>();
        /** Sub-agents not followed yet, and since when. */
        const waiting = new Map<string, number>();
        const followAll = () => {
            if (!tails.has(this.file)) { tails.set(this.file, new JsonlTail(this.file, this.createParser())); }
            // Sub-agents write transcripts of their own next to the session's: follow each as it appears.
            for (const companion of this.companions?.() ?? []) {
                if (tails.has(companion.file)) { continue; }
                const since = waiting.get(companion.file) ?? Date.now();
                waiting.set(companion.file, since);
                if (companion.settled === false && Date.now() - since < META_WAIT_MS) { continue; }
                tails.set(companion.file, new JsonlTail(companion.file, companion.createParser()));
            }
        };
        let stopped = false;
        const readMore = () => {
            if ([...tails.values()].some((tail) => tail.isRewritten())) {
                tails.clear();
                onReset?.();
            }
            followAll();
            const events: AgentTraceEvent[] = [];
            for (const tail of tails.values()) { append(events, tail.read()); }
            if (events.length > 0) { onEvents(events); }
            // The rest of a very long one, with a pause for what else this process does.
            if (!stopped && [...tails.values()].some((tail) => tail.hasMore)) { setImmediate(next); }
        };
        let reading = false;
        const next = () => {
            if (stopped || reading) { return; }
            reading = true;
            try { readMore(); } finally { reading = false; }
        };
        next();
        const timer = setInterval(next, this.pollMs);
        timer.unref?.();
        return () => { stopped = true; clearInterval(timer); };
    }

    public followMessages(onMessages: (messages: AgentChatMessage[]) => void): () => void {
        const reader = this.createChatReader?.();
        if (!reader) { return () => undefined; }
        const tail = new JsonlTail(this.file, reader, CHAT_TAIL_BYTES);
        const readMore = () => {
            const messages = tail.read();
            // All at once: the panel shows the newest ones (#1266).
            while (tail.hasMore) { append(messages, tail.read()); }
            if (messages.length > 0) { onMessages(messages); }
        };
        readMore();
        const timer = setInterval(readMore, this.pollMs);
        timer.unref?.();
        return () => clearInterval(timer);
    }
}

function titleFrom(prompt: string): string {
    return prompt.length > 60 ? `${prompt.slice(0, 57)}...` : prompt;
}

function listJsonl(dir: string): string[] {
    try {
        return fs.readdirSync(dir)
            .filter((name) => name.endsWith('.jsonl'))
            .map((name) => path.join(dir, name));
    } catch {
        return [];
    }
}

function newestFirst(files: string[], limit = Number.POSITIVE_INFINITY): string[] {
    return files
        .map((file) => ({ file, mtime: (() => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } })() }))
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, limit)
        .map((entry) => entry.file);
}

export interface DiscoveryOptions {
    /** Defaults to os.homedir(); tests point it at a fixture. */
    home?: string;
    claudeConfigDir?: string;
    codexHome?: string;
    limit?: number;
}

/** The config folder a discovery reads: the one it is given, else this computer's. */
function claudeDirOf(options: DiscoveryOptions): string {
    return options.claudeConfigDir ?? claudeConfigDir({ home: options.home });
}

/** A Claude Code transcript of a root, as the listing found it. */
export interface ClaudeCodeTranscriptFile {
    file: string;
    /** The file name without `.jsonl`: Claude Code's session id. */
    sessionId: string;
    /** The working directory the transcript records (null when none was read yet). */
    cwd: string | null;
    prompt: string;
}

/** Claude Code transcripts whose working directory is the root or a folder inside it, newest first. */
export function claudeCodeTranscriptFiles(root: string, options: DiscoveryOptions = {}): ClaudeCodeTranscriptFile[] {
    const dirs = claudeProjectFolders(claudeDirOf(options), root);
    const limit = options.limit ?? MAX_LIST;
    const found: ClaudeCodeTranscriptFile[] = [];
    for (const file of newestFirst(dirs.flatMap(listJsonl))) {
        if (found.length >= limit) { break; }
        const own = ownClaudeCodeTranscript(root, file);
        if (own) { found.push(own); }
    }
    return found;
}

/** The transcript, when it is of a chat of the root. The encoded name is lossy (`a-b` and `a/b` collide): the recorded cwd confirms, before the limit counts (#1265). */
function ownClaudeCodeTranscript(root: string, file: string): ClaudeCodeTranscriptFile | null {
    const accepts = (cwd: string | null) => !cwd || isChatOfRoot(root, cwd);
    const peek = peekOwnTranscript(file, () => new ClaudeCodeTranscriptParser(), accepts, CLAUDE_PEEK_BYTES);
    return peek && { file, sessionId: path.basename(file, '.jsonl'), ...peek };
}

/**
 * Is a Claude Code transcript's session running? Claude Code's process
 * registry when it keeps one, else a transcript written in the last minutes.
 */
export function claudeCodeTranscriptLive(file: string, options: DiscoveryOptions = {}, fresh = false): boolean {
    const known = claudeCodeSessionRunning(claudeDirOf(options), path.basename(file, '.jsonl'), { fresh });
    if (known !== null) { return known; }
    try { return Date.now() - fs.statSync(file).mtimeMs < LIVE_WINDOW_MS; } catch { return false; }
}

/** Claude Code sessions whose working directory is the root or a folder inside it. */
export function discoverClaudeCodeSessions(root: string, options: DiscoveryOptions = {}): AgentTraceSource[] {
    const configDir = claudeDirOf(options);
    return claudeCodeTranscriptFiles(root, options).map((transcript) => claudeCodeSource(transcript, configDir));
}

function claudeCodeSource({ file, sessionId, prompt }: ClaudeCodeTranscriptFile, configDir: string): AgentTraceSource {
    return new JsonlFileAgentTraceSource({
        id: `${CLAUDE_CODE}${sessionId}`, kind: 'claude-code', agent: 'Claude Code', file, title: titleFrom(prompt),
        findTitle: () => titleFrom(peekTranscript(file, () => new ClaudeCodeTranscriptParser(), CLAUDE_PEEK_BYTES).prompt),
        createParser: () => new ClaudeCodeTranscriptParser(), createChatReader: () => new ClaudeChatReader(), companions: () => claudeSubagentTranscripts(file),
        liveness: () => claudeCodeSessionRunning(configDir, sessionId),
        waiting: () => claudeCodeSessionWaiting(configDir, sessionId),
    });
}

/** Codex sessions recorded with the root (or a folder inside it) as their cwd. */
export function discoverCodexSessions(root: string, options: DiscoveryOptions = {}): AgentTraceSource[] {
    // About two months: whole ones, newest first.
    const days = newestCodexDays(options.codexHome ?? codexHomeDir({ home: options.home }), 60);
    const candidates = newestFirst(days.flatMap(listJsonl), MAX_CODEX_CANDIDATES);
    const limit = options.limit ?? MAX_LIST;
    const sources: AgentTraceSource[] = [];
    for (const file of candidates) {
        if (sources.length >= limit) { break; }
        const peek = peekOwnTranscript(file, () => new CodexRolloutParser(), (cwd) => !!cwd && isChatOfRoot(root, cwd));
        if (!peek) { continue; }
        const id = `codex:${path.basename(file, '.jsonl')}`;
        sources.push(new JsonlFileAgentTraceSource({
            id, kind: 'codex', agent: 'Codex', file, title: titleFrom(peek.prompt), createParser: () => new CodexRolloutParser(),
            createChatReader: () => new CodexChatReader(),
        }));
    }
    return sources;
}

/**
 * True when a transcript id (`claude-code:<session>`, `codex:rollout-<date>-<session>`)
 * names a session a live source already shows.
 */
export function coveredByLive(sourceId: string, agentSessionIds: readonly string[]): boolean {
    const name = sourceId.slice(sourceId.indexOf(':') + 1);
    return agentSessionIds.some((id) => name === id || name.endsWith(`-${id}`));
}

/** Every source for a root: live ones first, then transcripts, newest first (a transcript a live chat already shows is left out). */
export function listAgentTraceSources(root: string, options: DiscoveryOptions = {}): AgentTraceSource[] {
    const live = [...liveSources.values()].filter((entry) => sameRoot(entry.root, root) || isSameOrInside(root, entry.root)).map((entry) => entry.source);
    const covered = [...live.map((source) => source.agentSessionId?.() ?? null).filter((id): id is string => !!id), ...hiddenAgentSessions];
    const files = [...discoverClaudeCodeSessions(root, options), ...discoverCodexSessions(root, options)]
        .filter((source) => !coveredByLive(source.id, covered))
        .sort((a, b) => b.updatedAt() - a.updatedAt());
    return [...live.sort((a, b) => b.updatedAt() - a.updatedAt()), ...files];
}

/** The sources of a root and, when it is not among the newest ones listed, the Claude Code chat `sourceId` too: an old one that was resumed. */
export function agentTraceSourcesWith(root: string, sourceId: string, options: DiscoveryOptions = {}): AgentTraceSource[] {
    const listed = listAgentTraceSources(root, options);
    const sessionId = sourceId.startsWith(CLAUDE_CODE) ? sourceId.slice(CLAUDE_CODE.length) : null;
    if (!sessionId || path.basename(sessionId) !== sessionId || hiddenAgentSessions.has(sessionId)) { return listed; }
    if (listed.some((source) => source.id === sourceId || source.agentSessionId?.() === sessionId)) { return listed; }
    const file = claudeCodeTranscriptFile(sessionId, claudeDirOf(options));
    const own = file && ownClaudeCodeTranscript(root, file);
    return own ? [...listed, claudeCodeSource(own, claudeDirOf(options))] : listed;
}

export function summarizeSource(source: AgentTraceSource): AgentTraceSourceSummary {
    return { id: source.id, kind: source.kind, agent: source.agent, label: source.label(), updatedAt: source.updatedAt(), live: source.isLive() };
}
