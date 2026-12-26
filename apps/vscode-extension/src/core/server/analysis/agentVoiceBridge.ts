import { getLogger } from '../../../platform/logging/sink';
import { catchUp, logSentence, type AgentChatRoom } from './agentChatLog';
import { AgentVoiceMailbox, type AgentVoiceReply, UTTERANCE_MAX_CHARS, cleanText, isListenerId } from '../../voice/agentVoiceMailbox';

const logger = getLogger('AGENT_VOICE');

/**
 * #1159: the scene's side of talking to the agent. Over the collaboration room:
 *
 *   agent-voice-status  { requestId, agentId?, since? }
 *     → agent-voice-status-result { requestId, ok, agents: [{ id, kind, label }], reply?, reason? }
 *   agent-voice-send    { requestId, text, lang, agentId? }
 *     → agent-voice-sent { requestId, ok, agent?, utteranceId?, reason? }
 *
 * `agents` are the chats open on this computer for the scene's folder
 * (core/voice/agentVoiceMailbox.ts); the scene shows its microphone only while
 * there is one. `reply` is that chat's last answer after `since`; `replies` (#1164) every message after it, what it said while working (`final: false`) and its answer.
 *
 * Only a peer on this computer: a sentence becomes a prompt of the person's
 * own chat, which can edit files and run commands, so a collaboration guest
 * (LAN, tunnel) is never offered an agent and is refused one. Its refused
 * status says only whether a chat is open (`hear`, #1191): then it may hear
 * that chat's voice, so its page offers the button that mutes it.
 */

export const AGENT_VOICE_STATUS_MESSAGE = 'agent-voice-status';
export const AGENT_VOICE_STATUS_RESULT_MESSAGE = 'agent-voice-status-result';
export const AGENT_VOICE_SEND_MESSAGE = 'agent-voice-send';
export const AGENT_VOICE_SENT_MESSAGE = 'agent-voice-sent';

export interface AgentVoiceSender {
    readonly peerId: string;
    readonly local: boolean;
    send(payload: Record<string, unknown>): void;
    /** The name others see in the room. */
    senderName?(): string;
}

/** The sender with its room, where the conversation is kept (#1202); null for a sender without one. */
function chatRoomOf(sender: AgentVoiceSender & Partial<AgentChatRoom>): AgentChatRoom | null {
    return sender.getSharedEntity && sender.upsertSharedEntity ? sender as AgentVoiceSender & AgentChatRoom : null;
}

async function catchUpWith(sender: AgentVoiceSender, box: AgentVoiceMailbox): Promise<void> {
    const room = chatRoomOf(sender);
    if (room) {
        await catchUp(room, box);
    }
}

function logPosted(sender: AgentVoiceSender, posted: NonNullable<Awaited<ReturnType<AgentVoiceMailbox['post']>>>): void {
    const room = chatRoomOf(sender);
    if (room) {
        logSentence(room, sender.senderName?.() ?? '', posted.listener, posted.utterance);
    }
}

let sharedMailbox: AgentVoiceMailbox | null = null;
function mailboxOf(given: AgentVoiceMailbox | undefined): AgentVoiceMailbox {
    if (given) {
        return given;
    }
    sharedMailbox ??= new AgentVoiceMailbox();
    return sharedMailbox;
}

function fieldsOf(payload: unknown): Record<string, unknown> {
    return payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
}

function requestIdOf(fields: Record<string, unknown>): string {
    return typeof fields['requestId'] === 'string' ? fields['requestId'].slice(0, 64) : '';
}

/** Why this peer may not use an agent, or null when it may. */
function refusal(sender: AgentVoiceSender, root: string | null): string | null {
    if (!sender.local) {
        return 'not-local';
    }
    return root ? null : 'no-folder';
}

