import { closeSocket } from '../ws/webSocketEndpoint';
import { send } from './roomMessageCodec';
import { CollaborationRoomRegistry } from './roomRegistry';
import { participantIdOf } from './localDevice';
import { CollaborationPeer, CollaborationRole } from './roomTypes';

/** Messages for one part of the room: this computer's views, the administrators (#1228), or the guests from other networks (#1166). */

/** Tells only the views open on this computer; how many got it. */
export function sendToLocalViews(registry: CollaborationRoomRegistry, roomId: string, payload: Record<string, unknown>): number {
    const views = Array.from(registry.peers.values()).filter((peer) => peer.local && peer.joinedRoom && peer.roomId === roomId);
    views.forEach((peer) => send(peer, { ...payload, roomId }));
    return views.length;
}

/** Who admits, expels and hands the role over: the host, and always the person on this computer. */
export const isAdministrator = ({ local, role }: { readonly local: boolean; readonly role?: CollaborationRole }): boolean => local || role === 'host';

/** Tells only the views of the administrators. */
export function sendToAdministrators(registry: CollaborationRoomRegistry, roomId: string, payload: Record<string, unknown>): void {
    const participants = registry.rooms.get(roomId)?.participants;
    Array.from(registry.peers.values())
        .filter((peer) => peer.joinedRoom && peer.roomId === roomId && isAdministrator({ local: peer.local, role: participants?.get(participantIdOf(peer))?.role }))
        .forEach((peer) => send(peer, { ...payload, roomId }));
}

/** `guests` see that the session ended, as when the scene is closed; how many there were. */
function endSessions(registry: CollaborationRoomRegistry, isGuest: (peer: CollaborationPeer) => boolean): number {
    const guests = Array.from(registry.peers.values()).filter(isGuest);
    for (const peer of guests) {
        send(peer, { type: 'session-ended', roomId: peer.roomId || undefined, payload: { reason: 'host-closed' } });
        closeSocket(peer.socket, 4002, 'Session closed by host');
    }
    return guests.length;
}

/** Those from other networks, who came through the tunnel. */
export const endRemoteSessions = (registry: CollaborationRoomRegistry): number => endSessions(registry, (peer) => peer.session?.remote === true);

/** Those of the local network (#1181). */
export const endNetworkSessions = (registry: CollaborationRoomRegistry): number => endSessions(registry, (peer) => !peer.local && !peer.session?.remote);
