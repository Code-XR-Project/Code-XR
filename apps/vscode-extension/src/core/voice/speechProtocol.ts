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
/** #697: the audio recorded so far, sent while the key is held, for a live (partial) transcript. */
export const VOICE_TRANSCRIBE_PARTIAL_MESSAGE = 'voice-transcribe-partial';
export const VOICE_TRANSCRIBE_PARTIAL_RESULT_MESSAGE = 'voice-transcribe-partial-result';

export const SPEECH_SAMPLE_RATE = 16_000;
export const SPEECH_MAX_SECONDS = 30;
/** 16-bit samples. */
export const SPEECH_MAX_BYTES = SPEECH_SAMPLE_RATE * 2 * SPEECH_MAX_SECONDS;
/** Three seconds per room message: 96,000 bytes, 128,000 characters of base64. */
export const SPEECH_CHUNK_BYTES = SPEECH_SAMPLE_RATE * 2 * 3;
export const SPEECH_MAX_CHUNKS = Math.ceil(SPEECH_MAX_BYTES / SPEECH_CHUNK_BYTES);
const MAX_CHUNK_BASE64 = Math.ceil(SPEECH_CHUNK_BYTES / 3) * 4;
/** At most one partial piece a quarter of a second over the 30 s limit. */
export const SPEECH_MAX_PARTIAL_PIECES = SPEECH_MAX_SECONDS * 4;

export type SpeechLang = 'en' | 'es';

/**
 * The model, downloaded once after the person consents in the scene and kept
 * under the host's per-user storage. Whisper small, multilingual, 8-bit
 * quantized ONNX weights as transformers.js loads them (#692: Adrián chose
 * small over base on 11-Dec, for Spanish; base is removed after the download). `approxMegabytes` is
 * what the consent card states; the real byte count is reported while it
 * downloads.
 */
export interface SpeechModelSpec {
    readonly id: string;
    readonly revision: string;
    readonly dtype: string;
    readonly label: string;
    readonly approxMegabytes: number;
    readonly source: string;
    readonly files: readonly string[];
}

export const SPEECH_MODEL: SpeechModelSpec = Object.freeze({
    id: 'onnx-community/whisper-small',
    revision: 'main',
    dtype: 'q8',
    label: 'Whisper small (multilingual)',
    approxMegabytes: 250,
    source: 'huggingface.co/onnx-community/whisper-small',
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

/**
 * #1164 (Adrián 22-Dec: "en ES transcribe mal, mejora el modelo"): Whisper large-v3-turbo, 4-bit, pinned to a
 * commit. Far better Spanish than small, about five times slower on a CPU (measured on 4 cores: ~27 s against
 * ~4.5 s for a 3 s sentence), so it is offered beside small on the download card, preselected, and the person can
 * switch. Live (partial) transcripts are only made with the fast model: the accurate one could not keep up.
 */
export const ACCURATE_SPEECH_MODEL: SpeechModelSpec = Object.freeze({
    id: 'onnx-community/whisper-large-v3-turbo',
    revision: '360ebcde2559d60bb474678be3c1de9ef347d01a',
    dtype: 'q4',
    label: 'Whisper large-v3-turbo (multilingual, accurate)',
    approxMegabytes: 760,
    source: 'huggingface.co/onnx-community/whisper-large-v3-turbo',
    files: Object.freeze([
        'config.json',
        'generation_config.json',
        'preprocessor_config.json',
        'tokenizer.json',
        'tokenizer_config.json',
        'onnx/encoder_model_q4.onnx',
        'onnx/decoder_model_merged_q4.onnx',
    ]),
});

/** 'accurate' (large-v3-turbo) or 'fast' (small): the person's choice on the download card. */
export type SpeechModelKey = 'accurate' | 'fast';
export const SPEECH_MODELS: Readonly<Record<SpeechModelKey, SpeechModelSpec>> = Object.freeze({ accurate: ACCURATE_SPEECH_MODEL, fast: SPEECH_MODEL });

/** A request's model; one that names none comes from a scene built before the choice existed, which used small. */
export function speechModelKeyOf(value: unknown): SpeechModelKey {
    return value === 'accurate' ? 'accurate' : 'fast';
}

/** Models an earlier build downloaded, deleted once the current one is in place. */
export const SUPERSEDED_SPEECH_MODELS: readonly string[] = Object.freeze(['onnx-community/whisper-base']);

export function speechModelUrl(file: string, model: SpeechModelSpec = SPEECH_MODEL): string {
    return `https://huggingface.co/${model.id}/resolve/${model.revision}/${file}`;
}

/** What every status message carries about the model, for the consent card and the docs. */
export function speechModelSummary(model: SpeechModelSpec = SPEECH_MODEL): { label: string; megabytes: number; source: string } {
    return { label: model.label, megabytes: model.approxMegabytes, source: model.source };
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
    readonly model: SpeechModelKey;
}

export function parseSpeechRequest(payload: unknown): SpeechRequest | null {
    const value = record(payload);
    const requestId = value?.['requestId'];
    const action = value?.['action'];
    if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId) || (action !== 'status' && action !== 'download')) {
        return null;
    }
    return { requestId, action, model: speechModelKeyOf(value?.['model']) };
}

