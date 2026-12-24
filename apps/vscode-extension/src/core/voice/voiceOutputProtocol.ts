/**
 * #1164: Code-XR's own voice, the part shared by the scene and every host.
 * Adrián (22-dic): the chat's words are read with a voice of Code-XR's own,
 * the same in every browser and in the IDE, never an operating-system or
 * browser voice. The scene asks the analysis server, over the collaboration
 * room, to say a sentence; the server synthesizes it on this computer
 * (core/voice/localVoice.ts, Supertonic 2) and sends the audio back.
 *
 * Messages (the browser side is templates/components/codexr/voice/
 * codexrVoiceRuntime/agentSpeech.js and must match):
 *
 *   voice-tts         { requestId, action: 'status' | 'download' }
 *                     { requestId, action: 'speak', text, lang, stream? }
 *                     { requestId, action: 'hush', stream }
 *   voice-tts-status  { requestId, state, received?, total?, detail?, model }
 *   voice-tts-audio   { requestId, ok: true, index, total, sampleRate, pcm }   one piece of the audio
 *                     { requestId, ok: false, reason, detail? }
 *
 * #1191: a sentence with a `stream` is for the whole room. Everybody else in it
 * gets the same audio, and nothing but the audio (no text):
 *
 *   agent-voice-heard  { stream, index, total, sampleRate, pcm }
 *   agent-voice-hushed { stream }   the reading was cut short (the person talked again, Esc, Next)
 *
 * The audio is mono 16-bit little-endian PCM at VOICE_SAMPLE_RATE, base64,
 * in pieces of at most VOICE_CHUNK_SECONDS so one room message stays well
 * under the room's 256 KB limit. Pure: no I/O.
 */

import type { Lang } from '../common/lang';

export const VOICE_TTS_MESSAGE = 'voice-tts';
export const VOICE_TTS_STATUS_MESSAGE = 'voice-tts-status';
export const VOICE_TTS_AUDIO_MESSAGE = 'voice-tts-audio';
export const AGENT_VOICE_HEARD_MESSAGE = 'agent-voice-heard';
export const AGENT_VOICE_HUSHED_MESSAGE = 'agent-voice-hushed';

/** Half the model's 44.1 kHz: speech loses nothing audible, and a sentence costs half the bytes. */
export const VOICE_SAMPLE_RATE = 22_050;
export const VOICE_CHUNK_SECONDS = 2.5;
export const VOICE_CHUNK_BYTES = Math.round(VOICE_SAMPLE_RATE * VOICE_CHUNK_SECONDS) * 2;
/** What one request may ask to say: the scene sends the answer sentence by sentence. */
export const VOICE_TEXT_MAX_CHARS = 600;

export type VoiceLang = Lang;

/**
 * The voice, downloaded once after the person consents in the scene and kept
 * under the host's per-user storage. Supertonic 2: Spanish and English (also
 * Korean, Portuguese, French), 66M parameters, ONNX weights loaded by the
 * transformers.js bundle (dist/speech/voiceEngine.js). Weights under the OpenRAIL-M
 * licence (use restrictions, no fee), downloaded from Hugging Face by the
 * person, never redistributed with Code-XR. Pinned to a commit, so a new
 * upload cannot change what was consented to.
 */
export const VOICE_MODEL = Object.freeze({
    id: 'onnx-community/Supertonic-TTS-2-ONNX',
    revision: '68d4d9420d0e0e51d14656e1ec5c9b091490b49e',
    label: 'Supertonic 2',
    licence: 'OpenRAIL-M',
    approxMegabytes: 264,
    source: 'huggingface.co/onnx-community/Supertonic-TTS-2-ONNX',
    voice: 'voices/F1.bin',
    steps: 5,
    speed: 1.05,
    files: Object.freeze([
        'config.json',
        'tokenizer.json',
        'tokenizer_config.json',
        'onnx/text_encoder.onnx',
        'onnx/text_encoder.onnx_data',
        'onnx/latent_denoiser.onnx',
        'onnx/latent_denoiser.onnx_data',
        'onnx/voice_decoder.onnx',
        'onnx/voice_decoder.onnx_data',
        'voices/F1.bin',
    ]),
});

export function voiceModelUrl(file: string): string {
    return `https://huggingface.co/${VOICE_MODEL.id}/resolve/${VOICE_MODEL.revision}/${file}`;
}

/** What every status message carries about the voice, for the consent card and the docs. */
export function voiceModelSummary(): { label: string; megabytes: number; source: string; licence: string } {
    return { label: VOICE_MODEL.label, megabytes: VOICE_MODEL.approxMegabytes, source: VOICE_MODEL.source, licence: VOICE_MODEL.licence };
}

const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type VoiceRequest =
    | { readonly requestId: string; readonly action: 'status' }
    | { readonly requestId: string; readonly action: 'download' }
    | { readonly requestId: string; readonly action: 'speak'; readonly text: string; readonly lang: VoiceLang; readonly stream: string | null }
    | { readonly requestId: string; readonly action: 'hush'; readonly stream: string };

/** One `voice-tts` message, or null when malformed. The text is cleaned to one line of speech. */
export function parseVoiceRequest(payload: unknown): VoiceRequest | null {
    const value = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
    const requestId = idOf(value, 'requestId');
    if (!requestId) {
        return null;
    }
    const action = value['action'];
    switch (action) {
        case 'status':
        case 'download':
            return { requestId, action };
        case 'hush':
            return parseHush(requestId, value);
        case 'speak':
            return parseSpeak(requestId, value);
        default:
            return null;
    }
}

function idOf(value: Record<string, unknown>, field: 'requestId' | 'stream'): string | null {
    const id = value[field];
    return typeof id === 'string' && REQUEST_ID.test(id) ? id : null;
}

function parseHush(requestId: string, value: Record<string, unknown>): VoiceRequest | null {
    const stream = idOf(value, 'stream');
    return stream ? { requestId, action: 'hush', stream } : null;
}

/** A `speak` request: one line of plain text (no markup reaches the model's language tags), and its language. */
function parseSpeak(requestId: string, value: Record<string, unknown>): VoiceRequest | null {
    const raw = value['text'];
    const text = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, VOICE_TEXT_MAX_CHARS) : '';
    return text ? { requestId, action: 'speak', text, lang: value['lang'] === 'es' ? 'es' : 'en', stream: idOf(value, 'stream') } : null;
}

/** The model's float samples at `rate`, as 16-bit PCM at VOICE_SAMPLE_RATE (averaging pairs when the model runs at twice that). */
export function toVoicePcm(samples: Float32Array, rate: number): Buffer {
    const step = rate / VOICE_SAMPLE_RATE;
    const count = Math.floor(samples.length / step);
    const out = Buffer.alloc(count * 2);
    for (let index = 0; index < count; index++) {
        const start = Math.floor(index * step);
        const end = Math.max(start + 1, Math.floor((index + 1) * step));
        let sum = 0;
        for (let at = start; at < end && at < samples.length; at++) {
            sum += samples[at]!;
        }
        const value = Math.max(-1, Math.min(1, sum / (end - start)));
        out.writeInt16LE(Math.round(value * 32767), index * 2);
    }
    return out;
}

/** The PCM in room-sized pieces, base64. */
export function voicePcmChunks(pcm: Buffer): string[] {
    const chunks: string[] = [];
    for (let offset = 0; offset < pcm.length; offset += VOICE_CHUNK_BYTES) {
        chunks.push(pcm.subarray(offset, offset + VOICE_CHUNK_BYTES).toString('base64'));
    }
    return chunks.length ? chunks : [''];
}
