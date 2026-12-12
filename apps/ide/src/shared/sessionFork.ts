import { startsTurn, type TranscriptItem } from './agentSession.ts';

/**
 * #531 (O28): "Fork from here" on one of the person's messages. Pure rules,
 * shared by main (which forks) and the renderer (which offers the action and
 * asks before files are restored).
 *
 * What a fork from message M is: a new chat whose history is everything up
 * to and including M's turn (M and the agent's answer to it), continued by the
 * agent from there. With ACP that is `session/fork` (unstable, advertised as
 * `agentCapabilities.sessionCapabilities.fork`):
 * - without a cursor the agent forks the whole session, which is exactly a
 *   fork from the latest message, so that is the only message offered;
 * - with a session cursor (unstable "session cursors" RFD) the new history
 *   is the source's history before the cursor. The cursor that sits right
 *   before the message after M (`user_message` anchor, position `before`)
 *   ends the history after M's turn, so M can be forked when the agent
 *   announced that cursor with `capabilities.fork`.
 * Never "fork the whole session and tell the agent to ignore the rest".
 *
 * The files at that point are the checkpoint taken before the next message
 * (AF6 takes one before each prompt), or the files as they are for the latest
 * message.
 */

/** A session cursor the agent announced, resolved against the chat's own messages. */
export interface ForkCursor {
    readonly id: string;
    /** The anchor's `type` (`user_message`, `agent_message`, `tool_call`...). */
    readonly anchorType: string;
    /** `before` or `after` (or a future value). */
    readonly position: string;
    /** The chat's user message the anchor names, when it is one the IDE could match. */
    readonly itemId: string | null;
    /** The cursor currently advertises `capabilities.fork`. */
    readonly fork: boolean;
}

export interface ForkSupport {
    /** The agent forks sessions (`sessionCapabilities.fork`) and can reopen one (`loadSession`). */
    readonly whole: boolean;
    readonly cursors: readonly ForkCursor[];
}

export interface ForkTarget {
    /** The user message forked from. */
    readonly messageId: string;
    /** The cursor to send with `session/fork`; null forks the whole session. */
    readonly cursorId: string | null;
    /** The new chat copies `items.slice(0, endIndex)`: up to the end of the message's turn. */
    readonly endIndex: number;
    /** The checkpoint holding the files of that point; null for the latest message (the files as they are). */
    readonly restoreCheckpoint: string | null;
}

export const MAX_FORK_TITLE = 120;

/** "<title> (fork)", bounded. */
export function forkTitle(title: string): string {
    const base = title.trim() || 'Chat';
    const suffix = ' (fork)';
    return base.length + suffix.length > MAX_FORK_TITLE ? `${base.slice(0, MAX_FORK_TITLE - suffix.length - 3)}...${suffix}` : `${base}${suffix}`;
}

function userIndexes(items: readonly TranscriptItem[]): number[] {
    const indexes: number[] = [];
    items.forEach((item, index) => {
        if (startsTurn(item)) {
            indexes.push(index);
        }
    });
    return indexes;
}

/** Every message the chat can be forked from, oldest first. Nothing while the agent does not fork. */
export function forkTargets(items: readonly TranscriptItem[], support: ForkSupport): ForkTarget[] {
    if (!support.whole) {
        return [];
    }
    const users = userIndexes(items);
    const targets: ForkTarget[] = [];
    users.forEach((index, position) => {
        const item = items[index];
        if (item?.kind !== 'user') {
            return;
        }
        const nextIndex = users[position + 1];
        if (nextIndex === undefined) {
            targets.push({ messageId: item.id, cursorId: null, endIndex: items.length, restoreCheckpoint: null });
            return;
        }
        const next = items[nextIndex];
        if (next?.kind !== 'user') {
            return;
        }
        const cursor = support.cursors.find((candidate) => candidate.fork && candidate.anchorType === 'user_message' && candidate.position === 'before' && candidate.itemId === next.id);
        if (cursor) {
            targets.push({ messageId: item.id, cursorId: cursor.id, endIndex: nextIndex, restoreCheckpoint: next.checkpoint ?? null });
        }
    });
    return targets;
}

/** The checkpoint a fork from `messageId` would restore the project to (null: none, the files stay). */
export function forkRestoreCheckpoint(items: readonly TranscriptItem[], messageId: string): string | null {
    const users = userIndexes(items);
    const position = users.findIndex((index) => items[index]?.id === messageId);
    const nextIndex = position < 0 ? undefined : users[position + 1];
    const next = nextIndex === undefined ? undefined : items[nextIndex];
    return next?.kind === 'user' ? (next.checkpoint ?? null) : null;
}