export interface TranscribeChunk {
    readonly requestId: string;
    readonly model: SpeechModelKey;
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
    return { requestId, model: speechModelKeyOf(value['model']), lang, index: index as number, total: total as number, pcm };
}

export interface PartialPiece {
    readonly requestId: string;
    readonly model: SpeechModelKey;
    readonly lang: SpeechLang;
    /** 0, 1, 2… in order: each piece is the audio recorded since the previous one. */
    readonly seq: number;
    readonly pcm: string;
}

/** #697: one piece of the live audio stream (at most three seconds, like a chunk). */
export function parsePartialPiece(payload: unknown): PartialPiece | null {
    const value = record(payload);
    if (!value) {
        return null;
    }
    const { requestId, lang, seq, pcm } = value;
    if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId) || (lang !== 'en' && lang !== 'es')) {
        return null;
    }
    if (!Number.isInteger(seq) || (seq as number) < 0 || (seq as number) >= SPEECH_MAX_PARTIAL_PIECES || !validPcm(pcm)) {
        return null;
    }
    return { requestId, model: speechModelKeyOf(value['model']), lang, seq: seq as number, pcm };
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
 * Downsampling to 16 kHz (the scene's audio graph runs at 44.1 or 48 kHz)
 * through a Hann-windowed sinc low-pass at 7.2 kHz, so the 8-24 kHz band of
 * the microphone does not fold back over the speech band as it did with the
 * first box filter (#692). The weights are normalised per output sample, which
 * keeps unity gain at the edges. Mirrors the scene's `downsampleTo16k`
 * operation for operation: the two must give the same samples.
 */
export function downsampleTo16k(samples: Float32Array, inputRate: number): Float32Array {
    if (!(inputRate > SPEECH_SAMPLE_RATE)) {
        return samples.slice();
    }
    const ratio = inputRate / SPEECH_SAMPLE_RATE;
    const length = Math.floor(samples.length / ratio);
    const output = new Float32Array(length);
    const cutoff = 0.45 / ratio;
    const half = Math.ceil(6 * ratio);
    for (let index = 0; index < length; index++) {
        const center = index * ratio;
        const first = Math.max(0, Math.floor(center) - half + 1);
        const last = Math.min(samples.length - 1, Math.floor(center) + half);
        let sum = 0;
        let weights = 0;
        for (let at = first; at <= last; at++) {
            const x = at - center;
            const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
            const weight = sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / (half + 1)));
            sum += (samples[at] ?? 0) * weight;
            weights += weight;
        }
        output[index] = weights !== 0 ? sum / weights : 0;
    }
    return output;
}

const FRAME_SAMPLES = SPEECH_SAMPLE_RATE / 50;
const MIN_SPEECH_RMS = 0.006;
const MIN_VOICED_SECONDS = 0.15;
const LEAD_SECONDS = 0.25;
const TAIL_SECONDS = 0.35;
const TARGET_PEAK = 0.9;
const MAX_GAIN = 12;

/**
 * #692: the push-to-talk audio as Whisper hears it best. Whisper invents text
 * over silence ("Gracias.", "Subtítulos realizados por…") and a quiet
 * microphone costs it words, so before transcribing: the silence before and
 * after the speech is cut (20 ms frames over an adaptive threshold, keeping a
 * short margin), the DC offset removed and the peak brought to 0.9 (at most
 * 12x, so room noise is never blown up into speech). Null when there is no
 * speech at all: the caller answers `empty` without running the model.
 */
export function prepareSpeechAudio(samples: Float32Array): Float32Array | null {
    const energy = frameEnergies(samples);
    const span = energy ? voicedSpan(energy, samples.length) : null;
    return span ? normalised(samples.slice(span.start, span.end)) : null;
}

/** RMS of every 20 ms frame; null when the clip is shorter than one. */
function frameEnergies(samples: Float32Array): Float64Array | null {
    const frames = Math.floor(samples.length / FRAME_SAMPLES);
    if (frames === 0) {
        return null;
    }
    const energy = new Float64Array(frames);
    for (let frame = 0; frame < frames; frame++) {
        let sum = 0;
        for (let at = frame * FRAME_SAMPLES; at < (frame + 1) * FRAME_SAMPLES; at++) {
            sum += (samples[at] ?? 0) ** 2;
        }
        energy[frame] = Math.sqrt(sum / FRAME_SAMPLES);
    }
    return energy;
}

