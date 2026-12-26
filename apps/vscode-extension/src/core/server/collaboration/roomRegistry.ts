import { ConnectedParticipantSummary } from '../../collaboration/connectedParticipant';
import { messageText, resolveRoomId, sendText } from './roomMessageCodec';
import {
    CollaborationPeer,
    CollaborationRoomState,
    ParticipantState,
    SharedEntityState,
    SharedPresenceState,
} from './roomTypes';

/** Whoever has this much waiting is behind: they miss where people are on the way, get it once they caught up, and miss nothing else. */
const MAX_WAITING_BYTES = 64 * 1024;
/** When to see whether they caught up. */
const CATCH_UP_MS = 500;

/**
 * Who is connected and which rooms exist: the peer and room maps of one
 * collaboration server, the lookups over them and the room-wide broadcast.
 * It is the narrow context the room's handlers work against; it knows
 * nothing about sockets beyond sending to them, and nothing about the
 * message protocol.
 */
export class CollaborationRoomRegistry {
    public readonly peers = new Map<string, CollaborationPeer>();
    public readonly rooms = new Map<string, CollaborationRoomState>();
    /** Who missed positions. */
    private readonly behind = new Set<CollaborationPeer>();

    public ensureRoom(roomId: string): CollaborationRoomState {
        const normalizedRoomId = resolveRoomId(roomId, null);
        const existing = this.rooms.get(normalizedRoomId);
        if (existing) {
            return existing;
        }

        const created: CollaborationRoomState = {
            id: normalizedRoomId,
            revision: 0,
            entities: new Map<string, SharedEntityState>(),
            entityWriters: new Map(),
            screenSharers: new Map(),
            presence: new Map<string, SharedPresenceState>(),
            participants: new Map<string, ParticipantState>(),
            presenterPeerId: null,
        };
        this.rooms.set(normalizedRoomId, created);
        return created;
    }

    public getRoomForPeer(peer: CollaborationPeer): CollaborationRoomState | null {
        if (!peer.joinedRoom || !peer.roomId) {
            return null;
        }
        return this.rooms.get(peer.roomId) ?? null;
    }

    public broadcast(room: CollaborationRoomState, payload: Record<string, unknown>, excludedPeerId?: string): void {
        const texts = new Map<CollaborationPeer['guestView'] | null, Buffer>();
        const passing = payload['type'] === 'presence-updated';
        for (const peer of this.peers.values()) {
            if (!peer.joinedRoom || peer.roomId !== room.id || peer.id === excludedPeerId) {
                continue;
            }
            if (passing && peer.socket.bufferedAmount > MAX_WAITING_BYTES) {
                this.tellPositionsLater(peer);
                continue;
            }
            // One text for everybody who sees the same: with 60 people, writing it for each took a whole core (#1269).
            const view = peer.guestView ?? null;
            const text = texts.get(view) ?? Buffer.from(messageText(peer, payload), 'utf8');
            texts.set(view, text);
            sendText(peer, text);
        }
    }

    /** Where everybody is, once `peer` caught up: a page nobody looks at does not say it again. */
    private tellPositionsLater(peer: CollaborationPeer): void {
        if (this.behind.has(peer)) {
            return;
        }
        this.behind.add(peer);
        setTimeout(() => {
            this.behind.delete(peer);
            const room = this.peers.get(peer.id) === peer ? this.getRoomForPeer(peer) : null;
            if (room && peer.socket.bufferedAmount > MAX_WAITING_BYTES) {
                this.tellPositionsLater(peer);
                return;
            }
            for (const presence of room?.presence.values() ?? []) {
                if (presence.peerId !== (peer.participantId ?? peer.id)) {
                    sendText(peer, Buffer.from(messageText(peer, { type: 'presence-updated', peerId: presence.peerId, roomId: peer.roomId, revision: room?.revision, payload: presence }), 'utf8'));
                }
            }
        }, CATCH_UP_MS).unref();
    }

    public getConnectedParticipants(roomId: string): ConnectedParticipantSummary[] {
        const room = this.rooms.get(resolveRoomId(roomId, null));
        if (!room) {
            return [];
        }
        return Array.from(room.participants.values())
            .map((participant) => this.toConnectedParticipantSummary(participant))
            .sort((left, right) => left.connectedAt.localeCompare(right.connectedAt));
    }

    private toConnectedParticipantSummary(participant: ParticipantState): ConnectedParticipantSummary {
        // A local person whose first view closed is still here through another one (#352).
        const peer = this.peers.get(participant.peerId)
            ?? Array.from(this.peers.values()).find((candidate) => candidate.participantId === participant.peerId);
        return {
            peerId: participant.peerId,
            displayName: participant.displayName,
            avatarId: participant.avatarId,
            clientKind: peer?.session?.clientKind || 'browser',
            connectionScope: peer?.session?.remote ? 'remote' : peer?.local === false ? 'network' : 'local',
            connectedAt: participant.connectedAt,
            role: participant.role,
            remoteAddress: peer?.remoteAddress || 'unknown',
        };
    }
}
