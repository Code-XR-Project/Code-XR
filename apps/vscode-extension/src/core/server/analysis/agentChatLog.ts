import type { SharedEntityState } from '../collaboration/roomTypes';
import type { AgentVoiceMailbox, AgentVoiceReply } from '../../voice/agentVoiceMailbox';

/**
 * The conversation with the AI chat, as the panel beside the shared screen
 * shows it (#1202, templates/components/codexr/agent-chat/): what the person
 * said or typed in the scene and what the chat answered.
 *
 * It is an entity of the room that only the server writes (`agent-chat`), so
 * a reload, a second page and a headset on the same network read the same
 * conversation. Guests from another network get it only when the host lets
 * them see the chat (remote/guestView.ts). It lives as long as the room does:
 * nothing is written to disk, and an exported scene never has it.
 *
 * Its own state is all there is: `agentId` is the chat talked to and `readTo`
 * the last of its messages already here.
 */

export const AGENT_CHAT_KIND = 'agent-chat';
export const AGENT_CHAT_ID = 'main';
export const AGENT_CHAT_ENTRIES_KEPT = 40;
/** What one message shows of itself; the whole of it is in the chat. */
export const AGENT_CHAT_ENTRY_CHARS = 4_000;
/** The whole conversation travels with every change of it. */
export const AGENT_CHAT_TOTAL_CHARS = 60_000;

export interface AgentChatEntry {
    readonly id: string;
    readonly who: 'person' | 'agent';
    readonly name: string;
    readonly text: string;
    readonly at: number;
    /** False for what the chat says while it is still working. */
    readonly final: boolean;
}

interface AgentChatState {
    readonly agentId: string;
    readonly agentName: string;
    readonly readTo: number;
    readonly entries: readonly AgentChatEntry[];
}

/** What the log needs of a room. */
export interface AgentChatRoom {
    getSharedEntity(entityKind: string, entityId: string): SharedEntityState | null;
    upsertSharedEntity(entity: SharedEntityState): void;
}

function stateOf(room: AgentChatRoom): AgentChatState | null {
    return room.getSharedEntity(AGENT_CHAT_KIND, AGENT_CHAT_ID) as unknown as AgentChatState | null;
}

/** The newest messages that fit, oldest first. */
export function keepNewest(entries: readonly AgentChatEntry[]): AgentChatEntry[] {
    const kept: AgentChatEntry[] = [];
    let chars = 0;
    for (const entry of entries.slice(-AGENT_CHAT_ENTRIES_KEPT).reverse()) {
        chars += entry.text.length;
        if (kept.length > 0 && chars > AGENT_CHAT_TOTAL_CHARS) {
            break;
        }
        kept.unshift(entry);
    }
    return kept;
}

function publish(room: AgentChatRoom, state: AgentChatState): void {
    room.upsertSharedEntity({ ...state, entries: keepNewest(state.entries), entityKind: AGENT_CHAT_KIND, entityId: AGENT_CHAT_ID });
}

/** The person said or typed something and it is on its way to the chat. */
export function logSentence(room: AgentChatRoom, person: string, agent: { readonly id: string; readonly label: string }, sentence: { readonly id: string; readonly text: string; readonly at: number }): void {
    const before = stateOf(room);
    const said: AgentChatEntry = { id: sentence.id, who: 'person', name: person, text: sentence.text, at: sentence.at, final: true };
    publish(room, {
        agentId: agent.id,
        agentName: agent.label,
        // Of another chat, only what it says from now on.
        readTo: before?.agentId === agent.id ? before.readTo : sentence.at - 1,
        entries: [...(before?.entries ?? []), said],
    });
}

function entryOf(reply: AgentVoiceReply, name: string): AgentChatEntry {
    const cut = reply.text.length > AGENT_CHAT_ENTRY_CHARS;
    return { id: reply.id, who: 'agent', name, text: cut ? `${reply.text.slice(0, AGENT_CHAT_ENTRY_CHARS)}\u2026` : reply.text, at: reply.at, final: reply.final };
}

function withReplies(before: readonly AgentChatEntry[], replies: readonly AgentVoiceReply[], name: string): AgentChatEntry[] {
    const entries = [...before];
    for (const reply of replies) {
        const last = entries.at(-1);
        const next = entryOf(reply, name);
        // Its last message while working was the answer itself: said once.
        if (last?.who === 'agent' && !last.final && last.text === next.text) {
            entries.pop();
        }
        entries.push(next);
    }
    return entries;
}

/** Brings what the chat has written since; any page of this computer that asks for its status is enough. */
export async function catchUp(room: AgentChatRoom, mailbox: AgentVoiceMailbox): Promise<void> {
    const asked = stateOf(room);
    if (!asked) {
        return;
    }
    const replies = await mailbox.replies(asked.agentId, asked.readTo);
    // Read again: two pages may have asked at once, or the person spoken meanwhile.
    const now = stateOf(room);
    if (!now || now.agentId !== asked.agentId) {
        return;
    }
    const fresh = replies.filter((reply) => reply.at > now.readTo);
    if (fresh.length === 0) {
        return;
    }
    publish(room, { ...now, readTo: fresh.at(-1)?.at ?? now.readTo, entries: withReplies(now.entries, fresh, now.agentName) });
}

const isAgentChat = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && (value as Record<string, unknown>)['entityKind'] === AGENT_CHAT_KIND;

/** The conversation for a guest who may not read the chat: an empty one. Anything else as it is. */
export function withoutConversation(entity: unknown): unknown {
    return isAgentChat(entity) ? { entityKind: AGENT_CHAT_KIND, entityId: AGENT_CHAT_ID, entries: [] } : entity;
}
