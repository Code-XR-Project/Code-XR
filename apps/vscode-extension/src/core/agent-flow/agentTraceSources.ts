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
import * as os from 'os';
import * as path from 'path';
import type { AgentTraceEvent, AgentTraceSourceKind, AgentTraceSourceSummary } from './agentFlowModels';
import { ClaudeCodeTranscriptParser, encodeClaudeProjectDir } from './claudeCodeTranscript';
import { claudeCodeSessionRunning } from './claudeCodeSessionRegistry';
import { CodexRolloutParser } from './codexRollout';

/** A session that can be opened and followed. */
export interface AgentTraceSource {
    readonly id: string;
    readonly kind: AgentTraceSourceKind;
    readonly agent: string;
    label(): string;
    updatedAt(): number;
    /** True while the session can still grow (a running chat, a transcript written recently). */
    isLive(): boolean;
    /**
     * Starts delivering events: everything so far, then appended ones.
     * Returns the stop function.
     */
    follow(onEvents: (events: AgentTraceEvent[]) => void): () => void;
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
/** Bytes of a transcript read per listing to find its cwd / first prompt. */
const PEEK_BYTES = 64 * 1024;
/** A Claude Code transcript can hold its first typed prompt deeper (see peek): read up to this much per listing. */
const CLAUDE_PEEK_BYTES = 2 * 1024 * 1024;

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

/** True when `child` is `root` or inside it. */
export function isWithinRoot(root: string, child: string): boolean {
    const rel = path.relative(path.resolve(root), path.resolve(child));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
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
        this.events.push(...events);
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

export interface LineParser {
    pushLine(line: string): AgentTraceEvent[];
}

/** Another transcript of the same session (a sub-agent's), followed with its own parser. */
export interface Companion {
    file: string;
    createParser: () => LineParser;
}

/**
 * Claude Code writes each sub-agent's transcript to
 * `<session>/subagents/agent-<id>.jsonl`, with `agent-<id>.meta.json` naming
 * the Agent/Task call that spawned it (`toolUseId`) and its `description`.
 */
export function claudeSubagentTranscripts(sessionFile: string): Companion[] {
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
        try {
            const meta = JSON.parse(fs.readFileSync(path.join(dir, `agent-${agentId}.meta.json`), 'utf8')) as Record<string, unknown>;
            if (typeof meta.toolUseId === 'string' && meta.toolUseId) { actor = meta.toolUseId; }
            if (typeof meta.description === 'string' && meta.description) { label = meta.description; }
        } catch {
            // No meta yet: the side-chain lines still name the agent.
        }
        return { file, createParser: () => new ClaudeCodeTranscriptParser(label ? { actor, actorLabel: label } : { actor }) };
    });
}

export interface JsonlFileSourceOptions {
    id: string;
    kind: AgentTraceSourceKind;
    agent: string;
    file: string;
    title: string;
    createParser: () => LineParser;
    pollMs?: number;
    /** Other transcripts of the session to follow too (Claude Code's sub-agents). */
    companions?: () => Companion[];
    /** Whether the session is running, when the agent says so; null falls back to the transcript's age. */
    liveness?: () => boolean | null;
}

/** Follows a JSONL file: reads it whole, then only what is appended. */
export class JsonlFileAgentTraceSource implements AgentTraceSource {
    public readonly id: string;
    public readonly kind: AgentTraceSourceKind;
    public readonly agent: string;
    private readonly file: string;
    private readonly title: string;
    private readonly createParser: () => LineParser;
    private readonly pollMs: number;
    private readonly companions: (() => Companion[]) | undefined;
    private readonly liveness: (() => boolean | null) | undefined;

    constructor(options: JsonlFileSourceOptions) {
        this.id = options.id;
        this.kind = options.kind;
        this.agent = options.agent;
        this.file = options.file;
        this.title = options.title;
        this.createParser = options.createParser;
        this.pollMs = options.pollMs ?? POLL_MS;
        this.companions = options.companions;
        this.liveness = options.liveness;
    }

    public label(): string { return this.title; }

    public updatedAt(): number {
        try { return fs.statSync(this.file).mtimeMs; } catch { return 0; }
    }

    public isLive(): boolean {
        const known = this.liveness?.() ?? null;
        if (known !== null) { return known; }
        return Date.now() - this.updatedAt() < LIVE_WINDOW_MS;
    }

    public follow(onEvents: (events: AgentTraceEvent[]) => void): () => void {
        const tails = new Map<string, JsonlTail>([[this.file, new JsonlTail(this.file, this.createParser())]]);
        let stopped = false;
        let reading = false;
        const readMore = () => {
            if (stopped || reading) { return; }
            reading = true;
            try {
                // Sub-agents write transcripts of their own next to the session's: follow each as it appears.
                for (const companion of this.companions?.() ?? []) {
                    if (!tails.has(companion.file)) { tails.set(companion.file, new JsonlTail(companion.file, companion.createParser())); }
                }
                const events: AgentTraceEvent[] = [];
                for (const tail of tails.values()) { events.push(...tail.read()); }
                if (events.length > 0) { onEvents(events); }
            } finally {
                reading = false;
            }
        };
        readMore();
        const timer = setInterval(readMore, this.pollMs);
        timer.unref?.();
        return () => { stopped = true; clearInterval(timer); };
    }
}

