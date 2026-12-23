import { randomUUID } from 'crypto';
import { getScenePreferences } from '../../charts/scenePreferences';
import { getLogger } from '../../../platform/logging/sink';
import { AGENT_GREETING_MESSAGE, GREETING_STREAM_PREFIX, composeGreeting, parseGreetingRequest } from '../../voice/agentGreeting';
import type { LocalVoiceService } from '../../voice/localVoice';
import { AGENT_VOICE_HEARD_MESSAGE } from '../../voice/voiceOutputProtocol';
import type { ParticipantState } from '../collaboration/roomTypes';
import { audioPieces, voiceService, type AudioPiece } from './voiceOutputBridge';

const logger = getLogger('AGENT_GREETING');

/**
 * #1200: greets by name whoever arrives, for the whole room. Unlike `voice-tts`
 * anybody may ask, guests included, because the words are chosen here. The
 * text always goes, and the sound with it when Code-XR's voice is on this
 * computer and the person lets it read (`voice.enabled`, `voice.readAloud`).
 */

export interface GreetingSender {
    /** The sender as a participant when they have just arrived, else null (roomWelcome.ts). */
    welcomeOnce(tab: string): ParticipantState | null;
    broadcast(payload: Record<string, unknown>): void;
}

/** A crowd that arrives at once: further greetings are only shown, so the chat's voice is not kept waiting. */
const MAX_WAITING = 4;
let waiting = 0;
let lastPhrase: string | null = null;

function mayBeRead(): boolean {
    const voice = (getScenePreferences() as { voice?: { enabled?: unknown; readAloud?: unknown } }).voice;
    return voice?.enabled !== false && voice?.readAloud !== 'off';
}

/** Answers one `agent-greet-me` message. Always returns true: the message is ours. */
export async function handleAgentGreetMeMessage(sender: GreetingSender, payload: unknown, service: () => LocalVoiceService = voiceService): Promise<boolean> {
    const request = parseGreetingRequest(payload);
    const person = request && sender.welcomeOnce(request.tab);
    if (!request || !person) {
        return true;
    }
    const greeting = composeGreeting(request, person.identityMode === 'custom' ? person.displayName : '', lastPhrase);
    lastPhrase = greeting.phrase;
    const pieces = await greetingAudio(greeting.spoken, request.lang, service);
    const stream = GREETING_STREAM_PREFIX + randomUUID();
    // The words and their sound together, so the face says what is read on the screen.
    sender.broadcast({ type: AGENT_GREETING_MESSAGE, payload: { stream, text: greeting.text, lang: request.lang } });
    pieces.forEach((piece) => sender.broadcast({ type: AGENT_VOICE_HEARD_MESSAGE, payload: { stream, ...piece } }));
    return true;
}

async function greetingAudio(text: string, lang: 'en' | 'es', service: () => LocalVoiceService): Promise<AudioPiece[]> {
    if (waiting >= MAX_WAITING || !mayBeRead()) {
        return [];
    }
    waiting += 1;
    try {
        const voice = service();
        return voice.status().state === 'ready' ? await audioPieces(voice, text, lang) : [];
    } catch (error) {
        logger.warn('the greeting could not be said:', error);
        return [];
    } finally {
        waiting -= 1;
    }
}