/** The sample range from the first to the last voiced frame, with the margins; null without enough speech. */
function voicedSpan(energy: Float64Array, length: number): { start: number; end: number } | null {
    const sorted = Array.from(energy).sort((a, b) => a - b);
    const loudest = sorted[sorted.length - 1] ?? 0;
    if (loudest < MIN_SPEECH_RMS) {
        return null;
    }
    const floor = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
    // The noise floor never pushes the threshold past half the loudest frame (a clip that is all speech has no quiet 10 %).
    const threshold = Math.max(MIN_SPEECH_RMS * 0.6, Math.min(floor * 3, loudest * 0.5), loudest * 0.06);
    const voicedFrames = Array.from(energy.keys()).filter((frame) => (energy[frame] ?? 0) >= threshold);
    const firstVoiced = voicedFrames[0];
    const lastVoiced = voicedFrames[voicedFrames.length - 1];
    if (firstVoiced === undefined || lastVoiced === undefined || voicedFrames.length * FRAME_SAMPLES < MIN_VOICED_SECONDS * SPEECH_SAMPLE_RATE) {
        return null;
    }
    return {
        start: Math.max(0, firstVoiced * FRAME_SAMPLES - Math.round(LEAD_SECONDS * SPEECH_SAMPLE_RATE)),
        end: Math.min(length, (lastVoiced + 1) * FRAME_SAMPLES + Math.round(TAIL_SECONDS * SPEECH_SAMPLE_RATE)),
    };
}

/** DC offset removed and the peak brought to TARGET_PEAK (gain at most MAX_GAIN), in place. */
function normalised(span: Float32Array): Float32Array {
    let mean = 0;
    for (const value of span) {
        mean += value;
    }
    mean /= span.length || 1;
    let peak = 0;
    for (let at = 0; at < span.length; at++) {
        const value = (span[at] ?? 0) - mean;
        span[at] = value;
        peak = Math.max(peak, Math.abs(value));
    }
    const gain = peak > 0 ? Math.min(MAX_GAIN, TARGET_PEAK / peak) : 1;
    for (let at = 0; at < span.length; at++) {
        span[at] = Math.max(-1, Math.min(1, (span[at] ?? 0) * gain));
    }
    return span;
}

/** The most tokens Whisper may write for `samples` (about twelve a second), so a decoding loop stops early. */
export function maxTranscriptTokens(sampleCount: number): number {
    return Math.min(224, Math.ceil((sampleCount / SPEECH_SAMPLE_RATE) * 12) + 16);
}

// What Whisper writes over silence or noise: subtitles credits and video
// sign-offs learnt from its training data, never something said to Code-XR.
const HALLUCINATIONS: readonly RegExp[] = [
    /(?:por (?:la comunidad de )?)?\bamara\.org\b/giu,
    /subt[ií]tul(?:os|ado|ación)(?: realizad[oa]s?| hech[oa]s?)?(?: por[^.!?]{0,40})?/giu,
    /gracias por (?:ver|mirar|vernos|su atenci[oó]n|tu atenci[oó]n)(?: el v[ií]deo| este v[ií]deo)?[.!]*/giu,
    /¡?suscr[ií]bete(?: al canal)?!?/giu,
    /\b(?:thank you|thanks) (?:so much )?for watching[.!]*/giu,
    /\bplease subscribe[.!]*/giu,
    /[\u266A\u266B]+/gu,
];
// A whole transcript that is only one of these was noise, not a command.
const NOISE_ONLY = /^(?:you|thank you|thanks|gracias|muchas gracias|bye|adi[oó]s|hmm+|mm+|eh+|ah+|oh+)[.!?…]*$/iu;

/** Words 1 to 4 long repeated three or more times in a row (a greedy decoding loop) are kept once. */
function collapseRepeats(text: string): string {
    const words = text.split(' ');
    for (let size = 1; size <= 4; size++) {
        for (let at = 0; at + size * 3 <= words.length; at++) {
            const key = (from: number): string => words.slice(from, from + size).join(' ').toLowerCase().replace(/[.,!?…]+$/u, '');
            const unit = key(at);
            let repeats = 1;
            while (at + (repeats + 1) * size <= words.length && key(at + repeats * size) === unit) {
                repeats++;
            }
            if (repeats >= 3) {
                words.splice(at, (repeats - 1) * size);
            }
        }
    }
    return words.join(' ');
}

/**
 * What Whisper returned, cleaned for the command pipeline: one line, no
 * bracketed noise tags, no training-data sign-offs (#692), no decoding loops,
 * at most 300 characters.
 */
export function cleanTranscript(text: unknown): string {
    if (typeof text !== 'string') {
        return '';
    }
    let clean = text
        .replace(/[[(][^\])]{0,40}[\])]/g, ' ')
        .replace(/[\u0000-\u001f]/g, ' ');
    for (const pattern of HALLUCINATIONS) {
        clean = clean.replace(pattern, ' ');
    }
    clean = collapseRepeats(clean.replace(/\s+/g, ' ').trim())
        .replace(/^[\s.,;:…-]+/u, '')
        .replace(/\s+([.,!?])/gu, '$1')
        .trim();
    return NOISE_ONLY.test(clean) || !/[\p{L}\p{N}]/u.test(clean) ? '' : clean.slice(0, 300);
}
