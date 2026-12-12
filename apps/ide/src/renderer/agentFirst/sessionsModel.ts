import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { AgentView, ProjectSessions, SessionStatus, SessionSummary } from '../../shared/agentSession.ts';
import { searchProjects } from './chatSearch.ts';
import { preferredAgentRef } from '../../shared/workbenchPreferences.ts';

/**
 * Pure helpers of the sessions sidebar (AF7, #272): filtering chats by a
 * search, the label and order of statuses, short relative times. No DOM.
 */

/**
 * The projects whose name or chats match the query (titles and agents, case-
 * and accent-insensitive, #538); a matching project keeps all its chats.
 * The transcripts are searched in main: see `chatSearch.ts`.
 */
export function filterProjects(projects: readonly ProjectSessions[], query: string): ProjectSessions[] {
    return searchProjects(projects, query, null).projects;
}

/** What the status dot means, for its tooltip and screen readers. */
export function statusLabel(session: Pick<SessionSummary, 'status' | 'unread'>): string {
    const base: Record<SessionStatus, MessageKey> = {
        idle: 'chats.status.idle',
        running: 'chats.status.running',
        awaiting: 'chats.status.awaiting',
        error: 'chats.status.error',
    };
    return t(session.unread && session.status === 'idle' ? 'chats.status.unread' : base[session.status]);
}

/** "now", "5 min", "3 h", "2 d", or a date for older chats (in the IDE's language). */
export function shortTime(iso: string, nowMs: number): string {
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) {
        return '';
    }
    const seconds = Math.max(0, Math.round((nowMs - then) / 1000));
    if (seconds < 60) {
        return t('chats.time.now');
    }
    if (seconds < 3600) {
        return t('chats.time.minutes', { count: Math.floor(seconds / 60) });
    }
    if (seconds < 86_400) {
        return t('chats.time.hours', { count: Math.floor(seconds / 3600) });
    }
    if (seconds < 7 * 86_400) {
        return t('chats.time.days', { count: Math.floor(seconds / 86_400) });
    }
    return new Date(then).toISOString().slice(0, 10);
}

/** Why a chat is in the pinned "Needs you" group (#508), most urgent first. */
export type NeedsYouReason = 'awaiting' | 'failed' | 'unread';
const REASON_RANK: Readonly<Record<NeedsYouReason, number>> = { awaiting: 0, failed: 1, unread: 2 };

export interface NeedsYouEntry {
    readonly project: ProjectSessions;
    readonly session: SessionSummary;
    readonly reason: NeedsYouReason;
}

/**
 * Why the chat needs the person, or null. An approval always does; a failed
 * or finished turn does until the chat is read (a failed chat keeps its
 * status until its next turn, and would otherwise stay pinned for good).
 */
export function needsYouReason(session: Pick<SessionSummary, 'status' | 'unread'>): NeedsYouReason | null {
    if (session.status === 'awaiting') {
        return 'awaiting';
    }
    if (!session.unread) {
        return null;
    }
    return session.status === 'error' ? 'failed' : 'unread';
}

/** #508: the chats that wait for the person, across projects: approvals, then failures, then unread; newest first within each. */
export function needsYou(projects: readonly ProjectSessions[]): NeedsYouEntry[] {
    const entries: NeedsYouEntry[] = [];
    for (const project of projects) {
        for (const session of project.sessions) {
            const reason = needsYouReason(session);
            if (reason) {
                entries.push({ project, session, reason });
            }
        }
    }
    const time = (entry: NeedsYouEntry): number => Date.parse(entry.session.updatedAt) || 0;
    return entries.sort((a, b) => REASON_RANK[a.reason] - REASON_RANK[b.reason] || time(b) - time(a));
}

/**
 * #508: the chat "Next Chat Needing Attention" opens: the one after
 * `activeId` in the "Needs you" order, wrapping round; the most urgent one
 * when the active chat is not in the group. Null when no other chat needs the person.
 */
export function nextAttention(projects: readonly ProjectSessions[], activeId: string | null): NeedsYouEntry | null {
    const entries = needsYou(projects);
    const at = activeId === null ? -1 : entries.findIndex((entry) => entry.session.id === activeId);
    if (at === -1) {
        return entries[0] ?? null;
    }
    return entries.length < 2 ? null : entries[(at + 1) % entries.length] ?? null;
}

export interface AttentionCounts {
    readonly running: number;
    /** Waiting for an approval. */
    readonly waiting: number;
    /** Any chat with something not seen yet. */
    readonly unread: number;
    /** Failed and not read yet. */
    readonly failed: number;
    /** Finished and not read yet. */
    readonly done: number;
    /** The chats of the "Needs you" group (the Chats activity badge). */
    readonly needsYou: number;
}

