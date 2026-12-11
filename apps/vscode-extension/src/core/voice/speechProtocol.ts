/**
 * #687: local speech-to-text for the voice command bar, the part shared by the
 * scene and every host. Where the browser has no working recognizer (the
 * Code-XR IDE's WebView2, WebKitGTK, Firefox) the scene records the
 * push-to-talk audio itself and sends it, over the collaboration room, to the
 * analysis server, which transcribes it on this machine with Whisper
 * (core/voice/localSpeech.ts). The text then goes through the same pipeline as
 * a browser transcript (grammar, local scorer, AI).
 *
 * Messages (the browser side is templates/components/codexr/voice/
 * codexrVoiceRuntime/localSpeech.js and must match):
 *
 *   voice-speech            { requestId, action: 'status' | 'download' }
 *   voice-speech-status     { requestId, state, received?, total?, detail?, model }
 *   voice-transcribe        { requestId, lang, index, total, pcm }   one chunk of the audio
 *   voice-transcribe-result { requestId, ok, text? | reason, detail? }
 *
 * The audio is 16 kHz mono 16-bit little-endian PCM, base64, at most 30
 * seconds, in chunks of at most 3 seconds so that one room message stays well
 * under the room's 256 KB limit. Pure: no I/O.
 */

export const VOICE_SPEECH_MESSAGE = 'voice-speech';
export const VOICE_SPEECH_STATUS_MESSAGE = 'voice-speech-status';
export const VOICE_TRANSCRIBE_MESSAGE = 'voice-transcribe';
export const VOICE_TRANSCRIBE_RESULT_MESSAGE = 'voice-transcribe-result';

export const SPEECH_SAMPLE_RATE = 16_000;
export const SPEECH_MAX_SECONDS = 30;
/** 16-bit samples. */
export const SPEECH_MAX_BYTES = SPEECH_SAMPLE_RATE * 2 * SPEECH_MAX_SECONDS;
/** Three seconds per room message: 96,000 bytes, 128,000 characters of base64. */
export const SPEECH_CHUNK_BYTES = SPEECH_SAMPLE_RATE * 2 * 3;
export const SPEECH_MAX_CHUNKS = Math.ceil(SPEECH_MAX_BYTES / SPEECH_CHUNK_BYTES);
const MAX_CHUNK_BASE64 = Math.ceil(SPEECH_CHUNK_BYTES / 3) * 4;

export type SpeechLang = 'en' | 'es';

/**
 * The model, downloaded once after the person consents in the scene and kept
 * under the host's per-user storage. Whisper base, multilingual, 8-bit
 * quantized ONNX weights as transformers.js loads them. `approxMegabytes` is
 * what the consent card states; the real byte count is reported while it
 * downloads.
 */
export const SPEECH_MODEL = Object.freeze({
    id: 'onnx-community/whisper-base',
    revision: 'main',
    dtype: 'q8',
    label: 'Whisper base (multilingual)',
    approxMegabytes: 80,
    source: 'huggingface.co/onnx-community/whisper-base',
    files: Object.freeze([
        'config.json',
        'generation_config.json',
        'preprocessor_config.json',
        'tokenizer.json',
        'tokenizer_config.json',
        'onnx/encoder_model_quantized.onnx',
        'onnx/decoder_model_merged_quantized.onnx',
    ]),
});

export function speechModelUrl(file: string): string {
    return `https://huggingface.co/${SPEECH_MODEL.id}/resolve/${SPEECH_MODEL.revision}/${file}`;
}

/** What every status message carries about the model, for the consent card and the docs. */
export function speechModelSummary(): { label: string; megabytes: number; source: string } {
    return { label: SPEECH_MODEL.label, megabytes: SPEECH_MODEL.approxMegabytes, source: SPEECH_MODEL.source };
}

const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function record(payload: unknown): Record<string, unknown> | null {
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
}

