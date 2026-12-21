import { getLocale, t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { AgentView, ProjectSessions, SessionStatus, SessionSummary } from '../../shared/agentSession.ts';
import { searchProjects } from './chatSearch.ts';
import { preferredAgentRef } from '../../shared/workbenchPreferences.ts';
import {
    adjacentSession, applyInboxView, compareNeedsYou, needsYouReason, nextNeedingInput, type InboxFilter, type InboxSort, type InboxView, type NeedsYouReason, type SessionSnooze,
} from '@codexr/core/agent-board/sessionInbox';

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

/** Why a chat is in the pinned "Needs you" group (#508): the shared rule of core/agent-board/sessionInbox (#942). */
export { needsYouReason, type NeedsYouReason };

export interface NeedsYouEntry {
    readonly project: ProjectSessions;
    readonly session: SessionSummary;
    readonly reason: NeedsYouReason;
}

/**
 * #508: the chats that wait for the person, across projects, in the shared
 * order (#942): approvals, then failures, then unread; newest first within
 * each. A snoozed chat is left out until its snooze ends.
 */
export function needsYou(projects: readonly ProjectSessions[]): NeedsYouEntry[] {
    const entries: NeedsYouEntry[] = [];
    for (const project of projects) {
        for (const session of project.sessions) {
            const reason = session.snooze ? null : needsYouReason(session);
            if (reason) {
                entries.push({ project, session, reason });
            }
        }
    }
    return entries.sort((a, b) => compareNeedsYou(a.session, b.session));
}

/**
 * #508/#942: the chat "Next Chat Needing Input" opens: the one after
 * `activeId` in the "Needs you" order, wrapping round; the most urgent one
 * when the active chat is not in the group (or, with `previousOrder`, the one
 * after it in the order seen last time: opening a chat reads it and it leaves
 * the group). Null when no other chat needs the person.
 */
export function nextAttention(projects: readonly ProjectSessions[], activeId: string | null, previousOrder: readonly string[] = []): NeedsYouEntry | null {
    const entries = needsYou(projects);
    const next = nextNeedingInput(entries.map((entry) => entry.session), activeId, previousOrder);
    return entries.find((entry) => entry.session === next) ?? null;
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
            // #942: a snoozed chat does not call for the person until its snooze ends.
            if (session.snooze) {
                continue;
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

// ---- #942 (M1): the inbox: filter, sort, snooze, cycling -------------------------

/** #942: the filter and sort of the chats list, kept per user in the renderer's storage. */
export const INBOX_VIEW_KEY = 'codexr.agentFirst.chatsView';

const FILTER_LABELS: Readonly<Record<InboxFilter, MessageKey>> = {
    all: 'chats.filter.all',
    'needs-you': 'chats.filter.needsYou',
    working: 'chats.filter.working',
    done: 'chats.filter.done',
};
const SORT_LABELS: Readonly<Record<InboxSort, MessageKey>> = {
    activity: 'chats.sort.activity',
    name: 'chats.sort.name',
};

export function filterLabel(filter: InboxFilter): string {
    return t(FILTER_LABELS[filter]);
}

export function sortLabel(sort: InboxSort): string {
    return t(SORT_LABELS[sort]);
}

/** A project's chats as its list shows them: snoozed ones out, then the view's filter and sort. */
export function visibleSessions(project: ProjectSessions, view: InboxView): SessionSummary[] {
    return applyInboxView(project.sessions.filter((session) => !session.snooze), view);
}

export interface SnoozedEntry {
    readonly project: ProjectSessions;
    readonly session: SessionSummary;
    readonly snooze: SessionSnooze;
}

/** #942: the snoozed chats of every project, the one that wakes first on top ("until it changes" last). */
export function snoozedSessions(projects: readonly ProjectSessions[]): SnoozedEntry[] {
    const entries: SnoozedEntry[] = [];
    for (const project of projects) {
        for (const session of project.sessions) {
            if (session.snooze) {
                entries.push({ project, session, snooze: session.snooze });
            }
        }
    }
    const wake = (entry: SnoozedEntry): number => (entry.snooze.until === null ? Number.POSITIVE_INFINITY : Date.parse(entry.snooze.until) || 0);
    return entries.sort((a, b) => wake(a) - wake(b) || b.session.updatedAt.localeCompare(a.session.updatedAt));
}

/** #942: until when a chat is snoozed, in words: "until it changes", "until 15:40", "until tomorrow, 08:00". */
export function snoozeText(snooze: SessionSnooze, now: Date, locale: string = getLocale()): string {
    if (snooze.until === null) {
        return t('chats.snooze.untilChange');
    }
    const until = new Date(snooze.until);
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(until);
    const day = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const days = Math.round((day(until) - day(now)) / 86_400_000);
    if (days <= 0) {
        return t('chats.snooze.untilTime', { time });
    }
    if (days === 1) {
        return t('chats.snooze.untilTomorrow', { time });
    }
    return t('chats.snooze.untilDate', { date: new Intl.DateTimeFormat(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(until) });
}

/**
 * #942: the chat Ctrl+[ / Ctrl+] opens: the previous or next one of the
 * window's own project as its list shows it (filter, sort, snoozed out),
 * wrapping round. Null when there is no other.
 */
export function cycleChat(projects: readonly ProjectSessions[], view: InboxView, activeId: string | null, step: 1 | -1): string | null {
    const project = projects.find((candidate) => candidate.current);
    return project ? adjacentSession(visibleSessions(project, view).map((session) => session.id), activeId, step) : null;
}
