import { handleVoiceSpeechMessage, handleVoiceStreamMessage, type SpeechServiceFor, type VoiceSpeechSender } from './voiceSpeechBridge';
import { VOICE_SPEECH_MESSAGE, VOICE_STREAM_MESSAGE } from '../../voice/speechProtocol';

/**
 * #951: the host side of dictation (core/voice/dictationSession.ts), shared by
 * the Code-XR IDE (its workbench, over IPC) and the VS Code extension (its
 * Dictate Prompt webview, over postMessage). Each message goes to the very
 * handler that answers the scene over the collaboration room
 * (voiceSpeechBridge.ts): the same model status, consented download and live
 * transcript (#1175: the audio streamed piece by piece, the text answered as
 * it grows). The sender is always this machine's own page, so
 * `local` is true; its `peerId` keeps its audio apart from the scene's.
 *
 * Resolves false for anything that is not one of the two dictation
 * messages, which the caller drops.
 */
export const DICTATION_MESSAGE_TYPES: readonly string[] = Object.freeze([VOICE_SPEECH_MESSAGE, VOICE_STREAM_MESSAGE]);

export interface DictationPage {
    /** Unique per page (one IDE window, one Dictate Prompt panel). */
    readonly id: string;
    send(message: { type: string; payload: Record<string, unknown> }): void;
}

export async function handleDictationMessage(page: DictationPage, message: unknown, service?: SpeechServiceFor): Promise<boolean> {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
        return false;
    }
    const { type, payload } = message as { type?: unknown; payload?: unknown };
    const sender: VoiceSpeechSender = {
        peerId: `dictation:${page.id}`,
        local: true,
        send: (reply) => page.send(reply as { type: string; payload: Record<string, unknown> }),
    };
    switch (type) {
        case VOICE_SPEECH_MESSAGE:
            return handleVoiceSpeechMessage(sender, payload, service);
        case VOICE_STREAM_MESSAGE:
            return handleVoiceStreamMessage(sender, payload, service);
        default:
            return false;
    }
}
