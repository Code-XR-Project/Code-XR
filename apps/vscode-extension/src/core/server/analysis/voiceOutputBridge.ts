import { getHost } from '../../host/hostRegistry';
import { getLogger } from '../../../platform/logging/sink';
import { localVoiceFor, type LocalVoiceService, type VoiceStatus } from '../../voice/localVoice';
import { echoRequestId } from '../../voice/speechProtocol';
import {
    AGENT_VOICE_HEARD_MESSAGE,
    AGENT_VOICE_HUSHED_MESSAGE,
    VOICE_SAMPLE_RATE,
    VOICE_TTS_AUDIO_MESSAGE,
    VOICE_TTS_STATUS_MESSAGE,
    parseVoiceRequest,
    toVoicePcm,
    voicePcmChunks,
} from '../../voice/voiceOutputProtocol';
import type { VoiceSpeechSender } from './voiceSpeechBridge';

const logger = getLogger('VOICE_OUTPUT');

/**
 * #1164: Code-XR's own voice over the collaboration room, beside local
 * speech-to-text (voiceSpeechBridge.ts) and with the same rule: only a peer
 * on this machine. The download is the person's own consented action, and
 * what is said is the chat's answer to them, never a guest's.
 *
 * #1191: that peer may have a sentence heard by the whole room (`stream`).
 * The others, guests from another network included, get the audio only; they
 * cannot make the voice say anything, nor stop it.
 */

export interface VoiceOutputSender extends VoiceSpeechSender {
    broadcastToOthers(payload: Record<string, unknown>): void;
}

/** Code-XR's voice of this host. */
export function voiceService(): LocalVoiceService {
    return localVoiceFor(getHost().paths);
}

function sendStatus(sender: VoiceSpeechSender, requestId: string, status: VoiceStatus | Record<string, unknown>): void {
    sender.send({ type: VOICE_TTS_STATUS_MESSAGE, payload: { requestId, ...status } });
}

function sendAudio(sender: VoiceSpeechSender, requestId: string, payload: Record<string, unknown>): void {
    sender.send({ type: VOICE_TTS_AUDIO_MESSAGE, payload: { requestId, ...payload } });
}

/** Answers one `voice-tts` message. Always returns true: the message is ours. */
export async function handleVoiceOutputMessage(sender: VoiceOutputSender, payload: unknown, service: () => LocalVoiceService = voiceService): Promise<boolean> {
    if (!sender.local) {
        logger.warn('voice-tts refused: the sender is not on this machine');
        sendStatus(sender, echoRequestId(payload), { state: 'refused' });
        return true;
    }
    const request = parseVoiceRequest(payload);
    if (!request) {
        sendStatus(sender, echoRequestId(payload), { state: 'failed', detail: 'malformed request' });
        return true;
    }
    if (request.action === 'hush') {
        sender.broadcastToOthers({ type: AGENT_VOICE_HUSHED_MESSAGE, payload: { stream: request.stream } });
        return true;
    }
    const voice = service();
    if (request.action === 'status') {
        sendStatus(sender, request.requestId, voice.status());
        // The scene asks when a chat is there: the engine loads before the first answer.
        voice.warm();
        return true;
    }
    if (request.action === 'download') {
        await download(sender, request.requestId, voice);
        return true;
    }
    await speak(sender, request, voice);
    return true;
}

/** Downloads the voice the person accepted, telling the scene how far it got. */
async function download(sender: VoiceSpeechSender, requestId: string, voice: LocalVoiceService): Promise<void> {
    logger.info('Downloading Code-XR\'s voice at the scene\'s request (the person accepted its consent card)');
    const progress = (status: VoiceStatus) => sendStatus(sender, requestId, status);
    const pending = voice.download(progress);
    progress(voice.status());
    const final = await pending;
    if (final.state === 'failed') {
        logger.warn(`Voice download failed: ${final.detail ?? ''}`);
    }
    sendStatus(sender, requestId, final);
}

/** One piece of a sentence as the room carries it, under its message limit. */
export interface AudioPiece {
    readonly index: number;
    readonly total: number;
    readonly sampleRate: number;
    readonly pcm: string;
}

export async function audioPieces(voice: LocalVoiceService, text: string, lang: 'en' | 'es'): Promise<AudioPiece[]> {
    const { audio, sampleRate } = await voice.synthesize(text, lang);
    const chunks = voicePcmChunks(toVoicePcm(audio, sampleRate));
    return chunks.map((pcm, index) => ({ index, total: chunks.length, sampleRate: VOICE_SAMPLE_RATE, pcm }));
}

/** Says one sentence: its audio in room-sized pieces, or why there is none. */
async function speak(sender: VoiceOutputSender, request: { requestId: string; text: string; lang: 'en' | 'es'; stream: string | null }, voice: LocalVoiceService): Promise<void> {
    const state = voice.status().state;
    if (state !== 'ready') {
        sendAudio(sender, request.requestId, { ok: false, reason: state === 'unavailable' ? 'unavailable' : 'model-missing', state });
        return;
    }
    try {
        (await audioPieces(voice, request.text, request.lang)).forEach((piece) => {
            sendAudio(sender, request.requestId, { ok: true, ...piece });
            if (request.stream) {
                sender.broadcastToOthers({ type: AGENT_VOICE_HEARD_MESSAGE, payload: { stream: request.stream, ...piece } });
            }
        });
    } catch (error) {
        logger.warn('voice-tts failed:', error);
        sendAudio(sender, request.requestId, { ok: false, reason: 'failed', detail: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
    }
}