/** Reads a JSONL file whole, then only what is appended. */
class JsonlTail {
    private offset = 0;
    private remainder = '';
    private readonly file: string;
    private readonly parser: LineParser;

    constructor(file: string, parser: LineParser) {
        this.file = file;
        this.parser = parser;
    }

    public read(): AgentTraceEvent[] {
        const events: AgentTraceEvent[] = [];
        try {
            const size = fs.statSync(this.file).size;
            if (size < this.offset) { this.offset = 0; this.remainder = ''; } // truncated / rewritten
            if (size === this.offset) { return events; }
            const fd = fs.openSync(this.file, 'r');
            try {
                const buffer = Buffer.alloc(size - this.offset);
                fs.readSync(fd, buffer, 0, buffer.length, this.offset);
                this.offset = size;
                const lines = (this.remainder + buffer.toString('utf8')).split('\n');
                this.remainder = lines.pop() ?? '';
                for (const line of lines) { events.push(...this.parser.pushLine(line)); }
            } finally {
                fs.closeSync(fd);
            }
        } catch {
            // The file vanished or is locked for a moment: try again on the next tick.
        }
        return events;
    }
}


function titleFrom(prompt: string, fallback: string): string {
    if (!prompt) { return fallback; }
    return prompt.length > 60 ? `${prompt.slice(0, 57)}...` : prompt;
}

interface PeekState {
    offset: number;
    remainder: string;
    parser: ClaudeCodeTranscriptParser | CodexRolloutParser;
    prompt: string;
}

/**
 * What the listing has read of each transcript so far. The title can sit far
 * from the top (a chat opened with a slash command whose tool results run to
 * megabytes before the first typed prompt), so each listing reads on from
 * where the last one stopped instead of from the start.
 */
const peeks = new Map<string, PeekState>();
const MAX_PEEKS = 200;

function isWholeJson(text: string): boolean {
    if (!text.trim()) { return false; }
    try { JSON.parse(text); return true; } catch { return false; }
}

/** Peeks a transcript: its cwd and title prompt (the first typed prompt, else the first slash command). */
function peek(file: string, createParser: () => ClaudeCodeTranscriptParser | CodexRolloutParser, maxBytes = PEEK_BYTES): { cwd: string | null; prompt: string } {
    let state = peeks.get(file);
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* vanished: whatever was read stays */ }
    if (!state || size < state.offset) {
        state = { offset: 0, remainder: '', parser: createParser(), prompt: '' };
        if (peeks.size >= MAX_PEEKS) { peeks.delete(peeks.keys().next().value as string); }
        peeks.set(file, state);
    }
    const settled = () => state.parser instanceof ClaudeCodeTranscriptParser ? state.parser.firstPrompt !== null : state.prompt !== '';
    if (!settled() && size > state.offset) {
        try {
            const fd = fs.openSync(file, 'r');
            try {
                const buffer = Buffer.alloc(Math.min(maxBytes, size - state.offset));
                const read = fs.readSync(fd, buffer, 0, buffer.length, state.offset);
                state.offset += read;
                const lines = (state.remainder + buffer.subarray(0, read).toString('utf8')).split('\n');
                state.remainder = lines.pop() ?? '';
                // A last line without its newline is read now if it is whole (it is JSON), else on the next listing.
                if (state.offset >= size && isWholeJson(state.remainder)) { lines.push(state.remainder); state.remainder = ''; }
                for (const line of lines) {
                    for (const event of state.parser.pushLine(line)) {
                        if (!state.prompt && event.type === 'turn-start' && event.prompt) { state.prompt = event.prompt; }
                    }
                    if (settled()) { break; }
                }
            } finally {
                fs.closeSync(fd);
            }
        } catch {
            // Locked or vanished for a moment: the next listing reads on.
        }
    }
    const parser = state.parser;
    const prompt = parser instanceof ClaudeCodeTranscriptParser ? (parser.firstPrompt ?? parser.firstCommand ?? '') : state.prompt;
    return { cwd: parser.cwd, prompt };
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

