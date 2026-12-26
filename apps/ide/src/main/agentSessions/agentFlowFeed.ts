/**
 * Agent Flow (#319, AG7): every IDE chat is a live trace source of the XR
 * scene's fifth analysis. The rules (what an ACP tool kind means on the table,
 * how a dataset is built) live in the shared core; this file only turns the
 * chat's session events into trace events and registers one source per chat
 * for the project the chat belongs to, so the scene's picker lists it and
 * "Watch in XR" can open it.
 *
 * A chat that works in a worktree (AF12) reports paths under the worktree; they
 * are rewritten onto the project folder, where the analysis has its buildings.
 */
import fs from 'node:fs';
import path from 'node:path';
import { AcpSessionEventMapper, type AcpSessionEventLike } from '@codexr/core/agent-flow/acpSessionEvents';
import type { AgentTraceEvent } from '@codexr/core/agent-flow/agentFlowModels';
import { hideAgentTraceSessions, PushAgentTraceSource, registerLiveAgentTraceSource } from '@codexr/core/agent-flow/agentTraceSources';
import { openAgentFlowInScenes } from '@codexr/core/agent-flow/agentFlowService';
import { relativeInside } from '@codexr/core/common/containment';
import { replaceFile } from '@codexr/core/common/replaceFile';
import { SerialQueue } from '@codexr/core/common/serialTasks';
import type { AgentSessionState, PermissionOptionView, SessionEvent, TranscriptItem } from '../../shared/agentSession.ts';

/** What the session service tells the feed about the chat an event belongs to. */
export interface AgentFlowChatInfo {
    readonly state: AgentSessionState;
    /** The project folder of the chat. */
    readonly root: string;
    /** Where the agent works: the project, or the chat's worktree. */
    readonly workRoot: string;
}

/** The trace source id of a chat, as the scene's picker and `watch` know it. */
export function agentFlowSourceId(sessionId: string): string {
    return `ide-chat:${sessionId}`;
}

interface ChatFeed {
    readonly source: PushAgentTraceSource;
    readonly mapper: AcpSessionEventMapper;
    readonly unregister: () => void;
    root: string;
    /** When its last event happened: a clock set back never puts a new one before it. */
    lastAt: number;
}

/** Events that carry nothing Agent Flow draws: they never reach the mapper. */
const IGNORED = new Set<SessionEvent['type']>([
    'assistant-chunk', 'thought-chunk', 'plan', 'commands', 'modes', 'config',
    'usage', 'notice', 'agent-session', 'history', 'pending-changes', 'worktree', 'read',
]);

function parseTime(value: string | undefined, fallback: number): number {
    const parsed = value ? Date.parse(value) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : fallback;
}

/** Moves a path the agent reported under its worktree onto the project folder. */
export function rebasePath(candidate: string, workRoot: string, root: string): string {
    if (workRoot === root || !path.isAbsolute(candidate)) {
        return candidate;
    }
    const relative = relativeInside(workRoot, candidate);
    return relative === null ? candidate : path.join(root, relative);
}

function rebaseEvents(events: AgentTraceEvent[], workRoot: string, root: string): AgentTraceEvent[] {
    if (workRoot === root) {
        return events;
    }
    const move = (value: string) => rebasePath(value, workRoot, root);
    return events.map((event) => {
        if (event.type === 'step') {
            return {
                ...event,
                ...(event.locations ? { locations: event.locations.map((loc) => ({ ...loc, path: move(loc.path) })) } : {}),
                ...(event.cwd ? { cwd: move(event.cwd) } : {}),
                ...(event.created ? { created: event.created.map(move) } : {}),
                ...(event.deleted ? { deleted: event.deleted.map(move) } : {}),
                ...(event.lines ? { lines: event.lines.map((touch) => ({ ...touch, path: move(touch.path) })) } : {}),
                ...(event.hits ? { hits: event.hits.map(move) } : {}),
            };
        }
        if (event.type === 'metric-delta') {
            return { ...event, files: event.files.map((file) => ({ ...file, path: move(file.path) })) };
        }
        return event;
    });
}

