import type { WebSocket } from 'ws';
import type { Device } from './expelledPeople';
import type { NameLanguage } from '../../collaboration/anonymousName';
import type { CollaborationProfile } from '../../collaboration/collaborationProfile';
import type { AuthenticatedCollaborationSession } from '../../remote-access/remoteAccessModel';

/**
 * Wire and state types of the collaboration room. The public ones are
 * re-exported by collaborationRoomServer.ts, which consumers import.
 */

export interface Vector3Like {
    x: number;
    y: number;
    z: number;
}

export interface TransformState {
    position?: Vector3Like | null;
    rotation?: Vector3Like | null;
}

export type CollaborationRole = 'host' | 'guest';
export type IdentityMode = 'anonymous' | 'custom';
/** Muted, heard by the room, or heard by the room while its person gives the AI a prompt (#367, #1227). */
export type MicrophoneState = 'off' | 'on' | 'prompt';

export interface ParticipantState {
    peerId: string;
    displayName: string;
    identityMode: IdentityMode;
    avatarId: string;
    role: CollaborationRole;
    isPresenter: boolean;
    connectedAt: string;
    /** Absent until they open it for the first time. */
    microphone?: MicrophoneState;
    /** Whose devices are in the same real room as theirs: neither plays the other's voice, or it would come back and howl. */
    apart?: string[];
}

export interface SharedEntityState extends Record<string, unknown> {
    entityKind?: string;
    entityId?: string;
    gestureOwnerPeerId?: string | null;
    transform?: TransformState | null;
    updatedAt?: string;
}

export interface SharedPresenceState extends Record<string, unknown> {
    peerId: string;
    displayName: string;
    identityMode: IdentityMode;
    avatarId: string;
    role: CollaborationRole;
    isPresenter: boolean;
    head?: unknown;
    body?: unknown;
    leftHand?: unknown;
    rightHand?: unknown;
    ray?: unknown;
    cursor?: unknown;
    viewport?: unknown;
    lastSeenAt?: string;
}

export interface CollaborationPeer {
    id: string;
    socket: WebSocket;
    session: AuthenticatedCollaborationSession | null;
    /** Who somebody with no session said they are (#1203). */
    profile?: CollaborationProfile | null;
    joinedRoom: boolean;
    roomId: string | null;
    /** What they are called while they have no name, once they have been given it. */
    anonymousDisplayName: string;
    /** Of their browser: the word of that name. */
    language?: NameLanguage;
    remoteAddress: string;
    /** On this machine, not through a tunnel or the LAN: the only peers that may act on the host's editor. */
    local: boolean;
    /** What tells its device apart if it is expelled (expelledPeople.ts). */
    device: Device;
    /** What somebody on another device gets of each message, and sends (guestView.ts); absent on this computer. */
    guestView?: { message(payload: Record<string, unknown>): string; received(text: string): string };
    /**
     * The participant this socket speaks for. Its own id, except for a further
     * local view of the person on this machine, which shares theirs (#352).
     */
    participantId?: string;
    /** What this page comes back with after a reload (roomResume.ts). */
    resumeToken?: string | null;
    /** The microphone of this page (voiceRelay.ts). */
    microphone?: MicrophoneState;
    /** How many frames of voice it may send now. */
    voiceAllowance?: { frames: number; at: number };
    /** When its person last used this page: of several views, only that one says where they are. */
    activeAt?: number;
    /** When its person last waved (waves.ts). */
    wavedAt?: number;
}

export interface CollaborationRoomState {
    id: string;
    revision: number;
    entities: Map<string, SharedEntityState>;
    /** The room revisions at which the last two writers of an entity changed it, latest first (roomSharedState.ts). */
    entityWriters: Map<string, { writerId: string; revision: number; echoed: boolean }[]>;
    /** By screen, the socket that shares on it: the share itself names the person, who may have more pages open. */
    screenSharers: Map<string, string>;
    presence: Map<string, SharedPresenceState>;
    participants: Map<string, ParticipantState>;
    presenterPeerId: string | null;
    /** The participant of the person on this machine, shared by all their local views (#352). */
    localParticipantId?: string | null;
    /** That person's camera as their last active view left it, for a view opened later. */
    selfView?: Record<string, unknown> | null;
}

/** Outcome of an extension-initiated participant removal. */
export interface ParticipantRemovalResult {
    removed: boolean;
    /** Authenticated session behind the removed peer, when it had one. */
    sessionId: string | null;
    remote: boolean;
    displayName?: string;
    /** Of every view they had. */
    devices?: readonly Device[];
    /** The removed person was on this machine. */
    local?: boolean;
}

export interface CollaborationMessage {
    type: string;
    roomId?: string;
    peerId: string;
    entityKind: string;
    entityId: string;
    /** The room revision of what the sender knew of the entity when it changed it. */
    seenRevision?: number;
    payload?: Record<string, unknown>;
}
