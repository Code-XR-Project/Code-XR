import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { replaceFile } from '@codexr/core/common/replaceFile';
import { storedForkable } from '../../shared/sessionFork.ts';
import { summarize, type AgentSessionState, type ProjectSessions, type SessionSummary, type SessionWorktree, type ChatSyncState } from '../../shared/agentSession.ts';

/**
 * AF1/AF7: the chats, on disk. One JSON file per chat under
 * `<dir>/<project key>/<id>.json`, where the project key is the first 24 hex
 * characters of the SHA-256 of the project folder (folder names can hold any
 * character and any length), plus `projects.json`, the index of projects
 * with their name and last use. Every write goes through a temporary file and
 * a rename, so a crash never leaves a chat half written. Writes of one chat
 * are debounced while the agent streams; `flush` writes at once.
 *
 * A chat read back from disk was not running any more: whatever state it was
 * saved in, it comes back idle (or in error), with no permission waiting.
 */

export const MAX_PROJECTS = 15;
const DEFAULT_DEBOUNCE_MS = 400;
const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;

interface ProjectEntry {
    readonly root: string;
    readonly name: string;
    readonly lastUsed: string;
}

/** A chat of the list, with the session its agent keeps of it. */
export interface StoredChat {
    readonly summary: SessionSummary;
    readonly agentSessionId: string | null;
}

export function projectKey(root: string): string {
    return createHash('sha256').update(root).digest('hex').slice(0, 24);
}

export function isSessionId(value: unknown): value is string {
    return typeof value === 'string' && SESSION_ID.test(value);
}

/** A stored chat as it should look once loaded: nothing can still be running. */
export function settled(state: AgentSessionState): AgentSessionState {
    if (state.status !== 'running' && state.status !== 'awaiting' && !state.items.some((item) => item.kind === 'permission' && item.outcome === undefined)) {
        return state;
    }
    return {
        ...state,
        status: state.status === 'error' ? 'error' : 'idle',
        items: state.items.map((item) => (item.kind === 'permission' && item.outcome === undefined ? { ...item, outcome: 'cancelled' } : item)),
    };
}

function isState(value: unknown): value is AgentSessionState {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const state = value as Partial<AgentSessionState>;
    return isSessionId(state.id) && typeof state.title === 'string' && typeof state.agentRef === 'string' && Array.isArray(state.items) && typeof state.updatedAt === 'string';
}

/** AF12: a stored worktree record, or undefined when it is missing or malformed. */
function worktreeOf(value: unknown): SessionWorktree | undefined {
    if (!value || typeof value !== 'object') {
        return undefined;
    }
    const record = value as Partial<Record<keyof SessionWorktree, unknown>>;
    const { branch, path: top, cwd, baseCommit, repoRoot } = record;
    if (typeof branch !== 'string' || typeof top !== 'string' || typeof cwd !== 'string' || typeof baseCommit !== 'string' || typeof repoRoot !== 'string') {
        return undefined;
    }
    return { branch, path: top, cwd, baseCommit, repoRoot, ...(record.removed === true ? { removed: true } : {}), ...(record.owner === 'futures' ? { owner: 'futures' as const } : {}) };
}

/** #953: a stored sync record (the tool's name and the time accounted for), or undefined when malformed. */
function syncOf(value: unknown): ChatSyncState | undefined {
    if (!value || typeof value !== 'object') {
        return undefined;
    }
    const record = value as Partial<Record<keyof ChatSyncState, unknown>>;
    if (typeof record.tool !== 'string' || !(record.baseline === null || typeof record.baseline === 'string')) {
        return undefined;
    }
    return {
        tool: record.tool,
        baseline: record.baseline,
        ...(record.updatedElsewhere === true ? { updatedElsewhere: true } : {}),
        ...(record.conflict === true ? { conflict: true } : {}),
        ...(record.fromTool === true ? { fromTool: true } : {}),
    };
}

