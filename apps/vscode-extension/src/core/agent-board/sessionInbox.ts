/**
 * #942 (M1): the session inbox rules, shared by the Code-XR IDE's chats list
 * and the VS Code extension's agent sessions: what "needs you" means, the
 * order "Go to the next chat needing input" walks, the filter and sort of a
 * chats list, cycling through the chats shown, and snoozing a chat (when a
 * snooze ends).
 *
 * Pure: no `vscode`, no Node, no DOM and no runtime imports. The types are
 * structural, so each host passes its own session summaries.
 */

/** A chat's state, as the IDE's `SessionStatus` (and `BoardSessionStatus`). */
export type InboxStatus = 'idle' | 'running' | 'awaiting' | 'error';

/** What the inbox needs of a chat. */
export interface InboxSession {
    readonly id: string;
    readonly title: string;
    readonly status: InboxStatus;
    /** Something happened that the person has not seen yet. */
    readonly unread: boolean;
    /** ISO time of its last activity. */
    readonly updatedAt: string;
}

/** Why a chat needs the person, most urgent first: an approval, a failed turn, a finished turn not read yet. */
export type NeedsYouReason = 'awaiting' | 'failed' | 'unread';

const REASON_RANK: Readonly<Record<NeedsYouReason, number>> = { awaiting: 0, failed: 1, unread: 2 };

/**
 * Why the chat needs the person, or null. An approval always does; a failed
 * or finished turn does until the chat is read (a failed chat keeps its
 * status until its next turn, and would otherwise need the person for good).
 */
export function needsYouReason(session: Pick<InboxSession, 'status' | 'unread'>): NeedsYouReason | null {
    if (session.status === 'awaiting') {
        return 'awaiting';
    }
    if (!session.unread) {
        return null;
    }
    return session.status === 'error' ? 'failed' : 'unread';
}

function timeOf(iso: string): number {
    const value = Date.parse(iso);
    return Number.isFinite(value) ? value : 0;
}

function byId(a: Pick<InboxSession, 'id'>, b: Pick<InboxSession, 'id'>): number {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The "needs you" order: approvals, then failures, then unread; newest first within each; never ties. */
export function compareNeedsYou(a: InboxSession, b: InboxSession): number {
    const rank = (session: InboxSession): number => {
        const reason = needsYouReason(session);
        return reason === null ? 3 : REASON_RANK[reason];
    };
    return rank(a) - rank(b) || timeOf(b.updatedAt) - timeOf(a.updatedAt) || byId(a, b);
}

/** The chats that need the person, in the order the next-chat command walks them. */
export function needingInput<T extends InboxSession>(sessions: readonly T[]): T[] {
    return sessions.filter((session) => needsYouReason(session) !== null).sort(compareNeedsYou);
}

/**
 * The chat "Go to the next chat needing input" opens: the one after
 * `activeId` in the "needs you" order, wrapping round; the most urgent one
 * when the active chat does not need the person. Null when no other chat does.
 *
 * Opening a failed or finished chat reads it, so it leaves the order. With
 * `previousOrder` (the order the walk saw last time), a walk that started on
 * such a chat goes on after it instead of starting over from the top.
 */
export function nextNeedingInput<T extends InboxSession>(sessions: readonly T[], activeId: string | null, previousOrder: readonly string[] = []): T | null {
    const entries = needingInput(sessions);
    const at = activeId === null ? -1 : entries.findIndex((entry) => entry.id === activeId);
    if (at !== -1) {
        return entries.length < 2 ? null : entries[(at + 1) % entries.length] ?? null;
    }
    return afterInPreviousOrder(entries, activeId, previousOrder) ?? entries[0] ?? null;
}

/** The first of `entries` that came after `activeId` in `previousOrder`, wrapping round; null when `activeId` was not in it. */
function afterInPreviousOrder<T extends InboxSession>(entries: readonly T[], activeId: string | null, previousOrder: readonly string[]): T | null {
    const was = activeId === null ? -1 : previousOrder.indexOf(activeId);
    if (was === -1) {
        return null;
    }
    const rotated = [...previousOrder.slice(was + 1), ...previousOrder.slice(0, was)];
    for (const id of rotated) {
        const found = entries.find((entry) => entry.id === id);
        if (found) {
            return found;
        }
    }
    return null;
}

// ---- Filter and sort ----------------------------------------------------------

/** Which chats a list shows: every one, the ones that need the person, the working ones, the finished ones. */
export type InboxFilter = 'all' | 'needs-you' | 'working' | 'done';
export const INBOX_FILTERS: readonly InboxFilter[] = ['all', 'needs-you', 'working', 'done'];

/** By last activity (newest first) or by name. */
export type InboxSort = 'activity' | 'name';
export const INBOX_SORTS: readonly InboxSort[] = ['activity', 'name'];

export interface InboxView {
    readonly filter: InboxFilter;
    readonly sort: InboxSort;
}

export const DEFAULT_INBOX_VIEW: InboxView = { filter: 'all', sort: 'activity' };

/** Whether the chat shows under `filter`. "Done" is every chat whose turn ended (read or not, failed or not). */
export function matchesInboxFilter(session: Pick<InboxSession, 'status' | 'unread'>, filter: InboxFilter): boolean {
    switch (filter) {
        case 'needs-you':
            return needsYouReason(session) !== null;
        case 'working':
            return session.status === 'running';
        case 'done':
            return session.status === 'idle' || session.status === 'error';
        default:
            return true;
    }
}

/** Newest first, or by title (case- and accent-insensitive); ties by id, so the order never flickers. */
export function compareInbox(a: InboxSession, b: InboxSession, sort: InboxSort): number {
    if (sort === 'name') {
        return a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }) || timeOf(b.updatedAt) - timeOf(a.updatedAt) || byId(a, b);
    }
    return timeOf(b.updatedAt) - timeOf(a.updatedAt) || byId(a, b);
}

