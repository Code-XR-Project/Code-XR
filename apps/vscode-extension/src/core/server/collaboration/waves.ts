import { participantIdOf } from './localDevice';
import type { CollaborationRoomRegistry } from './roomRegistry';
import type { CollaborationPeer } from './roomTypes';

/** The avatar of a person waves, seen by everybody (#1563): `avatar-wave` from their page, and the same to the whole room. */
export const AVATAR_WAVE_MESSAGE = 'avatar-wave';
/** A wave lasts longer than this, so nothing that can be seen is lost. */
const MIN_BETWEEN_MS = 1000;

/** The room says who waves, not the page: nobody can make somebody else do it. */
export function wave(registry: CollaborationRoomRegistry, peer: CollaborationPeer): void {
    const room = registry.getRoomForPeer(peer);
    const now = Date.now();
    if (!room || now - (peer.wavedAt ?? 0) < MIN_BETWEEN_MS) {
        return;
    }
    peer.wavedAt = now;
    registry.broadcast(room, { type: AVATAR_WAVE_MESSAGE, peerId: participantIdOf(peer), roomId: room.id, payload: {} });
}