/** The requestId to echo in a refusal, even for a malformed message. */
export function echoRequestId(payload: unknown): string {
    const id = record(payload)?.['requestId'];
    return typeof id === 'string' ? id.slice(0, 64) : '';
}

export interface SpeechRequest {
    readonly requestId: string;
    readonly action: 'status' | 'download';
}

export function parseSpeechRequest(payload: unknown): SpeechRequest | null {
    const value = record(payload);
    const requestId = value?.['requestId'];
    const action = value?.['action'];
    if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId) || (action !== 'status' && action !== 'download')) {
        return null;
    }
    return { requestId, action };
}

export interface TranscribeChunk {
    readonly requestId: string;
    readonly lang: SpeechLang;
    readonly index: number;
    readonly total: number;
    readonly pcm: string;
}

function validIndex(index: unknown, total: unknown): boolean {
    return Number.isInteger(index) && Number.isInteger(total)
        && (total as number) >= 1 && (total as number) <= SPEECH_MAX_CHUNKS
        && (index as number) >= 0 && (index as number) < (total as number);
}

function validPcm(pcm: unknown): pcm is string {
    return typeof pcm === 'string' && pcm.length > 0 && pcm.length <= MAX_CHUNK_BASE64 && pcm.length % 4 === 0 && BASE64.test(pcm);
}

export function parseTranscribeChunk(payload: unknown): TranscribeChunk | null {
    const value = record(payload);
    if (!value) {
        return null;
    }
    const { requestId, lang, index, total, pcm } = value;
    if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId) || (lang !== 'en' && lang !== 'es')) {
        return null;
    }
    if (!validIndex(index, total) || !validPcm(pcm)) {
        return null;
    }
    return { requestId, lang, index: index as number, total: total as number, pcm };
}

/** 16-bit little-endian PCM to samples in [-1, 1). Null for an odd byte count. */
export function pcm16ToFloat32(bytes: Uint8Array): Float32Array | null {
    if (bytes.length % 2 !== 0) {
        return null;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const samples = new Float32Array(bytes.length / 2);
    for (let index = 0; index < samples.length; index++) {
        samples[index] = view.getInt16(index * 2, true) / 32768;
    }
    return samples;
}

/** Samples in [-1, 1] to 16-bit little-endian PCM (what the scene sends; used by the tests). */
export function float32ToPcm16(samples: Float32Array): Uint8Array {
    const bytes = new Uint8Array(samples.length * 2);
    const view = new DataView(bytes.buffer);
    for (let index = 0; index < samples.length; index++) {
        const clamped = Math.max(-1, Math.min(1, samples[index] ?? 0));
        view.setInt16(index * 2, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
    }
    return bytes;
}

/**
 * Box-filter downsampling to 16 kHz (the scene's audio graph runs at 44.1 or
 * 48 kHz): every output sample averages the input samples it covers, which is
 * enough of a low-pass for speech. Mirrors the scene's `downsampleTo16k`.
 */
export function downsampleTo16k(samples: Float32Array, inputRate: number): Float32Array {
    if (!(inputRate > SPEECH_SAMPLE_RATE)) {
        return samples.slice();
    }
    const ratio = inputRate / SPEECH_SAMPLE_RATE;
    const length = Math.floor(samples.length / ratio);
    const output = new Float32Array(length);
    for (let index = 0; index < length; index++) {
        const start = Math.floor(index * ratio);
        const end = Math.min(samples.length, Math.floor((index + 1) * ratio));
        let sum = 0;
        for (let at = start; at < end; at++) {
            sum += samples[at] ?? 0;
        }
        output[index] = end > start ? sum / (end - start) : 0;
    }
    return output;
}

/** What Whisper returned, cleaned for the command pipeline: one line, no bracketed noise tags, at most 300 characters. */
export function cleanTranscript(text: unknown): string {
    if (typeof text !== 'string') {
        return '';
    }
    return text
        .replace(/[[(][^\])]{0,40}[\])]/g, ' ')
        .replace(/[\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
}