/** The chats a list shows, filtered and sorted. */
export function applyInboxView<T extends InboxSession>(sessions: readonly T[], view: InboxView): T[] {
    return sessions.filter((session) => matchesInboxFilter(session, view.filter)).sort((a, b) => compareInbox(a, b, view.sort));
}

/** A stored view; anything unknown reads as the default. */
export function parseInboxView(raw: string | null | undefined): InboxView {
    if (!raw) {
        return DEFAULT_INBOX_VIEW;
    }
    try {
        const value: unknown = JSON.parse(raw);
        const record = value && typeof value === 'object' ? value as Partial<Record<keyof InboxView, unknown>> : {};
        return {
            filter: INBOX_FILTERS.includes(record.filter as InboxFilter) ? record.filter as InboxFilter : DEFAULT_INBOX_VIEW.filter,
            sort: INBOX_SORTS.includes(record.sort as InboxSort) ? record.sort as InboxSort : DEFAULT_INBOX_VIEW.sort,
        };
    } catch {
        return DEFAULT_INBOX_VIEW;
    }
}

export function serializeInboxView(view: InboxView): string {
    return JSON.stringify({ filter: view.filter, sort: view.sort });
}

/**
 * The chat `step` places away from `activeId` in `ids` (the list as shown),
 * wrapping round: the first (next) or the last (previous) when the active
 * chat is not in the list. Null for an empty list or a list of only the active chat.
 */
export function adjacentSession(ids: readonly string[], activeId: string | null, step: 1 | -1): string | null {
    if (ids.length === 0) {
        return null;
    }
    const at = activeId === null ? -1 : ids.indexOf(activeId);
    if (at === -1) {
        return (step === 1 ? ids[0] : ids[ids.length - 1]) ?? null;
    }
    if (ids.length < 2) {
        return null;
    }
    return ids[(at + step + ids.length) % ids.length] ?? null;
}

// ---- Snooze -------------------------------------------------------------------

/** For an hour, until tomorrow morning, or until the chat's state changes. */
export type SnoozeKind = 'hour' | 'tomorrow' | 'change';
export const SNOOZE_KINDS: readonly SnoozeKind[] = ['hour', 'tomorrow', 'change'];

/** The hour of the day (local time) "until tomorrow" ends at. */
export const SNOOZE_MORNING_HOUR = 8;

/**
 * A snoozed chat: when it was snoozed, until when (null: until its state
 * changes), and the state it had then, which `snoozeEnded` compares with.
 * Kept by the host beside its own session list, never in the agent's session.
 */
export interface SessionSnooze {
    readonly kind: SnoozeKind;
    readonly at: string;
    readonly until: string | null;
    readonly reason: NeedsYouReason | null;
    readonly updatedAt: string;
}

/** When a snooze of `kind` started at `now` ends (local time for "tomorrow"); null for "until it changes". */
export function snoozeUntil(kind: SnoozeKind, now: Date): string | null {
    if (kind === 'hour') {
        return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
    }
    if (kind === 'tomorrow') {
        const morning = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, SNOOZE_MORNING_HOUR, 0, 0, 0);
        return morning.toISOString();
    }
    return null;
}

export function createSnooze(session: Pick<InboxSession, 'status' | 'unread' | 'updatedAt'>, kind: SnoozeKind, now: Date): SessionSnooze {
    return { kind, at: now.toISOString(), until: snoozeUntil(kind, now), reason: needsYouReason(session), updatedAt: session.updatedAt };
}

