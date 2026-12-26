import type { CollaborationRoomState, ParticipantState } from './roomTypes';

/**
 * Who has just arrived, for the greeting (#1200). A person is welcomed once:
 * not again when their connection drops and comes back or the page reloads
 * (the same browser tab), nor for a further view of the person on this
 * computer (the same participant, #352). The room forgets it all when it
 * empties for good. Pure functions over the room state.
 */

const MAX_REMEMBERED = 500;

interface RoomWelcomeState {
    /** Participants and tabs already welcomed. */
    welcomed?: Set<string>;
}

/** The participant to greet, or null when this is not an arrival. Marks them as welcomed. */
export function welcomeOnce(room: CollaborationRoomState, participantId: string, tab: string): ParticipantState | null {
    const participant = room.participants.get(participantId);
    if (!participant) {
        return null;
    }
    const state = room as CollaborationRoomState & RoomWelcomeState;
    const welcomed = (state.welcomed ??= new Set());
    const keys = [`person:${participantId}`, `tab:${tab}`];
    const known = keys.some((key) => welcomed.has(key));
    keys.forEach((key) => welcomed.add(key));
    for (const oldest of welcomed) {
        if (welcomed.size <= MAX_REMEMBERED) {
            break;
        }
        welcomed.delete(oldest);
    }
    return known ? null : participant;
}
