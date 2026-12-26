import { Buffer } from 'buffer';
import { RawData, WebSocket } from 'ws';
import { otherViewsOf, participantIdOf } from './localDevice';
import { send } from './roomMessageCodec';
import type { CollaborationRoomRegistry } from './roomRegistry';
import type { CollaborationPeer, CollaborationRoomState, MicrophoneState, ParticipantState } from './roomTypes';

/**
 * The people of a room talking to each other (#367). The voice travels on the room's own socket, as its only binary
 * messages: a page sends a frame of 40 ms while its microphone is open and somebody speaks, and it goes at once to
 * everybody else, with the participant who speaks written in front by this server. So whoever may enter the room
 * may talk in it, from any network, with no other service in between, and whoever is expelled is cut with the socket.
 *
 * A frame (the browser side is templates/components/codexr/voice/codexrVoiceRuntime/voiceCodec.js; the two must match):
 *
 *   to the server      'V', flags, seq (2 bytes), codec state (4 bytes), 480 bytes of audio
 *   to everybody else  the length of the speaker's id, the id, and the frame as it came
 *
 * Nothing is stored or decoded here, and the voice of a room never becomes text.
 */

export const VOICE_FRAME_MARK = 0x56;
export const VOICE_FRAME_BYTES = 8 + 480;
/** A page sends 25 frames a second; after a hitch the late ones come together. */
const FRAMES_PER_SECOND = 40;
const BURST_FRAMES = 60;
/** Somebody whose connection holds this much is behind: they lose the frame, not the conversation (over a second of voice). */
const MAX_WAITING_BYTES = 16 * 1024;

/** Most open first: what a person with several views is said to be doing. */
const MICROPHONE_STATES: readonly MicrophoneState[] = ['prompt', 'on', 'off'];

/** `microphone { state }`: this page opened or muted its microphone, or its person talks to the AI. Everybody is told. */
export function setMicrophone(registry: CollaborationRoomRegistry, peer: CollaborationPeer, payload: Record<string, unknown>): void {
    const state = MICROPHONE_STATES.find((known) => known === payload['state']);
    const room = registry.getRoomForPeer(peer);
    if (!state || !room) {
        return;
    }
    // Only somebody on this computer can talk to its AI.
    peer.microphone = state === 'prompt' && !peer.local ? 'on' : state;
    // One person, one microphone (#1458): what they do in this window counts for the others.
    for (const view of otherViewsOf(registry, peer, room)) {
        closeMicrophone(view, room);
    }
    publishMicrophone(registry, room, peer);
    // The tabs of a guest are people apart in the room, and one person all the same (#1490).
    for (const tab of otherTabsOfGuest(registry, peer, room)) {
        closeMicrophone(tab, room);
        publishMicrophone(registry, room, tab);
    }
}

function closeMicrophone(view: CollaborationPeer, room: CollaborationRoomState): void {
    if ((view.microphone ?? 'off') !== 'off') {
        view.microphone = 'off';
        send(view, { type: 'microphone-elsewhere', peerId: participantIdOf(view), roomId: room.id, payload: {} });
    }
}

/** The session they came in with, or their browser on the local network; '' on this computer or for a program with neither. */
function guestKey(peer: CollaborationPeer): string {
    if (peer.local) {
        return '';
    }
    return peer.session ? `session ${peer.session.sessionId}` : peer.device.id;
}

function otherTabsOfGuest(registry: CollaborationRoomRegistry, peer: CollaborationPeer, room: CollaborationRoomState): CollaborationPeer[] {
    const guest = guestKey(peer);
    return !guest ? [] : Array.from(registry.peers.values())
        .filter((other) => other !== peer && other.joinedRoom && other.roomId === room.id && guestKey(other) === guest);
}

/** The microphone of a participant is the most open of their views' ones; told when it changed. */
export function publishMicrophone(registry: CollaborationRoomRegistry, room: CollaborationRoomState, view: CollaborationPeer): void {
    const participant = room.participants.get(participantIdOf(view));
    if (!participant) {
        return;
    }
    const views = [view, ...otherViewsOf(registry, view, room)].filter((candidate) => candidate.joinedRoom);
    const state = MICROPHONE_STATES.find((candidate) => views.some((each) => each.microphone === candidate)) ?? 'off';
    if (state === (participant.microphone ?? 'off')) {
        return;
    }
    participant.microphone = state;
    tellAbout(registry, room, participant);
}

