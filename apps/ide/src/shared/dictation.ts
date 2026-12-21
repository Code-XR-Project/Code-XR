/**
 * #951: dictation in the chat composer, the IPC contract. The renderer runs
 * the shared session (`@codexr/core/voice/dictationSession`) and sends its
 * messages here; the main process hands each one to the shared host
 * (`@codexr/core/server/analysis/dictationHost`), which answers with the scene's own
 * speech handlers (same local Whisper model, consent, storage, audio
 * preparation and transcript cleaning) and replies on `dictationMessage` to
 * the calling window only.
 *
 * `arm` comes right before the page asks for the microphone: the workbench
 * gets the microphone only for a few seconds after the person pressed the
 * dictation button or its key (main/dictation/dictationMicrophonePolicy.ts),
 * so nothing else on the page can record without that press.
 */

export interface DictationWireMessage {
    readonly type: string;
    readonly payload: Record<string, unknown>;
}

export interface DictationApi {
    /** One message of the speech protocol (voice-speech, voice-transcribe, voice-transcribe-partial). */
    send(message: DictationWireMessage): Promise<void>;
    /** Lets this window's page ask for the microphone in the next few seconds. */
    arm(): Promise<void>;
    onMessage(listener: (message: DictationWireMessage) => void): () => void;
}

export const DICTATION_IPC_CHANNELS = {
    dictationSend: 'codexr:dictation:send',
    dictationArm: 'codexr:dictation:arm',
} as const;

export const DICTATION_IPC_EVENTS = {
    dictationMessage: 'codexr:dictation:message',
} as const;

/** How long after `arm` the workbench may ask for the microphone. */
export const DICTATION_ARM_MS = 10_000;
