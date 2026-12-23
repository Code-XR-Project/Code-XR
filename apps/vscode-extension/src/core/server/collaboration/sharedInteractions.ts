import { participantIdOf } from './localDevice';
import { getEntityKey, normalizeId, sendError } from './roomMessageCodec';
import { MAX_ENTITIES_PER_ROOM, RoomContext } from './roomSharedState';
import { CollaborationPeer, CollaborationRoomState, SharedEntityState } from './roomTypes';

/**
 * What the people of a room do together on the table (#1177): the turn the
 * replay is at, the cards somebody clicked to keep open, the view switches.
 * One entity per facet (`agent-flow:playback`, `drill-down:pins`, ...), whose
 * `value` and `items` only the browser runtimes understand.
 *
 * Unlike the other entities, a change goes back to its sender too. Everyone
 * then sees the changes in this server's order, so two people who act at the
 * same moment end up with the same table
 * (docs/collaboration/shared-interactions.md).
 */

export const INTERACTION_ENTITY_KIND = 'interaction';
/** Facets a room may hold: one per kind of interaction, never one per object. */
const MAX_FACETS = 32;
/** Entries of one facet (pinned cards, switches): of more, the newest. */
const MAX_ITEMS = 64;
const MAX_FACET_BYTES = 16 * 1024;
const MAX_ITEMS_BYTES = 12 * 1024;
const FACET_PATTERN = /^[a-z0-9-]{1,40}:[a-z0-9-]{1,40}$/;

type Json = Record<string, unknown>;

export interface SharedInteraction extends SharedEntityState {
    /** What the change is about (the session, the target on the table): a scene showing something else ignores it. */
    context: string;
    /** Grows with every action, not with the ticks of a running playback. */
    version: number;
    value: unknown;
    items: Json;
    /** The page that sent it, to know its own change when it comes back. */
    source: string;
    /** Who did it: a participant of the room. */
    byPeerId: string;
    /** A running playback telling where it is; nobody did anything. */
    tick: boolean;
}

const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

function facetsOf(room: CollaborationRoomState): number {
    return Array.from(room.entities.values()).filter((entity) => entity.entityKind === INTERACTION_ENTITY_KIND).length;
}

/**
 * `previous` with the changes of `patch`: an entry set to null goes, and so do
 * the oldest ones past what the scene can show (`max`) or a facet can hold.
 * Refused instead, the change would stay on its sender's table alone.
 */
function mergeItems(previous: Json, patch: Json, max: unknown): Json {
    const merged = new Map(Object.entries(previous));
    for (const [key, item] of Object.entries(patch)) {
        // Set again, an entry is the newest one: runtimes read them oldest first.
        merged.delete(key);
        if (item !== null) {
            merged.set(key, item);
        }
    }
    const limit = typeof max === 'number' && max > 0 ? Math.min(max, MAX_ITEMS) : MAX_ITEMS;
    const kept = Array.from(merged).slice(-limit);
    while (kept.length > 1 && JSON.stringify(kept).length > MAX_ITEMS_BYTES) {
        kept.shift();
    }
    return Object.fromEntries(kept);
}

/** What every message says about itself. */
function stamp(payload: Json): Pick<SharedInteraction, 'source' | 'updatedAt'> {
    return { source: text(payload.source, 64), updatedAt: new Date().toISOString() };
}

/**
 * A running playback telling where it is, or null when somebody acted since:
 * it is old news then, and obeying it would undo what they did.
 */
function afterTick(previous: SharedInteraction | undefined, payload: Json): SharedInteraction | null {
    if (!previous || previous.context !== text(payload.context, 1024) || previous.version !== payload.version) {
        return null;
    }
    return { ...previous, ...stamp(payload), value: payload.value ?? null, tick: true };
}

/** The facet after what a person did. Another context starts from nothing. */
function afterAction(previous: SharedInteraction | undefined, facet: string, payload: Json, peer: CollaborationPeer): SharedInteraction {
    const context = text(payload.context, 1024);
    const before = previous?.context === context ? previous : { value: null, items: {} };
    return {
        ...stamp(payload),
        entityKind: INTERACTION_ENTITY_KIND,
        entityId: facet,
        context,
        version: (previous?.version ?? 0) + 1,
        value: payload.value === undefined ? before.value : payload.value,
        items: isRecord(payload.items) ? mergeItems(before.items, payload.items, payload.maxItems) : before.items,
        byPeerId: participantIdOf(peer),
        tick: false,
    };
}

function holds(room: CollaborationRoomState, next: SharedInteraction, isNew: boolean): boolean {
    if (isNew && (facetsOf(room) >= MAX_FACETS || room.entities.size >= MAX_ENTITIES_PER_ROOM)) {
        return false;
    }
    return JSON.stringify(next).length <= MAX_FACET_BYTES;
}

/** A peer's `shared-interaction` message: merges it and tells the whole room, the sender included. */
export function shareInteraction(context: RoomContext, peer: CollaborationPeer, payload: Json): void {
    const room = context.getRoomForPeer(peer);
    if (!room) {
        return;
    }
    const facet = normalizeId(payload.facet);
    if (!FACET_PATTERN.test(facet)) {
        sendError(peer, 'invalid-interaction', 'A shared interaction needs a facet.');
        return;
    }
    const key = getEntityKey(INTERACTION_ENTITY_KIND, facet);
    const previous = room.entities.get(key) as SharedInteraction | undefined;
    const next = payload.tick === true ? afterTick(previous, payload) : afterAction(previous, facet, payload, peer);
    if (!next) {
        return;
    }
    if (!holds(room, next, !previous)) {
        sendError(peer, 'interaction-too-large', 'This room cannot hold more shared interactions.');
        return;
    }
    room.entities.set(key, next);
    room.revision += 1;
    context.broadcast(room, {
        type: 'entity-updated',
        peerId: peer.id,
        roomId: room.id,
        revision: room.revision,
        payload: next,
    });
}