function newestFirst(files: string[], limit: number): string[] {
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

/** Claude Code's config folder: `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export function claudeConfigDir(options: DiscoveryOptions = {}): string {
    return options.claudeConfigDir ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(options.home ?? os.homedir(), '.claude');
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
    const projectsDir = path.join(claudeConfigDir(options), 'projects');
    const encodedRoot = encodeClaudeProjectDir(path.resolve(root));
    let dirs: string[];
    try {
        dirs = fs.readdirSync(projectsDir)
            .filter((name) => name === encodedRoot || name.startsWith(`${encodedRoot}-`))
            .map((name) => path.join(projectsDir, name));
    } catch {
        return [];
    }
    const found: ClaudeCodeTranscriptFile[] = [];
    for (const file of newestFirst(dirs.flatMap(listJsonl), options.limit ?? MAX_LIST)) {
        const { cwd, prompt } = peek(file, () => new ClaudeCodeTranscriptParser(), CLAUDE_PEEK_BYTES);
        // The encoded name is lossy (`a-b` and `a/b` collide): confirm with the recorded cwd.
        if (cwd && !isWithinRoot(root, cwd)) { continue; }
        found.push({ file, sessionId: path.basename(file, '.jsonl'), cwd, prompt });
    }
    return found;
}

/**
 * Is a Claude Code transcript's session running? Claude Code's process
 * registry when it keeps one, else a transcript written in the last minutes.
 */
export function claudeCodeTranscriptLive(file: string, options: DiscoveryOptions = {}, fresh = false): boolean {
    const known = claudeCodeSessionRunning(claudeConfigDir(options), path.basename(file, '.jsonl'), { fresh });
    if (known !== null) { return known; }
    try { return Date.now() - fs.statSync(file).mtimeMs < LIVE_WINDOW_MS; } catch { return false; }
}

/** Claude Code sessions whose working directory is the root or a folder inside it. */
export function discoverClaudeCodeSessions(root: string, options: DiscoveryOptions = {}): AgentTraceSource[] {
    const configDir = claudeConfigDir(options);
    return claudeCodeTranscriptFiles(root, options).map(({ file, sessionId, prompt }) => new JsonlFileAgentTraceSource({
        id: `claude-code:${sessionId}`, kind: 'claude-code', agent: 'Claude Code', file, title: titleFrom(prompt, 'Claude Code session'),
        createParser: () => new ClaudeCodeTranscriptParser(), companions: () => claudeSubagentTranscripts(file),
        liveness: () => claudeCodeSessionRunning(configDir, sessionId),
    }));
}

/** Numeric sub-folders of `dir` (YYYY, MM or DD), highest first; none when unreadable. */
function sortedNumericDirs(dir: string): string[] {
    try { return fs.readdirSync(dir).filter((name) => /^\d+$/.test(name)).sort().reverse().map((name) => path.join(dir, name)); } catch { return []; }
}

/** The newest day folders of a Codex sessions tree (YYYY/MM/DD), about 60 of them. */
function newestCodexDays(sessionsDir: string): string[] {
    const days: string[] = [];
    for (const year of sortedNumericDirs(sessionsDir)) {
        for (const month of sortedNumericDirs(year)) {
            days.push(...sortedNumericDirs(month));
            if (days.length >= 60) { break; }
        }
        if (days.length >= 60) { break; }
    }
    return days;
}

/** Codex sessions recorded with the root (or a folder inside it) as their cwd. */
export function discoverCodexSessions(root: string, options: DiscoveryOptions = {}): AgentTraceSource[] {
    const home = options.home ?? os.homedir();
    const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(home, '.codex');
    // Newest days first: YYYY/MM/DD folders.
    const days = newestCodexDays(path.join(codexHome, 'sessions'));
    const candidates = newestFirst(days.flatMap(listJsonl), 200);
    const limit = options.limit ?? MAX_LIST;
    const sources: AgentTraceSource[] = [];
    for (const file of candidates) {
        if (sources.length >= limit) { break; }
        const { cwd, prompt } = peek(file, () => new CodexRolloutParser());
        if (!cwd || !isWithinRoot(root, cwd)) { continue; }
        const id = `codex:${path.basename(file, '.jsonl')}`;
        sources.push(new JsonlFileAgentTraceSource({
            id, kind: 'codex', agent: 'Codex', file, title: titleFrom(prompt, 'Codex session'), createParser: () => new CodexRolloutParser(),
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
    const live = [...liveSources.values()].filter((entry) => sameRoot(entry.root, root) || isWithinRoot(root, entry.root)).map((entry) => entry.source);
    const covered = [...live.map((source) => source.agentSessionId?.() ?? null).filter((id): id is string => !!id), ...hiddenAgentSessions];
    const files = [...discoverClaudeCodeSessions(root, options), ...discoverCodexSessions(root, options)]
        .filter((source) => !coveredByLive(source.id, covered))
        .sort((a, b) => b.updatedAt() - a.updatedAt());
    return [...live.sort((a, b) => b.updatedAt() - a.updatedAt()), ...files];
}

export function summarizeSource(source: AgentTraceSource): AgentTraceSourceSummary {
    return { id: source.id, kind: source.kind, agent: source.agent, label: source.label(), updatedAt: source.updatedAt(), live: source.isLive() };
}
