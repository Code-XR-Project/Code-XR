import { getHost } from '../../host/hostRegistry';
import type { CodeXRHost } from '../../host/codeXRHost';
import { getLogger } from '../../../platform/logging/sink';
import {
    VOICE_AI_TIMEOUT_MS,
    VOICE_INTERPRET_RESULT_MESSAGE,
    VOICE_SYSTEM_PROMPT,
    buildVoiceInterpretPrompt,
    parseVoiceInterpretAnswer,
    parseVoiceInterpretRequest,
    voiceAnswerSchema,
    type VoiceInterpretRequest,
} from '../../voice/voiceIntentCatalogue';

const logger = getLogger('VOICE_INTERPRET');

/**
 * #682: the scene asks, over the collaboration room, for an AI reading of a
 * command its grammar and local scorer did not understand (`voice-interpret`
 * { requestId, utterance, lang, mode, files }); the server answers that peer
 * only with `voice-interpret-result`. Shared by every host, like "Open in
 * editor" (editorNavigation.ts): the host's part is `CodeXRHost.interpretWithAi`.
 *
 * Only a peer on this machine may ask (never a guest through a tunnel or the
 * LAN), one request at a time per peer. The scene asks only after the person
 * consented on its AI card; the answer is validated against the action
 * catalogue here and again in the scene before anything runs.
 */

export interface VoiceInterpretSender {
    readonly peerId: string;
    readonly local: boolean;
    send(payload: Record<string, unknown>): void;
}

const inFlight = new Set<string>();

function reply(sender: VoiceInterpretSender, requestId: string, payload: Record<string, unknown>): void {
    sender.send({ type: VOICE_INTERPRET_RESULT_MESSAGE, payload: { requestId, ...payload } });
}

/** Answers one `voice-interpret` room message. Always returns true: the message is ours. */
export async function handleVoiceInterpretMessage(sender: VoiceInterpretSender, payload: unknown, host: CodeXRHost = getHost()): Promise<boolean> {
    const rawId = payload && typeof payload === 'object' ? (payload as Record<string, unknown>)['requestId'] : undefined;
    const echoId = typeof rawId === 'string' ? rawId.slice(0, 64) : '';
    if (!sender.local) {
        logger.warn('voice-interpret refused: the sender is not on this machine');
        reply(sender, echoId, { ok: false, reason: 'refused' });
        return true;
    }
    const request = parseVoiceInterpretRequest(payload);
    if (!request) {
        reply(sender, echoId, { ok: false, reason: 'failed', detail: 'malformed request' });
        return true;
    }
    const interpretWithAi = host.interpretWithAi?.bind(host);
    if (!interpretWithAi) {
        reply(sender, request.requestId, { ok: false, reason: 'unavailable' });
        return true;
    }
    if (inFlight.has(sender.peerId)) {
        reply(sender, request.requestId, { ok: false, reason: 'busy' });
        return true;
    }
    inFlight.add(sender.peerId);
    try {
        reply(sender, request.requestId, await askHost(interpretWithAi, request));
    } catch (error) {
        logger.warn('voice-interpret failed:', error);
        reply(sender, request.requestId, { ok: false, reason: 'failed' });
    } finally {
        inFlight.delete(sender.peerId);
    }
    return true;
}

/** The host's AI on one checked request, as the result payload. */
async function askHost(interpretWithAi: NonNullable<CodeXRHost['interpretWithAi']>, request: VoiceInterpretRequest): Promise<Record<string, unknown>> {
    const answer = await interpretWithAi({
        system: VOICE_SYSTEM_PROMPT,
        prompt: buildVoiceInterpretPrompt(request),
        schema: voiceAnswerSchema(),
        timeoutMs: VOICE_AI_TIMEOUT_MS,
    });
    if (!answer.ok) {
        return { ok: false, reason: answer.reason, detail: answer.detail };
    }
    const parsed = parseVoiceInterpretAnswer(answer.text);
    if (!parsed) {
        return { ok: false, reason: 'failed', detail: 'the AI did not answer with the expected JSON' };
    }
    return { ok: true, actions: parsed.actions, reply: parsed.reply, dropped: parsed.dropped, provider: answer.provider };
}