/** #1248 `microphone-apart { people }`: this person's voice comes back from the loudspeakers of those people, so neither is to play the other. */
export function setApart(registry: CollaborationRoomRegistry, peer: CollaborationPeer, payload: Record<string, unknown>): void {
    const room = registry.getRoomForPeer(peer);
    const participant = room?.participants.get(participantIdOf(peer));
    const people = payload['people'];
    if (!room || !participant || !Array.isArray(people)) {
        return;
    }
    const apart = Array.from(room.participants.keys()).filter((id) => id !== participant.peerId && people.includes(id));
    if (apart.join() === (participant.apart ?? []).join()) {
        return;
    }
    participant.apart = apart;
    tellAbout(registry, room, participant);
}

function tellAbout(registry: CollaborationRoomRegistry, room: CollaborationRoomState, participant: ParticipantState): void {
    room.revision += 1;
    registry.broadcast(room, {
        type: 'participant-updated',
        peerId: participant.peerId,
        roomId: room.id,
        revision: room.revision,
        payload: participant,
    });
}

/** One binary message of a page: its voice, to everybody else in the room. Anything else is dropped. */
export function relayVoice(registry: CollaborationRoomRegistry, peer: CollaborationPeer, raw: RawData, now = Date.now()): void {
    const room = registry.getRoomForPeer(peer);
    // A muted microphone is muted here too, whatever its page sends.
    if (!room || !isVoiceFrame(raw) || (peer.microphone ?? 'off') === 'off' || !withinRate(peer, now)) {
        return;
    }
    const speaker = Buffer.from(participantIdOf(peer), 'utf8');
    const message = Buffer.concat([Buffer.from([speaker.length]), speaker, raw]);
    for (const listener of listenersOf(registry, room, participantIdOf(peer))) {
        if (listener.socket.readyState === WebSocket.OPEN && listener.socket.bufferedAmount < MAX_WAITING_BYTES) {
            listener.socket.send(message, { binary: true });
        }
    }
}

function isVoiceFrame(raw: RawData): raw is Buffer {
    return Buffer.isBuffer(raw) && raw.length === VOICE_FRAME_BYTES && raw[0] === VOICE_FRAME_MARK;
}

function withinRate(peer: CollaborationPeer, now: number): boolean {
    const allowance = peer.voiceAllowance ?? { frames: BURST_FRAMES, at: now };
    allowance.frames = Math.min(BURST_FRAMES, allowance.frames + (now - allowance.at) / 1000 * FRAMES_PER_SECOND);
    allowance.at = now;
    peer.voiceAllowance = allowance;
    if (allowance.frames < 1) {
        return false;
    }
    allowance.frames -= 1;
    return true;
}

/**
 * One view of every other participant, as two views of one person are on the same loudspeakers. The one with the open
 * microphone plays, because its echo guard only knows what it plays itself (#1464); with none, the one they used last.
 */
function listenersOf(registry: CollaborationRoomRegistry, room: CollaborationRoomState, speakerId: string): CollaborationPeer[] {
    const views = new Map<string, CollaborationPeer>();
    for (const peer of registry.peers.values()) {
        const participantId = participantIdOf(peer);
        if (!peer.joinedRoom || peer.roomId !== room.id || participantId === speakerId) {
            continue;
        }
        const chosen = views.get(participantId);
        if (!chosen || playsBefore(peer, chosen)) {
            views.set(participantId, peer);
        }
    }
    return Array.from(views.values());
}

function playsBefore(peer: CollaborationPeer, other: CollaborationPeer): boolean {
    const [open, otherOpen] = [peer, other].map((view) => (view.microphone ?? 'off') !== 'off');
    return open === otherOpen ? (peer.activeAt ?? 0) > (other.activeAt ?? 0) : open;
}