/** Fills fields an older file may lack, so the reducer never meets `undefined`. */
function normalize(state: AgentSessionState): AgentSessionState {
    // #587: subagents end with the agent's process, so a stored list is dropped.
    // #586: suggested prompts are never history (an older build may have stored some).
    const { worktree: storedWorktree, sync: storedSync, historyPending: _history, forkable: storedForkableIds, forkedFrom: storedForkedFrom, subagents: _subagents, promptSuggestions: _suggestions, connection: _connection, ...rest } = state;
    const worktree = worktreeOf(storedWorktree);
    const sync = syncOf(storedSync);
    // #531: cursors die with the agent, so only the latest message stays forkable.
    const forkable = Array.isArray(rest.items) ? storedForkable(rest.items, Array.isArray(storedForkableIds) ? storedForkableIds.filter((id): id is string => typeof id === 'string') : undefined) : undefined;
    const forkedFrom = storedForkedFrom && typeof storedForkedFrom === 'object' && isSessionId(storedForkedFrom.sessionId) && typeof storedForkedFrom.title === 'string'
        ? { sessionId: storedForkedFrom.sessionId, title: storedForkedFrom.title }
        : undefined;
    return settled({
        ...rest,
        ...(worktree ? { worktree } : {}),
        ...(sync ? { sync } : {}),
        ...(forkable ? { forkable } : {}),
        ...(forkedFrom ? { forkedFrom } : {}),
        agentName: typeof state.agentName === 'string' ? state.agentName : state.agentRef,
        workspaceRoot: typeof state.workspaceRoot === 'string' ? state.workspaceRoot : null,
        createdAt: typeof state.createdAt === 'string' ? state.createdAt : state.updatedAt,
        unread: state.unread === true,
        pendingChanges: typeof state.pendingChanges === 'number' ? state.pendingChanges : 0,
        plan: Array.isArray(state.plan) ? state.plan : [],
        commands: Array.isArray(state.commands) ? state.commands : [],
        modes: state.modes ?? null,
        configOptions: Array.isArray(state.configOptions) ? state.configOptions : [],
        usage: state.usage ?? null,
        agentSessionId: typeof state.agentSessionId === 'string' ? state.agentSessionId : null,
        ...(state.historyPending === true ? { historyPending: true } : {}),
        // #431: Remote Control ends with the agent, so a chat read from disk is never connected.
        ...(state.remoteControl && typeof state.remoteControl === 'object' ? { remoteControl: { available: state.remoteControl.available === true, active: false, url: null } } : {}),
    });
}

export class SessionStore {
    private readonly dir: string;
    private readonly debounceMs: number;
    private readonly pending = new Map<string, { state: AgentSessionState; timer: ReturnType<typeof setTimeout> }>();
    private writing: Promise<void> = Promise.resolve();
    private projectsCache: ProjectEntry[] | null = null;
    /** What the chat list shows of each stored chat, by file: a chat is read again only when its file changed. */
    private readonly summaries = new Map<string, { readonly mtimeMs: number; readonly size: number; readonly chat: StoredChat }>();

    constructor(dir: string, options: { readonly debounceMs?: number } = {}) {
        this.dir = dir;
        this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    }

    private fileOf(root: string, id: string): string {
        return path.join(this.dir, projectKey(root), `${id}.json`);
    }

    /** Saves a chat, at most once per debounce period while it keeps changing. */
    save(state: AgentSessionState): void {
        if (!state.workspaceRoot || !isSessionId(state.id)) {
            return;
        }
        const existing = this.pending.get(state.id);
        if (existing) {
            existing.state = state;
            return;
        }
        const timer = setTimeout(() => void this.flush(state.id), this.debounceMs);
        timer.unref?.();
        this.pending.set(state.id, { state, timer });
    }

    /** Writes a chat now (and any debounced write of it). */
    async saveNow(state: AgentSessionState): Promise<void> {
        const existing = this.pending.get(state.id);
        if (existing) {
            clearTimeout(existing.timer);
            this.pending.delete(state.id);
        }
        await this.write(state);
    }

    /** Writes a chat's debounced change now; every chat when `id` is omitted. */
    async flush(id?: string): Promise<void> {
        const ids = id === undefined ? [...this.pending.keys()] : [id];
        const writes: Promise<void>[] = [];
        for (const key of ids) {
            const entry = this.pending.get(key);
            if (!entry) {
                continue;
            }
            clearTimeout(entry.timer);
            this.pending.delete(key);
            writes.push(this.write(entry.state));
        }
        await Promise.all(writes);
        await this.writing;
    }

    private write(state: AgentSessionState): Promise<void> {
        const root = state.workspaceRoot;
        if (!root) {
            return Promise.resolve();
        }
        // #586: the agent's suggested prompts are live only, never history.
        const { promptSuggestions: _live, connection: _connection, ...stored } = state;
        const text = `${JSON.stringify(stored)}\n`;
        this.writing = this.writing.catch(() => undefined).then(async () => {
            const file = this.fileOf(root, state.id);
            await replaceFile(file, text);
            this.summaries.delete(file);
            await this.touchProject(root, state.updatedAt);
        });
        return this.writing;
    }

    async load(root: string, id: string): Promise<AgentSessionState | null> {
        if (!isSessionId(id)) {
            return null;
        }
        const pending = this.pending.get(id);
        if (pending && pending.state.workspaceRoot === root) {
            return pending.state;
        }
        try {
            const parsed: unknown = JSON.parse(await fs.promises.readFile(this.fileOf(root, id), 'utf8'));
            return isState(parsed) ? normalize({ ...parsed, workspaceRoot: root }) : null;
        } catch {
            return null;
        }
    }

    /** Finds a chat in any known project, `preferredRoot` first. */
    async find(id: string, preferredRoot: string | null): Promise<AgentSessionState | null> {
        const roots = (await this.projects()).map((project) => project.root);
        const ordered = preferredRoot ? [preferredRoot, ...roots.filter((root) => root !== preferredRoot)] : roots;
        for (const root of ordered) {
            const state = await this.load(root, id);
            if (state) {
                return state;
            }
        }
        return null;
    }