/** How many chats across all projects are working, and how many wait for the person. */
export function attentionCounts(projects: readonly ProjectSessions[]): AttentionCounts {
    let running = 0;
    let waiting = 0;
    let unread = 0;
    let failed = 0;
    let done = 0;
    let pinned = 0;
    for (const project of projects) {
        for (const session of project.sessions) {
            if (session.status === 'running') {
                running += 1;
            }
            const reason = needsYouReason(session);
            if (reason) {
                pinned += 1;
            }
            if (reason === 'awaiting') {
                waiting += 1;
            } else if (reason === 'failed') {
                failed += 1;
            } else if (reason === 'unread' && session.status === 'idle') {
                done += 1;
            }
            if (session.unread) {
                unread += 1;
            }
        }
    }
    return { running, waiting, unread, failed, done, needsYou: pinned };
}

/** #508: the status-bar text, "Agents: 1 working, 2 waiting for you, 3 done"; empty when nothing is going on. */
export function attentionText(counts: Pick<AttentionCounts, 'running' | 'waiting' | 'failed' | 'done'>): string {
    const part = (count: number, one: MessageKey, many: MessageKey): string[] => (count <= 0 ? [] : [count === 1 ? t(one) : t(many, { count })]);
    const parts = [
        ...part(counts.running, 'chats.attention.workingOne', 'chats.attention.workingMany'),
        ...part(counts.waiting, 'chats.attention.waitingOne', 'chats.attention.waitingMany'),
        ...part(counts.failed, 'chats.attention.failedOne', 'chats.attention.failedMany'),
        ...part(counts.done, 'chats.attention.doneOne', 'chats.attention.doneMany'),
    ];
    return parts.length === 0 ? '' : t('chats.attention.text', { parts: parts.join(', ') });
}

/** #508: the collapsed projects, as stored (a JSON array of folder paths); anything else reads as none. */
export function parseCollapsed(raw: string | null): Set<string> {
    if (!raw) {
        return new Set();
    }
    try {
        const value: unknown = JSON.parse(raw);
        return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
    } catch {
        return new Set();
    }
}

export function serializeCollapsed(roots: ReadonlySet<string>): string {
    return JSON.stringify([...roots].sort());
}

/** #509: Up/Down/Home/End move the focus among `count` rows; null for any other key (or no rows). */
export function rovingIndex(key: string, index: number, count: number): number | null {
    if (count <= 0) {
        return null;
    }
    switch (key) {
        case 'ArrowDown':
            return Math.min(count - 1, index + 1);
        case 'ArrowUp':
            return Math.max(0, index - 1);
        case 'Home':
            return 0;
        case 'End':
            return count - 1;
        default:
            return null;
    }
}

/**
 * #509: after the list is drawn again, the row that gets the focus back: the
 * same one (by its key) if it is still there, else the row now at the place it
 * had (the next one, as after a deletion), else none.
 */
export function focusAfterRender(previous: { readonly key: string; readonly index: number } | null, keys: readonly string[]): string | null {
    if (!previous || keys.length === 0) {
        return null;
    }
    if (keys.includes(previous.key)) {
        return previous.key;
    }
    return keys[Math.min(Math.max(0, previous.index), keys.length - 1)] ?? null;
}

/**
 * The agent a new chat uses by default: the one the agents.defaultAgent
 * setting names (#713) if it is usable, else the last one used if still
 * usable, else the first usable one.
 */
export function defaultAgent(agents: readonly AgentView[], lastUsed: string | null, preferred = ''): AgentView | null {
    const usable = agents.filter((agent) => agent.kind === 'acp' && agent.availability !== 'missing');
    const named = preferredAgentRef(preferred, usable);
    return usable.find((agent) => agent.ref === named) ?? usable.find((agent) => agent.ref === lastUsed) ?? usable.find((agent) => agent.kind === 'acp') ?? usable[0] ?? null;
}

/** A short description of an agent's state for the agents list. */
export function availabilityLabel(agent: AgentView): string {
    switch (agent.availability) {
        case 'missing':
            return t('agent.availability.missing');
        case 'available':
            // #313: a local model is not installed by the IDE; it is known, and checked by starting it.
            return agent.local ? t('agent.availability.added') : t('agent.availability.installed');
        case 'ready':
            return t('agent.availability.ready');
        case 'needs-login':
            return t('agent.availability.needsLogin');
        case 'error':
            return t('agent.availability.error');
    }
}

/** #719: an agent's detail with the manual install command (`npm install ...`) apart, to show it as code. */
export function splitCommand(detail: string): { text: string; command: string | null } {
    const match = /^(.*?)\s*((?:npm|npx|pnpm|yarn|brew|pip|pipx|uv) (?:install|add|i) \S.*)$/s.exec(detail);
    return match ? { text: match[1] ?? detail, command: (match[2] ?? '').replace(/[.\s]+$/, '') } : { text: detail, command: null };
}