/** Answers `agent-voice-status`: the chats the scene can talk to, and the chosen one's new answer. */
export async function handleAgentVoiceStatusMessage(sender: AgentVoiceSender, payload: unknown, root: string | null, mailbox?: AgentVoiceMailbox): Promise<boolean> {
    const fields = fieldsOf(payload);
    const requestId = requestIdOf(fields);
    const reason = refusal(sender, root);
    if (reason || !root) {
        const hear = await hears(reason, root, mailbox);
        sender.send({ type: AGENT_VOICE_STATUS_RESULT_MESSAGE, payload: { requestId, ok: false, agents: [], reason, ...(hear ? { hear } : {}) } });
        return true;
    }
    try {
        const box = mailboxOf(mailbox);
        const listeners = await box.listeners(root);
        await catchUpWith(sender, box);
        const replies = await repliesFor(box, fields);
        const owner = await box.owner(root);
        const reply = replies.filter((entry) => entry.final).at(-1) ?? null;
        sender.send({
            type: AGENT_VOICE_STATUS_RESULT_MESSAGE,
            payload: {
                requestId,
                ok: true,
                agents: listeners.map((entry) => ({ id: entry.id, kind: entry.kind, label: entry.label })),
                // #1164: the chat that opened this scene (/code-xr); the scene talks to it and never switches away on its own.
                ...(owner && listeners.some((entry) => entry.id === owner) ? { owner } : {}),
                // #1164: every message after `since`, what the chat said while working first; `reply` is its answer.
                ...(replies.length ? { replies: replies.map((entry) => ({ text: entry.text, at: entry.at, utteranceId: entry.utteranceId, final: entry.final })) } : {}),
                ...(reply ? { reply: { text: reply.text, at: reply.at, utteranceId: reply.utteranceId } } : {}),
            },
        });
    } catch (error) {
        logger.warn('agent-voice-status failed:', error);
        sender.send({ type: AGENT_VOICE_STATUS_RESULT_MESSAGE, payload: { requestId, ok: false, agents: [], reason: 'failed' } });
    }
    return true;
}

/** #1191: a guest may hear the voice of a chat open here. */
async function hears(reason: string | null, root: string | null, mailbox?: AgentVoiceMailbox): Promise<boolean> {
    if (reason !== 'not-local' || !root) {
        return false;
    }
    try {
        return (await mailboxOf(mailbox).listeners(root)).length > 0;
    } catch {
        return false;
    }
}

/** What the asked-for chat said after `since`; read even while it is briefly missing from the list (a late heartbeat): its messages are still its own. */
async function repliesFor(box: AgentVoiceMailbox, fields: Record<string, unknown>): Promise<AgentVoiceReply[]> {
    const agentId = fields['agentId'];
    const since = fields['since'];
    if (!isListenerId(agentId)) {
        return [];
    }
    return box.replies(agentId, typeof since === 'number' && Number.isFinite(since) ? since : Number.POSITIVE_INFINITY);
}

/** Answers `agent-voice-send`: leaves the sentence for the chosen chat (the most recent one when none is named). */
export async function handleAgentVoiceSendMessage(sender: AgentVoiceSender, payload: unknown, root: string | null, mailbox?: AgentVoiceMailbox): Promise<boolean> {
    const fields = fieldsOf(payload);
    const requestId = requestIdOf(fields);
    const answer = (result: Record<string, unknown>): boolean => {
        sender.send({ type: AGENT_VOICE_SENT_MESSAGE, payload: { requestId, ...result } });
        return true;
    };
    const reason = refusal(sender, root);
    if (reason || !root) {
        logger.warn(`agent-voice-send refused: ${reason ?? 'no folder'}`);
        return answer({ ok: false, reason });
    }
    const text = cleanText(fields['text'], UTTERANCE_MAX_CHARS);
    if (!text) {
        return answer({ ok: false, reason: 'empty' });
    }
    try {
        const posted = await mailboxOf(mailbox).post(root, isListenerId(fields['agentId']) ? fields['agentId'] : null, text, fields['lang'] === 'es' ? 'es' : 'en');
        if (!posted) {
            return answer({ ok: false, reason: 'no-agent' });
        }
        logPosted(sender, posted);
        return answer({ ok: true, agent: { id: posted.listener.id, kind: posted.listener.kind, label: posted.listener.label }, utteranceId: posted.utterance.id, at: posted.utterance.at });
    } catch (error) {
        logger.warn('agent-voice-send failed:', error);
        return answer({ ok: false, reason: 'failed' });
    }
}