/**
 * Whether the chat shows "Fork from here" on `messageId`: main listed it as
 * forkable, nothing is running or waiting, and the chat can still continue.
 */
export function canOfferFork(state: { readonly forkable?: readonly string[]; readonly status: string; readonly historyPending?: boolean; readonly worktree?: { readonly removed?: boolean } }, messageId: string): boolean {
    return !!state.forkable?.includes(messageId) && state.status !== 'running' && state.status !== 'awaiting' && !state.historyPending && !state.worktree?.removed;
}

/** A stored list of forkable messages, as it is once the agent is gone: only the latest message can still be forked (cursors die with the agent). */
export function storedForkable(items: readonly TranscriptItem[], forkable: readonly string[] | undefined): readonly string[] | undefined {
    if (!Array.isArray(forkable)) {
        return undefined;
    }
    const users = userIndexes(items);
    const latest = users.length ? items[users[users.length - 1] ?? -1] : undefined;
    return latest && forkable.includes(latest.id) ? [latest.id] : [];
}

/** A `cursor_update` as the IDE keeps it (patch semantics of the RFD applied by `applyCursorUpdate`). */
export interface CursorUpdateView {
    readonly cursorId: string;
    readonly anchor?: { readonly type: string; readonly messageId?: string; readonly position: string };
    /** Absent: unchanged; null: cleared; else whether `fork` is advertised. */
    readonly fork?: boolean | null;
}

/** Validates a raw `cursor_update` from the agent (untrusted shape); null when malformed. */
export function parseCursorUpdate(value: unknown): CursorUpdateView | null {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const record = value as Record<string, unknown>;
    const cursorId = record['cursorId'];
    if (typeof cursorId !== 'string' || !cursorId || cursorId.length > 256) {
        return null;
    }
    let anchor: CursorUpdateView['anchor'];
    const rawAnchor = record['anchor'];
    if (rawAnchor && typeof rawAnchor === 'object') {
        const { type, messageId, position } = rawAnchor as Record<string, unknown>;
        if (typeof type !== 'string' || typeof position !== 'string' || type.length > 64 || position.length > 64) {
            return null;
        }
        anchor = { type, position, ...(typeof messageId === 'string' && messageId.length <= 256 ? { messageId } : {}) };
    }
    let fork: boolean | null | undefined;
    const capabilities = record['capabilities'];
    if (capabilities === null) {
        fork = null;
    } else if (capabilities && typeof capabilities === 'object') {
        const value = (capabilities as Record<string, unknown>)['fork'];
        fork = !!value && typeof value === 'object';
    }
    return { cursorId, ...(anchor ? { anchor } : {}), ...(fork !== undefined ? { fork } : {}) };
}

/** A cursor as stored per agent process: the anchor is fixed by its first update. */
export interface StoredCursor {
    readonly id: string;
    readonly anchorType: string;
    readonly position: string;
    readonly messageId: string | null;
    readonly fork: boolean;
}

/** Whether a new cursor can ever be a fork point (`forkTargets` uses only `user_message` / `before`). */
function canForkAt(anchor: CursorUpdateView['anchor']): boolean {
    return anchor?.type === 'user_message' && anchor.position === 'before';
}

/**
 * Applies one update; a first update without an anchor is dropped (the RFD
 * requires one). #537: so is a new cursor that can never be a fork point
 * (tool calls, agent messages, `after`): an agent may announce one per step,
 * and keeping them made the map, copied on every update and scanned for
 * every message, grow with the session.
 */
export function applyCursorUpdate(cursors: ReadonlyMap<string, StoredCursor>, update: CursorUpdateView): Map<string, StoredCursor> {
    const next = new Map(cursors);
    const previous = cursors.get(update.cursorId);
    if (!previous && !canForkAt(update.anchor)) {
        return next;
    }
    const fork = update.fork === undefined ? (previous?.fork ?? false) : update.fork === true;
    next.set(update.cursorId, previous
        ? { ...previous, fork }
        : { id: update.cursorId, anchorType: update.anchor?.type ?? '', position: update.anchor?.position ?? '', messageId: update.anchor?.messageId ?? null, fork });
    return next;
}
