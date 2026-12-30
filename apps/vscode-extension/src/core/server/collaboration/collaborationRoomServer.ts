import { AGENT_CHAT_ID, AGENT_CHAT_KIND } from '../analysis/agentChatLog';
import * as http from 'http';
import { EventEmitter } from 'events';
import { RawData, WebSocket } from 'ws';
import { AUTO_AVATAR_ID, CollaborationProfile } from '../../collaboration/collaborationProfile';
import { ConnectedParticipantSummary } from '../../collaboration/connectedParticipant';
import {
    AuthenticatedCollaborationSession,
} from '../../remote-access/remoteAccessModel';
import { attachWebSocketEndpoint, closeSocket, WebSocketEndpoint } from '../ws/webSocketEndpoint';
import {
    attachLocalView,
    claimLocalParticipant,
    localParticipantOf,
    otherViewsOf,
    participantIdOf,
    relaySelfView,
    relayToOwnViews,
    releaseLocalParticipant,
} from './localDevice';
import {
    CollaborationMessage,
    CollaborationPeer,
    CollaborationRole,
    CollaborationRoomState,
    IdentityMode,
    ParticipantRemovalResult,
    ParticipantState,
    SharedEntityState,
} from './roomTypes';
import {
    createId,
    getEntityKey,
    normalizeId,
    parseMessage,
    resolveRoomId,
    send,
    sendError,
} from './roomMessageCodec';
import { CollaborationRoomRegistry } from './roomRegistry';
import { AnonymousNames, nameLanguageOf } from '../../collaboration/anonymousName';
import { deviceOf, type Device } from './expelledPeople';
import * as audience from './roomAudience';
import * as sharedState from './roomSharedState';
import { publishMicrophone, relayVoice, setApart, setMicrophone } from './voiceRelay';
import { AVATAR_WAVE_MESSAGE, wave } from './waves';
import { welcomeOnce } from './roomWelcome';
import { shareInteraction } from './sharedInteractions';
import { isVisitor, resolveRejoin, socketsOf } from './roomRejoin';
import {
    bindResumeToken,
    followLastView,
    forgetResumeToken,
    hasResumable,
    markInterimHost,
    normalizeResumeToken,
    noteParticipantLeft,
    resumableNames,
    settleHost,
} from './roomResume';
import {
    applyProfileToParticipant,
    getParticipantPresence,
} from './participantIdentity';

export { CODEXR_AVATAR_IDS } from './participantIdentity';

export type {
    CollaborationMessage,
    CollaborationRole,
    IdentityMode,
    ParticipantRemovalResult,
    ParticipantState,
    SharedEntityState,
    SharedPresenceState,
} from './roomTypes';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('COLLABORATION_ROOM_SERVER');

export interface CollaborationRoomServerOptions {
    /**
     * The one room of this server, whatever name a page sends (#1257): a tab
     * from before the server started again asks for the old one. Without it,
     * the page decides.
     */
    roomId?: () => string;
    authorizeUpgrade?: (request: http.IncomingMessage) => boolean;
    resolveSession?: (request: http.IncomingMessage) => AuthenticatedCollaborationSession | null;
    /** Who a connection with no session is: the person on this machine, or what a visitor said (visitorName.ts). */
    resolveProfile?: (request: http.IncomingMessage) => CollaborationProfile | null;
    /** Gives the names of who has none, shared with the invitation link; its own when not given. */
    anonymousNames?: AnonymousNames;
    /** Whether a connection comes from this machine (loopback, no tunnel); false when not given. */
    isLocalRequest?: (request: http.IncomingMessage) => boolean;
    /** How a connection sees the room's messages, when it is not to get them as they are (#1166). */
    guestViewOf?: (request: http.IncomingMessage) => CollaborationPeer['guestView'];
    handleApplicationMessage?: (
        context: CollaborationApplicationMessageContext,
        message: CollaborationMessage,
    ) => Promise<boolean> | boolean;
}