/** The options a permission request offered, from the transcript. */
function permissionOptions(items: readonly TranscriptItem[], id: string): readonly PermissionOptionView[] {
    const item = items.find((candidate) => candidate.kind === 'permission' && candidate.id === id);
    return item && item.kind === 'permission' ? item.options : [];
}

/** The kind of the option picked (`allow_once`, `reject_always`...), or the outcome itself ('cancelled'). */
export function permissionOutcome(options: readonly PermissionOptionView[], outcome: string): string {
    return options.find((option) => option.id === outcome)?.kind ?? outcome;
}

/** The stored transcript as the session events that built it, for a chat seen for the first time. */
export function transcriptAsEvents(items: readonly TranscriptItem[]): { readonly event: AcpSessionEventLike; readonly at?: string }[] {
    const out: { event: AcpSessionEventLike; at?: string }[] = [];
    for (const item of items) {
        if (item.kind === 'user') {
            out.push({ event: { type: 'user', text: item.text }, at: item.at });
        } else if (item.kind === 'tool') {
            out.push({
                event: {
                    type: 'tool', id: item.id, title: item.title, toolKind: item.toolKind, status: item.status,
                    locations: item.locations, content: item.content, ...(item.rawInput !== undefined ? { rawInput: item.rawInput } : {}),
                    ...(item.toolName !== undefined ? { toolName: item.toolName } : {}),
                    ...(item.parentToolUseId !== undefined ? { parentToolUseId: item.parentToolUseId } : {}),
                },
                ...(item.at ? { at: item.at } : {}),
            });
        } else if (item.kind === 'permission') {
            out.push({ event: { type: 'permission', id: item.id, title: item.title, ...(item.toolCallId ? { toolCallId: item.toolCallId } : {}) }, ...(item.at ? { at: item.at } : {}) });
            if (item.outcome !== undefined) {
                out.push({ event: { type: 'permission-resolved', id: item.id, outcome: permissionOutcome(item.options, item.outcome) }, ...(item.answeredAt ? { at: item.answeredAt } : {}) });
            }
        } else if (item.kind === 'turn-end') {
            if (item.metricDelta) {
                out.push({ event: { type: 'metric-delta', delta: item.metricDelta }, at: item.at });
            }
            out.push({ event: { type: 'turn-end', stopReason: item.stopReason }, at: item.at });
        }
    }
    return out;
}

export interface AgentFlowFeedOptions {
    /** Where the agent sessions of deleted chats are kept, so they stay out of the picker after a restart. */
    readonly hiddenFile?: string;
    /** The names of the MCP servers the IDE hands every chat of `root` (#601). */
    readonly mcpServers?: (root: string) => readonly string[];
}

/**
 * One trace source per chat, created the first time the chat emits an event
 * (seeded from what the chat already holds), and dropped with `forget` or
 * `dispose`.
 */
export class AgentFlowFeed {
    private readonly chats = new Map<string, ChatFeed>();

    private readonly now: () => number;
    /** Where the agent sessions of deleted chats are kept, so they stay out of the picker after a restart. */
    private readonly hiddenFile: string | undefined;
    private readonly hidden: string[] = [];
    private readonly hiddenWrites = new SerialQueue();
    /** The MCP servers every chat of a project is started with: the scene shows them as planets from the start (#601). */
    private readonly mcpServers: (root: string) => readonly string[];

    constructor(now: () => number = Date.now, options: AgentFlowFeedOptions = {}) {
        this.now = now;
        this.hiddenFile = options.hiddenFile;
        this.mcpServers = options.mcpServers ?? (() => []);
        if (this.hiddenFile) {
            try {
                const stored: unknown = JSON.parse(fs.readFileSync(this.hiddenFile, 'utf8'));
                if (Array.isArray(stored)) {
                    this.hidden.push(...stored.filter((id): id is string => typeof id === 'string' && id.length > 0));
                }
            } catch {
                // No file yet (or unreadable): nothing hidden.
            }
            hideAgentTraceSessions(this.hidden);
        }
    }

