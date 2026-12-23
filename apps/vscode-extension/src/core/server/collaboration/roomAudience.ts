import { send } from './roomMessageCodec';
import { CollaborationRoomRegistry } from './roomRegistry';
import { CollaborationPeer } from './roomTypes';

/** Messages for one part of the room: this computer's views, or the guests from other networks (#1166). */

/** Tells only the views open on this computer; how many got it. */
export function sendToLocalViews(registry: CollaborationRoomRegistry, roomId: string, payload: Record<string, unknown>): number {
    const views = Array.from(registry.peers.values()).filter((peer) => peer.local && peer.joinedRoom && peer.roomId === roomId);
    views.forEach((peer) => send(peer, { ...payload, roomId }));
    return views.length;
}

/** The guests from other networks see that the session ended, as when the scene is closed; how many there were. */
export function endRemoteSessions(registry: CollaborationRoomRegistry): number {
    const guests = Array.from(registry.peers.values()).filter((peer: CollaborationPeer) => peer.session?.remote);
    for (const peer of guests) {
        send(peer, { type: 'session-ended', roomId: peer.roomId || undefined, payload: { reason: 'host-closed' } });
        peer.socket.close(4002, 'Session closed by host');
    }
    return guests.length;
}