    async remove(root: string, id: string): Promise<void> {
        const pending = this.pending.get(id);
        if (pending) {
            clearTimeout(pending.timer);
            this.pending.delete(id);
        }
        await this.writing.catch(() => undefined);
        const file = this.fileOf(root, id);
        await fs.promises.rm(file, { force: true });
        this.summaries.delete(file);
    }

    /** The ids of one project's chats: its files, and the chats not written yet. */
    private async idsOf(root: string): Promise<Set<string>> {
        let names: string[];
        try {
            names = await fs.promises.readdir(path.join(this.dir, projectKey(root)));
        } catch {
            names = [];
        }
        const ids = new Set(names.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).filter(isSessionId));
        for (const entry of this.pending.values()) {
            if (entry.state.workspaceRoot === root) {
                ids.add(entry.state.id);
            }
        }
        return ids;
    }

    /** The chats of one project, newest first. */
    async list(root: string): Promise<SessionSummary[]> {
        return (await this.chats(root))
            .map((chat) => chat.summary)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }

    /** The chats of one project, in no particular order, without keeping their transcripts in memory. */
    async chats(root: string): Promise<StoredChat[]> {
        const chats = await Promise.all([...await this.idsOf(root)].map((id) => this.chatOf(root, id)));
        return chats.filter((chat): chat is StoredChat => chat !== null);
    }

    private async chatOf(root: string, id: string): Promise<StoredChat | null> {
        const file = this.fileOf(root, id);
        const stat = this.pending.has(id) ? null : await fs.promises.stat(file).catch(() => null);
        const known = this.summaries.get(file);
        if (stat && known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) {
            return known.chat;
        }
        const state = await this.load(root, id);
        const chat = state ? { summary: summarize(state), agentSessionId: state.agentSessionId } : null;
        // A chat saved while it was being read is not kept: the next list reads what was written.
        if (stat && chat && !this.pending.has(id)) {
            this.summaries.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, chat });
        }
        return chat;
    }

    /** The projects `listProjects` shows: `currentRoot` first, then the others by last use, at most `MAX_PROJECTS`. */
    private async recentRoots(currentRoot: string | null): Promise<{ root: string; name: string; current: boolean }[]> {
        const known = await this.projects();
        const others = known.filter((project) => project.root !== currentRoot).sort((a, b) => b.lastUsed.localeCompare(a.lastUsed));
        const roots: { root: string; name: string; current: boolean }[] = [];
        if (currentRoot) {
            roots.push({ root: currentRoot, name: path.basename(currentRoot) || currentRoot, current: true });
        }
        for (const project of others) {
            roots.push({ root: project.root, name: project.name, current: false });
        }
        return roots.slice(0, MAX_PROJECTS);
    }

    /**
     * #538: every chat of the projects `listProjects` shows, read one file at a
     * time (so a search can stop between two), in no particular order.
     */
    async *states(currentRoot: string | null): AsyncGenerator<AgentSessionState> {
        await this.writing.catch(() => undefined);
        for (const project of await this.recentRoots(currentRoot)) {
            for (const id of await this.idsOf(project.root)) {
                const state = await this.load(project.root, id);
                if (state) {
                    yield state;
                }
            }
        }
    }

    /** Recent projects and their chats: `currentRoot` first, then the others by last use, at most `MAX_PROJECTS`. */
    async listProjects(currentRoot: string | null, overrides?: (summary: SessionSummary) => SessionSummary): Promise<ProjectSessions[]> {
        await this.writing.catch(() => undefined);
        const result: ProjectSessions[] = [];
        for (const project of await this.recentRoots(currentRoot)) {
            const sessions = await this.list(project.root);
            if (!project.current && sessions.length === 0) {
                continue;
            }
            result.push({ ...project, sessions: overrides ? sessions.map(overrides) : sessions });
        }
        return result;
    }

    private async projects(): Promise<ProjectEntry[]> {
        if (this.projectsCache) {
            return this.projectsCache;
        }
        try {
            const parsed: unknown = JSON.parse(await fs.promises.readFile(path.join(this.dir, 'projects.json'), 'utf8'));
            this.projectsCache = Array.isArray(parsed)
                ? parsed.filter((entry): entry is ProjectEntry => !!entry && typeof entry === 'object' && typeof (entry as ProjectEntry).root === 'string' && typeof (entry as ProjectEntry).name === 'string' && typeof (entry as ProjectEntry).lastUsed === 'string')
                : [];
        } catch {
            this.projectsCache = [];
        }
        return this.projectsCache;
    }

    private async touchProject(root: string, at: string): Promise<void> {
        const projects = await this.projects();
        const existing = projects.find((project) => project.root === root);
        if (existing && existing.lastUsed >= at) {
            return;
        }
        const next = [{ root, name: path.basename(root) || root, lastUsed: at }, ...projects.filter((project) => project.root !== root)]
            .sort((a, b) => b.lastUsed.localeCompare(a.lastUsed))
            .slice(0, 100);
        this.projectsCache = next;
        await replaceFile(path.join(this.dir, 'projects.json'), `${JSON.stringify(next, null, 2)}\n`);
    }
}