    /** Called by the session service for every event of every chat. */
    onEvent(info: AgentFlowChatInfo, event: SessionEvent): void {
        if (event.type === 'agent-session') {
            // Claude Code writes its own transcript of this chat under that id:
            // naming it keeps the scene's picker from listing the chat twice.
            this.chats.get(info.state.id)?.source.setAgentSessionId(event.agentSessionId);
        }
        if (IGNORED.has(event.type)) {
            return;
        }
        const known = this.chats.get(info.state.id)?.root === info.root;
        const chat = this.chatFor(info);
        if (!known) {
            // A chat seen for the first time is seeded from its transcript, which
            // already holds this event: mapping it again would draw it twice.
            return;
        }
        if (event.type === 'title') {
            chat.source.setLabel(event.title);
            return;
        }
        if (event.type === 'status') {
            chat.source.setLive(event.status !== 'error');
            return;
        }
        chat.lastAt = Math.max(chat.lastAt, event.type === 'user' || event.type === 'turn-end' ? parseTime(event.at, this.now()) : this.now());
        // A permission answer names the option the person picked: the scene needs to know whether it allowed.
        const mapped: AcpSessionEventLike = event.type === 'permission-resolved'
            ? { type: 'permission-resolved', id: event.id, outcome: permissionOutcome(permissionOptions(info.state.items, event.id), event.outcome) }
            : event;
        chat.source.push(rebaseEvents(chat.mapper.map(mapped, chat.lastAt), info.workRoot, info.root));
    }

    /** Opens the chat on the table of every XR scene of its project; how many scenes it reached. */
    watch(info: AgentFlowChatInfo): number {
        this.chatFor(info);
        return openAgentFlowInScenes(info.root, agentFlowSourceId(info.state.id));
    }

    /**
     * The chat was deleted: its source leaves the scene's picker at once, and so
     * does the transcript Claude Code keeps of it (`agentSessionId`), which
     * would otherwise come back as a separate session.
     */
    forget(sessionId: string, agentSessionId?: string | null): void {
        this.release(sessionId);
        if (agentSessionId) {
            if (!this.hidden.includes(agentSessionId)) {
                this.hidden.push(agentSessionId);
                this.saveHidden();
            }
            hideAgentTraceSessions([agentSessionId]);
        }
    }

    dispose(): void {
        for (const id of [...this.chats.keys()]) {
            this.release(id);
        }
    }

    private release(sessionId: string): void {
        const chat = this.chats.get(sessionId);
        if (chat) {
            chat.unregister();
            this.chats.delete(sessionId);
        }
    }

    private saveHidden(): void {
        if (!this.hiddenFile) {
            return;
        }
        const file = this.hiddenFile;
        // The newest 500 are plenty; a lost write only means a transcript may come back.
        const text = `${JSON.stringify(this.hidden.slice(-500))}\n`;
        void this.hiddenWrites.run(() => replaceFile(file, text)).catch(() => undefined);
    }

    private chatFor(info: AgentFlowChatInfo): ChatFeed {
        const existing = this.chats.get(info.state.id);
        if (existing && existing.root === info.root) {
            return existing;
        }
        if (existing) {
            this.release(info.state.id);
        }
        const source = new PushAgentTraceSource(agentFlowSourceId(info.state.id), 'ide-acp', info.state.agentName, info.state.title);
        const mapper = new AcpSessionEventMapper();
        const seed: AgentTraceEvent[] = [];
        let clock = parseTime(info.state.createdAt, this.now());
        seed.push(...mapper.map({ type: 'mcp-servers', servers: this.mcpServers(info.root) }, clock));
        for (const entry of transcriptAsEvents(info.state.items)) {
            clock = Math.max(clock, parseTime(entry.at, clock));
            seed.push(...mapper.map(entry.event, clock));
        }
        source.push(rebaseEvents(seed, info.workRoot, info.root));
        source.setLive(info.state.status !== 'error');
        source.setAgentSessionId(info.state.agentSessionId);
        const chat: ChatFeed = { source, mapper, unregister: registerLiveAgentTraceSource(info.root, source), root: info.root, lastAt: clock };
        this.chats.set(info.state.id, chat);
        return chat;
    }
}