export interface CollaborationApplicationMessageContext {
    peerId: string;
    roomId: string;
    /** The sender is on this machine (see `CollaborationPeer.local`). */
    local: boolean;
    /** The sender's role in the room when the message arrived. */
    role: CollaborationRole;
    send: (payload: Record<string, unknown>) => void;
    broadcast: (payload: Record<string, unknown>) => void;
    /** Everybody in the room but the view that sent the message (#1191). */
    broadcastToOthers: (payload: Record<string, unknown>) => void;
    /** The sender as a participant if they have just arrived, once; else null (#1200). */
    welcomeOnce: (tab: string) => ParticipantState | null;
    /** The sender's name in the room, '' when it is no participant. */
    senderName: () => string;
    getSharedEntity: (entityKind: string, entityId: string) => SharedEntityState | null;
    upsertSharedEntity: (entity: SharedEntityState) => void;
    removeSharedEntity: (entityKind: string, entityId: string) => void;
}

type PeerHandler = (registry: CollaborationRoomRegistry, peer: CollaborationPeer, payload: Record<string, unknown>) => void;

/** The messages a peer sends about itself: presence, microphone, waving, presenting, and its camera for its other local views. */
const PEER_HANDLERS = new Map<string, PeerHandler>([
    ['presence-update', sharedState.updatePresence],
    ['self-view', relaySelfView],
    ['shared-interaction', shareInteraction],
    ['microphone', setMicrophone],
    ['microphone-apart', setApart],
    ['voice-ears', relayToOwnViews('voice-ears')],
    ['agent-reading', relayToOwnViews('agent-reading')],
    [AVATAR_WAVE_MESSAGE, wave],
    ['presenter-started', (registry, peer) => sharedState.startPresenter(registry, peer)],
    ['presenter-stopped', sharedState.stopPresenter],
]);

/** Room messages are small JSON; anything bigger is a bug or an attack (COLLAB-ROOM-5). */
export const ROOM_MAX_MESSAGE_BYTES = 256 * 1024;

/** The name a returning anonymous participant was known by. */
function resumedAnonymousName(previous: ParticipantState | undefined): string {
    return previous?.identityMode === 'anonymous' ? previous.displayName : '';
}

export class CollaborationRoomServer {
    private readonly endpoint: WebSocketEndpoint;
    private readonly registry = new CollaborationRoomRegistry();
    private readonly events = new EventEmitter();
    private readonly names: AnonymousNames;
    private disposed = false;

    constructor(
        server: http.Server,
        path = '/codexr-room',
        private readonly options: CollaborationRoomServerOptions = {},
    ) {
        this.names = this.options.anonymousNames ?? new AnonymousNames();
        this.names.hold('room', () => Array.from(this.registry.rooms.values()).flatMap((room) => [
            ...Array.from(room.participants.values(), (participant) => participant.displayName), ...resumableNames(room),
        ]));
        this.endpoint = attachWebSocketEndpoint(server, path, {
            authorize: (req) => !this.options.authorizeUpgrade || this.options.authorizeUpgrade(req),
            onConnection: (socket, request) => this.handleConnection(socket, request),
            maxPayloadBytes: ROOM_MAX_MESSAGE_BYTES,
            heartbeatMessage: JSON.stringify({ type: 'heartbeat' }),
        });
    }

    public dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.endpoint.detach();

        for (const peer of this.registry.peers.values()) {
            try {
                // Tell browsers this is a deliberate shutdown, not a network
                // drop, so they can show the session-ended screen instead of
                // reconnecting forever.
                send(peer, {
                    type: 'session-ended',
                    roomId: peer.roomId || undefined,
                    payload: { reason: 'host-closed' },
                });
                closeSocket(peer.socket, 4002, 'Session closed by host');
            } catch {
                // Best-effort cleanup.
            }
        }

