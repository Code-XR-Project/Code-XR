import type { CollaborationRoomRegistry } from './roomRegistry';
import { send } from './roomMessageCodec';
import type { CollaborationPeer, CollaborationRoomState } from './roomTypes';

/**
 * One person, many views (#352). Every view opened on the machine that runs
 * Code-XR (the IDE's scene pane, a `localhost` browser tab) is the same
 * person: the first local view to join creates the participant, the next
 * ones attach to it, and the participant leaves only with its last view.
 * The local views also share one camera (`self-view`), which never leaves
 * this machine: remote guests only ever see the participant's presence.
 *
 * Pure functions over the room state and the peer map; the room server
 * calls them at join, leave and on a `self-view` message.
 */

/** The participant a socket speaks for: its own id, or the local person's. */
export function participantIdOf(peer: CollaborationPeer): string {
    return peer.participantId || peer.id;
}

/** The local person's participant in `room`, when a local view already created it. */
export function localParticipantOf(room: CollaborationRoomState): string | null {
    const id = room.localParticipantId;
    return id && room.participants.has(id) ? id : null;
}

/** Marks `peer` as the view that created the local person's participant. */
export function claimLocalParticipant(peer: CollaborationPeer, room: CollaborationRoomState): void {
    peer.participantId = peer.id;
    if (peer.local) {
        room.localParticipantId = peer.id;
        room.selfView = null;
    }
}

/**
 * Attaches a further local view to the local person: it gets the person's
 * identity, the room's snapshot and the camera where the person is now.
 */
export function attachLocalView(
    peer: CollaborationPeer,
    room: CollaborationRoomState,
    participantId: string,
    sendSnapshot: () => void,
): void {
    peer.participantId = participantId;
    peer.joinedRoom = true;
    peer.roomId = room.id;
    send(peer, {
        type: 'room-joined',
        peerId: participantId,
        roomId: room.id,
        revision: room.revision,
        payload: { participant: room.participants.get(participantId), localView: true, linkedView: true },
    });
    sendSnapshot();
    if (room.selfView) {
        send(peer, { type: 'self-view', peerId: participantId, roomId: room.id, payload: room.selfView });
    }
}

/** The other sockets in `room` that speak for the same participant as `peer`. */
export function otherViewsOf(
    registry: CollaborationRoomRegistry,
    peer: CollaborationPeer,
    room: CollaborationRoomState,
): CollaborationPeer[] {
    const participantId = participantIdOf(peer);
    return Array.from(registry.peers.values()).filter((other) => other !== peer
        && other.joinedRoom
        && other.roomId === room.id
        && participantIdOf(other) === participantId);
}

/** Forgets the local person once their last view has left `room`. */
export function releaseLocalParticipant(room: CollaborationRoomState, participantId: string): void {
    if (room.localParticipantId === participantId) {
        room.localParticipantId = null;
        room.selfView = null;
    }
}

/** What one view tells the others is a camera or a list of who is silenced. */
const MAX_OWN_VIEWS_BYTES = 16 * 1024;
const MAX_SELF_VIEW_BYTES = 2048;

type Payload = Record<string, unknown>;

/** The room of a local view of the local person, when `payload` is no bigger than `limit`. */
function ownRoom(registry: CollaborationRoomRegistry, peer: CollaborationPeer, payload: Payload, limit: number): CollaborationRoomState | null {
    const room = registry.getRoomForPeer(peer);
    const own = room && peer.local && participantIdOf(peer) === localParticipantOf(room);
    return own && JSON.stringify(payload).length <= limit ? room : null;
}

function tellOwnViews(registry: CollaborationRoomRegistry, peer: CollaborationPeer, room: CollaborationRoomState, type: string, payload: Payload): void {
    for (const view of otherViewsOf(registry, peer, room)) {
        send(view, { type, peerId: participantIdOf(peer), roomId: room.id, payload });
    }
}

/**
 * Relays the camera of the view the person is using to their other local
 * views, and keeps it for a view opened later. Only a local view of the
 * local person may send one; it never reaches anyone else.
 */
export function relaySelfView(registry: CollaborationRoomRegistry, peer: CollaborationPeer, payload: Payload): void {
    const room = ownRoom(registry, peer, payload, MAX_SELF_VIEW_BYTES);
    if (room) {
        room.selfView = payload;
        tellOwnViews(registry, peer, room, 'self-view', payload);
    }
}

/**
 * What the views of the local person tell each other and nobody else:
 * `voice-ears`, whom the person silences or turns down (#1459), and
 * `agent-reading`, which of them reads the AI chat aloud (#1477).
 */
export function relayToOwnViews(type: 'voice-ears' | 'agent-reading') {
    return (registry: CollaborationRoomRegistry, peer: CollaborationPeer, payload: Payload): void => {
        const room = ownRoom(registry, peer, payload, MAX_OWN_VIEWS_BYTES);
        if (room) {
            tellOwnViews(registry, peer, room, type, payload);
        }
    };
}