/**
 * Whether the snooze is over: its time passed, or the chat changed into a
 * state that needs the person (it finished, failed or asks for an approval)
 * since it was snoozed. A chat snoozed while it already needed the person
 * comes back only when something new happens in it.
 */
export function snoozeEnded(snooze: SessionSnooze, session: Pick<InboxSession, 'status' | 'unread' | 'updatedAt'>, now: Date): boolean {
    if (snooze.until !== null && timeOf(snooze.until) <= now.getTime()) {
        return true;
    }
    const reason = needsYouReason(session);
    if (reason === null) {
        return false;
    }
    return reason !== snooze.reason || timeOf(session.updatedAt) > timeOf(snooze.updatedAt);
}

/** The earliest time one of these snoozes ends by the clock, or null when none has a time. */
export function nextSnoozeWake(snoozes: Iterable<SessionSnooze>): string | null {
    let earliest: string | null = null;
    for (const snooze of snoozes) {
        if (snooze.until !== null && (earliest === null || timeOf(snooze.until) < timeOf(earliest))) {
            earliest = snooze.until;
        }
    }
    return earliest;
}

const SNOOZE_REASONS: readonly (NeedsYouReason | null)[] = [null, 'awaiting', 'failed', 'unread'];

function isSnoozeShape(record: Partial<Record<keyof SessionSnooze, unknown>>): boolean {
    return SNOOZE_KINDS.includes(record.kind as SnoozeKind)
        && SNOOZE_REASONS.includes(record.reason as NeedsYouReason | null)
        && typeof record.at === 'string'
        && typeof record.updatedAt === 'string'
        && (record.until === null || typeof record.until === 'string');
}

/** A stored snooze, or null when it is malformed. */
export function parseSnooze(value: unknown): SessionSnooze | null {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const record = value as Partial<Record<keyof SessionSnooze, unknown>>;
    if (!isSnoozeShape(record)) {
        return null;
    }
    const snooze = record as SessionSnooze;
    return { kind: snooze.kind, at: snooze.at, until: snooze.until, reason: snooze.reason, updatedAt: snooze.updatedAt };
}

// ---- Sessions known only by their activity ------------------------------------------

/**
 * A session a host knows only from the agent's own history (the VS Code
 * extension reads Claude Code and Codex transcripts): its last activity, and
 * whether the agent still writes to it. No approval state is in the history.
 */
export interface ActivitySession {
    readonly id: string;
    readonly label: string;
    /** Milliseconds since the epoch. */
    readonly updatedAt: number;
    readonly live: boolean;
}

/**
 * When the person last looked at each session (milliseconds), and the time
 * the host started keeping track: older activity counts as seen, so a first
 * run does not flag every past session.
 */
export interface SeenSessions {
    readonly since: number;
    readonly seen: Readonly<Record<string, number>>;
}

/**
 * Those sessions as inbox chats: a live one is working; a finished one is
 * unread while it changed after the person last looked at it.
 */
export function activityInbox(sessions: readonly ActivitySession[], seen: SeenSessions): InboxSession[] {
    return sessions.map((session) => {
        const lastSeen = Math.max(seen.since, seen.seen[session.id] ?? 0);
        return {
            id: session.id,
            title: session.label,
            status: session.live ? 'running' : 'idle',
            unread: !session.live && session.updatedAt > lastSeen,
            updatedAt: new Date(session.updatedAt).toISOString(),
        };
    });
}

/** The stored seen-state, or a fresh one that starts at `now`. Entries of sessions that no longer exist are not pruned here. */
export function parseSeenSessions(value: unknown, now: number): SeenSessions {
    if (!value || typeof value !== 'object') {
        return { since: now, seen: {} };
    }
    const record = value as { since?: unknown; seen?: unknown };
    const seen: Record<string, number> = {};
    if (record.seen && typeof record.seen === 'object') {
        for (const [id, at] of Object.entries(record.seen as Record<string, unknown>)) {
            if (typeof at === 'number' && Number.isFinite(at)) {
                seen[id] = at;
            }
        }
    }
    return { since: typeof record.since === 'number' && Number.isFinite(record.since) ? record.since : now, seen };
}

/** Marks a session seen at `at`, keeping at most `limit` entries (the most recent). */
export function markSessionSeen(state: SeenSessions, id: string, at: number, limit = 200): SeenSessions {
    const entries = Object.entries({ ...state.seen, [id]: at }).sort((a, b) => b[1] - a[1]).slice(0, limit);
    return { since: state.since, seen: Object.fromEntries(entries) };
}