        this.registry.peers.clear();
        this.registry.rooms.clear();
        this.endpoint.socketServer.close();
        this.events.removeAllListeners();
    }

    public onParticipantsChanged(
        listener: (roomId: string, participants: ConnectedParticipantSummary[]) => void,
    ): () => void {
        this.events.on('participants-changed', listener);
        return () => this.events.off('participants-changed', listener);
    }

    public getConnectedParticipants(roomId: string): ConnectedParticipantSummary[] {
        return this.registry.getConnectedParticipants(roomId);
    }

    /**
     * Remove a participant on behalf of the extension that owns this server.
     * No role check applies: the caller *is* the server, not a peer asking it
     * for something. The authenticated session of the removed peer is reported
     * back so the caller can revoke it (this room knows nothing about tokens).
     */
    public removeParticipant(roomId: string, peerId: string): ParticipantRemovalResult {
        const room = this.registry.rooms.get(resolveRoomId(roomId, null));
        const normalizedPeerId = normalizeId(peerId);
        if (!room?.participants.has(normalizedPeerId)) {
            return { removed: false, sessionId: null, remote: false };
        }
        return this.removeParticipantEverywhere(room, normalizedPeerId);
    }

    /** Fires after any removal (host UI or in-room kick) with what to revoke. */
    public onParticipantRemoved(
        listener: (roomId: string, result: ParticipantRemovalResult) => void,
    ): () => void {
        this.events.on('participant-removed', listener);
        return () => this.events.off('participant-removed', listener);
    }

    public upsertServerEntity(roomId: string, entity: SharedEntityState): void {
        const room = this.registry.ensureRoom(roomId);
        this.upsertAuthoritativeEntity(room, entity, 'server');
    }

    /** Tells everybody the conversation with the AI again (#1202), each through what they may see now. */
    public republishConversation(roomId: string): void {
        const entity = this.getServerEntity(roomId, AGENT_CHAT_KIND, AGENT_CHAT_ID);
        if (entity) {
            this.upsertServerEntity(roomId, entity);
        }
    }

    public getServerEntity(
        roomId: string,
        entityKind: string,
        entityId: string,
    ): SharedEntityState | null {
        const room = this.registry.rooms.get(resolveRoomId(roomId, null));
        const entity = room?.entities.get(getEntityKey(entityKind, entityId));
        return entity ? { ...entity } : null;
    }

    public broadcastServerMessage(roomId: string, payload: Record<string, unknown>): void {
        const room = this.registry.ensureRoom(roomId);
        this.registry.broadcast(room, {
            ...payload,
            roomId: room.id,
            revision: room.revision,
        });
    }

    /** #1166: tells only the views open on this computer; how many got it. */
    public sendToLocalViews(roomId: string, payload: Record<string, unknown>): number {
        return audience.sendToLocalViews(this.registry, resolveRoomId(roomId, null), payload);
    }

    /** #1228: tells only who admits and expels people. */
    public sendToAdministrators(roomId: string, payload: Record<string, unknown>): void {
        audience.sendToAdministrators(this.registry, resolveRoomId(roomId, null), payload);
    }

    /** #1166: ends the sessions of the guests from other networks; how many there were. */
    public endRemoteSessions(): number {
        return audience.endRemoteSessions(this.registry);
    }

    /** #1181: ends the sessions of the local network. */
    public endNetworkSessions(): number {
        return audience.endNetworkSessions(this.registry);
    }

    public updateSessionProfile(sessionId: string, profile: CollaborationProfile): void {
        this.updateProfiles((peer) => peer.session?.sessionId === sessionId, profile);
    }

    /** The person on this machine changed who they are: the pages they opened without a session follow (#1205). */
    public updateLocalProfile(profile: CollaborationProfile): void {
        this.updateProfiles((peer) => peer.local && !peer.session && JSON.stringify(peer.profile) !== JSON.stringify(profile), profile);
    }

    /** #1228: a visitor of the local network changed their name; `deviceId` is their browser's. */
    public updateDeviceProfile(deviceId: string, profile: CollaborationProfile): void {
        this.updateProfiles((peer) => !peer.local && !peer.session && !!deviceId && peer.device.id === deviceId, profile);
    }

    private updateProfiles(matches: (peer: CollaborationPeer) => boolean, profile: CollaborationProfile): void {
        for (const peer of this.registry.peers.values()) {
            if (!matches(peer)) {
                continue;
            }
            if (peer.session) {
                peer.session.profile = { ...profile };
            } else {
                peer.profile = { ...profile };
            }
            const room = this.registry.getRoomForPeer(peer);
            const participant = room?.participants.get(participantIdOf(peer));
            if (!room || !participant) {
                continue;
            }
            applyProfileToParticipant(room, peer, participant, profile, this.names);
            this.broadcastParticipantUpdate(room, participant);
            this.emitParticipantsChanged(room);
        }
    }

    private handleConnection(socket: WebSocket, request: http.IncomingMessage): void {
        const peerId = createId('peer');
        const session = this.options.resolveSession?.(request) ?? null;
        const peer: CollaborationPeer = {
            id: peerId,
            socket,
            session,
            profile: this.options.resolveProfile?.(request) ?? null,
            joinedRoom: false,
            roomId: null,
            anonymousDisplayName: '',
            language: nameLanguageOf(request.headers['accept-language']),
            // Tunneled peers arrive from local cloudflared; cf-connecting-ip
            // carries the real client address in that case.
            remoteAddress: String(
                request.headers['cf-connecting-ip'] || request.socket.remoteAddress || 'unknown',
            ).slice(0, 120),
            local: this.options.isLocalRequest?.(request) ?? false,
            guestView: this.options.guestViewOf?.(request),
            device: deviceOf(request, session?.installationId),
        };
        if (peer.session?.anonymousAlias) {
            peer.anonymousDisplayName = peer.session.anonymousAlias;
        }

        this.registry.peers.set(peerId, peer);
        socket.on('message', (raw: RawData, isBinary: boolean) => {
            // An expelled page may keep sending while its socket closes: it is out from the moment it is told.
            if (socket.readyState !== WebSocket.OPEN) {
                return;
            }
            // #367: the only binary messages are somebody's voice.
            if (isBinary) {
                relayVoice(this.registry, peer, raw);
                return;
            }
            this.handleMessage(peer, raw);
        });
        socket.on('close', (code: number, reason: Buffer) => {
            // #1164: a view that drops and comes back is otherwise invisible; the code says who closed it and why.
            // 1000 (closed) and 1001 (page left) are ordinary; anything else is in the log even without verbose logging.
            const line = `Room socket closed: peer ${peer.id}, code ${code}${reason?.length ? `, ${reason.toString().slice(0, 80)}` : ''}`;
            if (code === 1000 || code === 1001) {
                logger.info(line);
            } else {
                logger.warn(line);
            }
            this.handleDisconnect(peer);
        });
        socket.on('error', () => this.handleDisconnect(peer));
    }

    private handleMessage(peer: CollaborationPeer, raw: RawData): void {
        const message = parseMessage(raw, peer);
        if (!message) {
            sendError(peer, 'invalid-payload', 'Invalid collaboration payload.');
            return;
        }

        const peerHandler = PEER_HANDLERS.get(message.type);
        if (peerHandler) {
            peerHandler(this.registry, peer, message.payload || {});
            return;
        }
        switch (message.type) {
            case 'register':
            case 'room-join':
                this.enterRoom(peer, message);
                return;
            case 'host-transfer':
                this.transferHost(peer, message.payload || {});
                return;
            case 'participant-kick':
                this.kickParticipant(peer, message.payload || {});
                return;
            case 'entity-added':
                sharedState.upsertEntity(this.registry, peer, message, 'entity-added');
                return;
            case 'entity-updated':
                sharedState.upsertEntity(this.registry, peer, message, 'entity-updated');
                return;
            case 'entity-transform':
                sharedState.updateEntityTransform(this.registry, peer, message);
                return;
            case 'entity-removed':
                sharedState.removeEntity(this.registry, peer, message);
                return;
            case 'entity-lock':
                sharedState.updateEntityLock(this.registry, peer, message, true);
                return;
            case 'entity-unlock':
                sharedState.updateEntityLock(this.registry, peer, message, false);
                return;
            default:
                logger.debug(() => `[Code-XR Fix][Room] application message received: ${message.type} (peer: ${peer.id})`);
                this.handleApplicationMessage(peer, message).catch((error: unknown) => logger.error(`Room message ${message.type} failed:`, error));
        }
    }

    private async handleApplicationMessage(
        peer: CollaborationPeer,
        message: CollaborationMessage,
    ): Promise<void> {
        const room = this.registry.getRoomForPeer(peer);
        if (!room || !this.options.handleApplicationMessage) {
            sendError(
                peer,
                'unsupported-message',
                `Unsupported collaboration message type: ${message.type}`,
            );
            return;
        }

        try {
            const handled = await this.options.handleApplicationMessage({
                peerId: peer.id,
                roomId: room.id,
                local: peer.local,
                role: room.participants.get(participantIdOf(peer))?.role ?? 'guest',
                // #1164: an answer that outlives its socket (a transcription while the view reconnected) goes to the
                // same view's new socket; replies carry their request id, so another view of the person ignores it.
                send: (payload) => {
                    const target = peer.socket.readyState === WebSocket.OPEN
                        ? peer
                        : socketsOf(this.registry, room, participantIdOf(peer)).find((candidate) => candidate.socket.readyState === WebSocket.OPEN);
                    if (target) {
                        send(target, { ...payload, roomId: room.id });
                    }
                },
                broadcast: (payload) => this.registry.broadcast(room, {
                    ...payload,
                    roomId: room.id,
                }),
                broadcastToOthers: (payload) => this.registry.broadcast(room, { ...payload, roomId: room.id }, peer.id),
                welcomeOnce: (tab) => welcomeOnce(room, participantIdOf(peer), tab),
                senderName: () => room.participants.get(participantIdOf(peer))?.displayName ?? '',
                getSharedEntity: (entityKind, entityId) => this.getServerEntity(room.id, entityKind, entityId),
                upsertSharedEntity: (entity) => this.upsertAuthoritativeEntity(room, entity, peer.id),
                removeSharedEntity: (entityKind, entityId) => this.removeAuthoritativeEntity(room, entityKind, entityId, peer.id),
            }, message);
            if (!handled) {
                sendError(
                    peer,
                    'unsupported-message',
                    `Unsupported collaboration message type: ${message.type}`,
                );
            }
        } catch (error) {
            sendError(
                peer,
                'application-message-failed',
                error instanceof Error ? error.message : String(error),
                message.type,
            );
        }
    }

    private upsertAuthoritativeEntity(
        room: CollaborationRoomState,
        entity: SharedEntityState,
        peerId: string,
    ): void {
        sharedState.upsertAuthoritativeEntity(this.registry, room, entity, peerId);
    }

    private roomIdFor(peer: CollaborationPeer, message: CollaborationMessage): string {
        return this.options.roomId?.() ?? resolveRoomId(message.roomId, peer.roomId);
    }

    /** A further view of the person on this machine joins as that person (#352). */
    private enterRoom(peer: CollaborationPeer, message: CollaborationMessage): void {
        const roomId = this.roomIdFor(peer, message);
        const room = this.registry.rooms.get(roomId);
        const localParticipant = peer.local && room ? localParticipantOf(room) : null;
        if (!room || !localParticipant || participantIdOf(peer) === localParticipant) {
            this.joinRoom(peer, message);
            return;
        }
        this.leaveRoom(peer);
        peer.resumeToken = normalizeResumeToken(message.payload?.resumeToken);
        attachLocalView(peer, room, localParticipant, () => this.sendSnapshot(peer, room));
    }

    private joinRoom(peer: CollaborationPeer, message: CollaborationMessage): void {
        const nextRoomId = this.roomIdFor(peer, message);
        if (peer.joinedRoom && peer.roomId && peer.roomId !== nextRoomId) {
            this.leaveRoom(peer);
        }

        const existingParticipant = this.registry.rooms.get(nextRoomId)?.participants.get(peer.id);
        const { room, resumeToken, resumed, role } = resolveRejoin(
            this.registry,
            peer,
            nextRoomId,
            message.payload?.resumeToken,
            {
                evict: (target, participantId) => this.evictParticipant(target, participantId),
                announceRole: (target, participant) => this.broadcastRoleUpdate(target, participant),
            },
        );
        if (!existingParticipant) {
            peer.anonymousDisplayName ||= resumedAnonymousName(resumed?.participant);
        }
        const participant = existingParticipant ?? {
            peerId: peer.id,
            displayName: peer.anonymousDisplayName,
            identityMode: 'anonymous' as IdentityMode,
            // Placeholders, with the name: applyProfileToParticipant resolves the real ones.
            avatarId: AUTO_AVATAR_ID,
            role,
            isPresenter: false,
            connectedAt: resumed?.participant.connectedAt ?? new Date().toISOString(),
        };

        applyProfileToParticipant(room, peer, participant, this.joiningProfile(peer, resumed?.participant ?? null), this.names);
        peer.resumeToken = resumeToken;
        bindResumeToken(room, peer.id, resumeToken);

        peer.joinedRoom = true;
        peer.roomId = nextRoomId;
        room.participants.set(peer.id, participant);
        claimLocalParticipant(peer, room);
        this.emitParticipantsChanged(room);

        send(peer, {
            type: 'room-joined',
            peerId: peer.id,
            displayName: participant.displayName,
            roomId: room.id,
            revision: room.revision,
            payload: { participant, localView: peer.local },
        });
        this.sendSnapshot(peer, room);

        room.revision += 1;
        this.registry.broadcast(room, {
            type: 'participant-updated',
            peerId: peer.id,
            roomId: room.id,
            revision: room.revision,
            payload: participant,
        }, peer.id);
    }

    private transferHost(peer: CollaborationPeer, payload: Record<string, unknown>): void {
        const room = this.registry.getRoomForPeer(peer);
        const actor = room?.participants.get(participantIdOf(peer));
        if (!room || !actor || !audience.isAdministrator({ local: peer.local, role: actor.role })) {
            sendError(peer, 'forbidden', 'Only the host can transfer the host role.', 'host-transfer');
            return;
        }

        const targetPeerId = normalizeId(payload.peerId || payload.targetPeerId);
        const target = room.participants.get(targetPeerId);
        if (!target || target.role === 'host') {
            sendError(peer, 'invalid-participant', 'Select a connected guest to transfer the host role.', 'host-transfer');
            return;
        }

        // The person on this computer hands it over, or takes it back, whoever has it (#1228).
        const changed = Array.from(room.participants.values()).filter((participant) => participant.role === 'host' || participant === target);
        room.revision += 1;
        // Given on purpose: nobody takes it back by returning (#1339).
        settleHost(room);
        for (const participant of changed) {
            participant.role = participant === target ? 'host' : 'guest';
        }
        changed.forEach((participant) => this.broadcastRoleUpdate(room, participant));
    }

    private kickParticipant(peer: CollaborationPeer, payload: Record<string, unknown>): void {
        const room = this.registry.getRoomForPeer(peer);
        const actor = room?.participants.get(participantIdOf(peer));
        if (!room || !actor || !audience.isAdministrator({ local: peer.local, role: actor.role })) {
            sendError(peer, 'forbidden', 'Only the host can remove a participant.', 'participant-kick');
            return;
        }

        const targetPeerId = normalizeId(payload.peerId || payload.targetPeerId);
        const targetParticipant = room.participants.get(targetPeerId);
        // Nor may anybody put out the person whose computer this is.
        if (!targetParticipant || targetPeerId === actor.peerId || targetPeerId === localParticipantOf(room)) {
            sendError(peer, 'invalid-participant', 'The selected participant cannot be removed.', 'participant-kick');
            return;
        }

        // Same path as a removal from the host's UI: every view goes, and the
        // server revokes the guest's session and its other sockets (#361).
        this.removeParticipantEverywhere(room, targetPeerId, peer.id);
    }

    /**
     * Removes a participant with every view (#352) and reports who it was, so
     * the server can revoke their session and close their other sockets
     * (COLLAB-ROOM-3, COLLAB-ROOM-4).
     */
    private removeParticipantEverywhere(
        room: CollaborationRoomState,
        participantId: string,
        actorPeerId?: string,
    ): ParticipantRemovalResult {
        const sockets = socketsOf(this.registry, room, participantId);
        if (sockets.length === 0) {
            return { removed: false, sessionId: null, remote: false };
        }
        const withSession = sockets.find((candidate) => candidate.session) ?? sockets[0];
        const result: ParticipantRemovalResult = {
            removed: true,
            sessionId: withSession.session?.sessionId || null,
            remote: withSession.session?.remote === true,
            displayName: room.participants.get(participantId)?.displayName,
            devices: sockets.map((candidate) => candidate.device),
            local: sockets.some((candidate) => candidate.local),
        };
        // A removed person must not slip back in under their resume token.
        forgetResumeToken(room, participantId);
        for (const target of sockets) {
            this.disconnectRemovedPeer(room, target, actorPeerId);
        }
        this.events.emit('participant-removed', room.id, result);
        return result;
    }

    /** What else an expelled person had open (another tab) goes too. */
    public disconnectDevices(isOut: (device: Device) => boolean): void {
        for (const peer of this.registry.peers.values()) {
            const room = this.registry.getRoomForPeer(peer);
            if (peer.local || !isOut(peer.device)) {
                continue;
            }
            if (room) {
                forgetResumeToken(room, participantIdOf(peer));
                this.disconnectRemovedPeer(room, peer);
            } else {
                // Open and not in the room yet: it could still ask to join.
                closeSocket(peer.socket, 4001, 'Removed by room host');
                this.handleDisconnect(peer);
            }
        }
    }

    /**
     * The single wire format for "you were removed": the browser shows its
     * removal screen and stops reconnecting. The normal leave path
     * republishes the participant list.
     */
    private disconnectRemovedPeer(
        room: CollaborationRoomState,
        targetPeer: CollaborationPeer,
        actorPeerId?: string,
    ): void {
        send(targetPeer, {
            type: 'participant-kick',
            peerId: actorPeerId || targetPeer.id,
            roomId: room.id,
            payload: { peerId: targetPeer.id },
        });
        closeSocket(targetPeer.socket, 4001, 'Removed by room host');
        // Out now, not when their device answers, which one that is asleep does not (#1341).
        this.handleDisconnect(targetPeer);
    }

    private removeAuthoritativeEntity(
        room: CollaborationRoomState,
        rawEntityKind: string,
        rawEntityId: string,
        peerId: string,
    ): void {
        sharedState.removeAuthoritativeEntity(this.registry, room, rawEntityKind, rawEntityId, peerId);
    }

    private handleDisconnect(peer: CollaborationPeer): void {
        if (!this.registry.peers.has(peer.id)) {
            return;
        }
        this.leaveRoom(peer);
        this.registry.peers.delete(peer.id);
    }

    private sendSnapshot(peer: CollaborationPeer, room: CollaborationRoomState): void {
        send(peer, {
            type: 'room-snapshot',
            peerId: peer.id,
            roomId: room.id,
            revision: room.revision,
            payload: {
                entities: Array.from(room.entities.values()),
                presence: Array.from(room.presence.values()),
                participants: Array.from(room.participants.values()),
                presenterPeerId: room.presenterPeerId,
            },
        });
    }

    private leaveRoom(peer: CollaborationPeer): void {
        const room = this.registry.getRoomForPeer(peer);
        if (!room || otherViewsOf(this.registry, peer, room).length > 0) {
            // Another view of the same person is still here: only this socket goes.
            peer.joinedRoom = false;
            if (room) {
                sharedState.releaseEntityLocks(this.registry, room, peer.id);
                sharedState.releaseScreensOf(this.registry, room, [peer.id]);
                publishMicrophone(this.registry, room, peer);
            }
            peer.roomId = null;
            return;
        }

        const participantId = participantIdOf(peer);
        releaseLocalParticipant(room, participantId);
        const participant = room.participants.get(participantId);
        if (room.presenterPeerId === participantId) {
            room.presenterPeerId = null;
            if (participant) {
                participant.isPresenter = false;
                room.revision += 1;
                sharedState.broadcastPresenterEvent(this.registry, room, 'presenter-stopped', participant);
            }
        }

        room.presence.delete(participantId);
        room.participants.delete(participantId);
        followLastView(room, participantId, peer.resumeToken);
        noteParticipantLeft(room, participant);
        this.emitParticipantsChanged(room);

        sharedState.releaseEntityLocks(this.registry, room, peer.id);
        sharedState.releaseScreensOf(this.registry, room, [peer.id, participantId]);

        room.revision += 1;
        this.registry.broadcast(room, {
            type: 'presence-left',
            peerId: participantId,
            roomId: room.id,
            revision: room.revision,
            payload: { peerId: participantId },
        }, peer.id);

        if (participant?.role === 'host') {
            this.promoteOldestGuest(room);
        }

        peer.joinedRoom = false;
        peer.roomId = null;
        if (room.participants.size === 0 && room.entities.size === 0 && !hasResumable(room)) {
            this.registry.rooms.delete(room.id);
        }
    }

    /** Only the person of this computer (#1228): without them, the room waits for its host. */
    private promoteOldestGuest(room: CollaborationRoomState): void {
        const nextHost = Array.from(room.participants.values())
            .filter((participant) => !isVisitor(this.registry, room, participant.peerId))
            .sort((left, right) => left.connectedAt.localeCompare(right.connectedAt))[0];
        if (!nextHost) {
            return;
        }
        nextHost.role = 'host';
        // Interim: the host who dropped takes the role back on return (#360).
        markInterimHost(room, nextHost.peerId);
        room.revision += 1;
        this.broadcastRoleUpdate(room, nextHost);
    }

    /** The profile a joining socket starts with; a returning person keeps the colour the others knew. */
    private joiningProfile(peer: CollaborationPeer, previous: ParticipantState | null): CollaborationProfile {
        const profile = peer.session?.profile ?? peer.profile ?? {
            identityMode: 'anonymous' as IdentityMode,
            customName: '',
            // A peer with no session (local browser) never chose a colour.
            avatarId: AUTO_AVATAR_ID,
        };
        return previous && profile.avatarId === AUTO_AVATAR_ID ? { ...profile, avatarId: previous.avatarId } : profile;
    }

    /** Drops a participant's sockets at once (a ghost replaced by its own reconnect). */
    private evictParticipant(room: CollaborationRoomState, participantId: string): void {
        for (const ghost of socketsOf(this.registry, room, participantId)) {
            try {
                ghost.socket.terminate();
            } catch {
                // Already gone.
            }
            this.handleDisconnect(ghost);
        }
    }

    private broadcastRoleUpdate(room: CollaborationRoomState, participant: ParticipantState): void {
        const presence = room.presence.get(participant.peerId);
        if (presence) {
            presence.role = participant.role;
        }
        this.registry.broadcast(room, {
            type: 'role-updated',
            peerId: participant.peerId,
            roomId: room.id,
            revision: room.revision,
            payload: participant,
        });
        // What the administrators and the application see depends on it.
        this.emitParticipantsChanged(room);
    }

    private broadcastParticipantUpdate(room: CollaborationRoomState, participant: ParticipantState): void {
        const presence = room.presence.get(participant.peerId);
        if (presence) {
            Object.assign(presence, getParticipantPresence(participant));
        }
        room.revision += 1;
        this.registry.broadcast(room, {
            type: 'participant-updated',
            peerId: participant.peerId,
            roomId: room.id,
            revision: room.revision,
            payload: participant,
        });
    }

    private emitParticipantsChanged(room: CollaborationRoomState): void {
        this.events.emit(
            'participants-changed',
            room.id,
            this.getConnectedParticipants(room.id),
        );
    }

}
