import {
    handleVoicePartialMessage,
    handleVoiceSpeechMessage,
    handleVoiceTranscribeMessage,
    type VoiceSpeechSender,
} from './voiceSpeechBridge';
import type { LocalSpeechService } from '../../voice/localSpeech';
import { VOICE_SPEECH_MESSAGE, VOICE_TRANSCRIBE_MESSAGE, VOICE_TRANSCRIBE_PARTIAL_MESSAGE } from '../../voice/speechProtocol';

/**
 * #951: the host side of dictation (core/voice/dictationSession.ts), shared by
 * the Code-XR IDE (its workbench, over IPC) and the VS Code extension (its
 * Dictate Prompt webview, over postMessage). Each message goes to the very
 * handler that answers the scene over the collaboration room
 * (voiceSpeechBridge.ts): the same model status, consented download, audio
 * preparation (prepareSpeechAudio), live partials and transcript cleaning
 * (cleanTranscript). The sender is always this machine's own page, so
 * `local` is true; its `peerId` keeps its audio apart from the scene's.
 *
 * Resolves false for anything that is not one of the three dictation
 * messages, which the caller drops.
 */
export const DICTATION_MESSAGE_TYPES: readonly string[] = Object.freeze([VOICE_SPEECH_MESSAGE, VOICE_TRANSCRIBE_MESSAGE, VOICE_TRANSCRIBE_PARTIAL_MESSAGE]);

export interface DictationPage {
    /** Unique per page (one IDE window, one Dictate Prompt panel). */
    readonly id: string;
    send(message: { type: string; payload: Record<string, unknown> }): void;
}

export async function handleDictationMessage(page: DictationPage, message: unknown, service?: () => LocalSpeechService): Promise<boolean> {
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
        case VOICE_TRANSCRIBE_MESSAGE:
            return handleVoiceTranscribeMessage(sender, payload, service);
        case VOICE_TRANSCRIBE_PARTIAL_MESSAGE:
            return handleVoicePartialMessage(sender, payload, service);
        default:
            return false;
    }
}
