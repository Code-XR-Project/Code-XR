import { getLogger } from '../../../platform/logging/sink';
import { AgentVoiceMailbox, UTTERANCE_MAX_CHARS, cleanText, isListenerId } from '../../voice/agentVoiceMailbox';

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
 * there is one. `reply` is that chat's last answer after `since`.
 *
 * Only a peer on this computer: a sentence becomes a prompt of the person's
 * own chat, which can edit files and run commands, so a collaboration guest
 * (LAN, tunnel) is never offered an agent and is refused one.
 */

export const AGENT_VOICE_STATUS_MESSAGE = 'agent-voice-status';
export const AGENT_VOICE_STATUS_RESULT_MESSAGE = 'agent-voice-status-result';
export const AGENT_VOICE_SEND_MESSAGE = 'agent-voice-send';
export const AGENT_VOICE_SENT_MESSAGE = 'agent-voice-sent';

export interface AgentVoiceSender {
    readonly peerId: string;
    readonly local: boolean;
    send(payload: Record<string, unknown>): void;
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
        sender.send({ type: AGENT_VOICE_STATUS_RESULT_MESSAGE, payload: { requestId, ok: false, agents: [], reason } });
        return true;
    }
    try {
        const box = mailboxOf(mailbox);
        const listeners = await box.listeners(root);
        const agentId = isListenerId(fields['agentId']) ? fields['agentId'] : null;
        const since = typeof fields['since'] === 'number' && Number.isFinite(fields['since']) ? fields['since'] : Number.POSITIVE_INFINITY;
        const reply = agentId && listeners.some((entry) => entry.id === agentId) ? await box.lastReply(agentId, since) : null;
        sender.send({
            type: AGENT_VOICE_STATUS_RESULT_MESSAGE,
            payload: {
                requestId,
                ok: true,
                agents: listeners.map((entry) => ({ id: entry.id, kind: entry.kind, label: entry.label })),
                ...(reply ? { reply: { text: reply.text, at: reply.at, utteranceId: reply.utteranceId } } : {}),
            },
        });
    } catch (error) {
        logger.warn('agent-voice-status failed:', error);
        sender.send({ type: AGENT_VOICE_STATUS_RESULT_MESSAGE, payload: { requestId, ok: false, agents: [], reason: 'failed' } });
    }
    return true;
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
        return answer({ ok: true, agent: { id: posted.listener.id, kind: posted.listener.kind, label: posted.listener.label }, utteranceId: posted.utterance.id, at: posted.utterance.at });
    } catch (error) {
        logger.warn('agent-voice-send failed:', error);
        return answer({ ok: false, reason: 'failed' });
    }
}
