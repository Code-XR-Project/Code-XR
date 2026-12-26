import type { AnonymousNames } from '../../collaboration/anonymousName';
import {
    COLLABORATION_AVATARS,
    CollaborationProfile,
    VALID_AVATAR_IDS,
} from '../../collaboration/collaborationProfile';
import { normalizeId } from './roomMessageCodec';
import {
    CollaborationPeer,
    CollaborationRoomState,
    ParticipantState,
    SharedPresenceState,
} from './roomTypes';

/**
 * Who a participant is inside one room: the display name (sanitized, unique
 * per room, a numbered one when none was chosen) and the avatar
 * colour (an explicit one wins, otherwise the least-used in the room). Pure
 * functions over the room state; nothing here sends or broadcasts.
 */

/** The room's allocation order: the model palette, `auto` excluded. */
export const CODEXR_AVATAR_IDS: readonly string[] = COLLABORATION_AVATARS.map((avatar) => avatar.id);

export function getParticipantPresence(participant: ParticipantState): Pick<
    SharedPresenceState,
    'displayName' | 'identityMode' | 'avatarId' | 'role' | 'isPresenter'
> {
    return {
        displayName: participant.displayName,
        identityMode: participant.identityMode,
        avatarId: participant.avatarId,
        role: participant.role,
        isPresenter: participant.isPresenter,
    };
}

function sanitizeDisplayName(value: unknown): string {
    if (typeof value !== 'string') {
        return '';
    }
    const sanitized = value
        .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const characterCount = Array.from(sanitized).length;
    return characterCount >= 2 && characterCount <= 32 ? sanitized : '';
}

function createUniqueDisplayName(room: CollaborationRoomState, requestedName: string, peerId: string): string {
    const existingNames = new Set(
        Array.from(room.participants.values())
            .filter((participant) => participant.peerId !== peerId)
            .map((participant) => participant.displayName.toLocaleLowerCase()),
    );
    if (!existingNames.has(requestedName.toLocaleLowerCase())) {
        return requestedName;
    }

    for (let suffix = 2; suffix < 10_000; suffix += 1) {
        const suffixText = ` ${suffix}`;
        const maxBaseLength = 32 - suffixText.length;
        const base = Array.from(requestedName).slice(0, maxBaseLength).join('').trimEnd();
        const candidate = `${base}${suffixText}`;
        if (!existingNames.has(candidate.toLocaleLowerCase())) {
            return candidate;
        }
    }
    return `${Array.from(requestedName).slice(0, 23).join('')} ${peerId.slice(-6)}`;
}

export function applyProfileToParticipant(
    room: CollaborationRoomState,
    peer: CollaborationPeer,
    participant: ParticipantState,
    profile: CollaborationProfile,
    names: AnonymousNames,
): void {
    // An explicit colour always wins; `auto` (and anything invalid) gets a
    // colour nobody else in this room is wearing.
    const avatarId = normalizeAvatarId(profile.avatarId)
        || assignDistinctAvatarId(room, participant.peerId);
    const customName = profile.identityMode === 'custom'
        ? sanitizeDisplayName(profile.customName)
        : '';
    if (customName) {
        participant.identityMode = 'custom';
        participant.displayName = createUniqueDisplayName(room, customName, participant.peerId);
    } else {
        // Another view of the same person may already have the number (#1451).
        const kept = peer.anonymousDisplayName || (participant.identityMode === 'anonymous' ? participant.displayName : '');
        participant.identityMode = 'anonymous';
        participant.displayName = kept && createUniqueDisplayName(room, kept, participant.peerId) === kept ? kept : names.next(peer.language);
        peer.anonymousDisplayName = participant.displayName;
    }
    participant.avatarId = avatarId;
}

function normalizeAvatarId(value: unknown): string {
    const avatarId = normalizeId(value);
    return VALID_AVATAR_IDS.has(avatarId) ? avatarId : '';
}

/**
 * Pick a palette colour none of the other participants is using, so a room
 * of players who never chose one still reads as distinct people. Past the
 * palette size the least-used colour is reused.
 */
function assignDistinctAvatarId(room: CollaborationRoomState, peerId: string): string {
    const usage = new Map<string, number>(CODEXR_AVATAR_IDS.map((id) => [id, 0]));
    for (const participant of room.participants.values()) {
        if (participant.peerId === peerId) {
            continue;
        }
        const current = usage.get(participant.avatarId);
        if (current !== undefined) {
            usage.set(participant.avatarId, current + 1);
        }
    }

    let chosen = CODEXR_AVATAR_IDS[0];
    let lowest = Number.POSITIVE_INFINITY;
    for (const [avatarId, count] of usage) {
        if (count < lowest) {
            chosen = avatarId;
            lowest = count;
        }
    }
    return chosen;
}
