/**
 * #687, rewritten for #1175 (Adrián, 22-Dec: one model, the best, the same in every browser, the text seen while
 * speaking): local speech-to-text for the scene's microphone and for dictation, the part shared by the scene and
 * every host. The browser only records: while the key is held it sends the audio, a few times a second, to the
 * analysis server on this machine, which transcribes it there (core/voice/localSpeech.ts, liveTranscript.ts) and
 * answers the text so far after each piece, then the final text once the key is released. No browser's own
 * recognizer is used anywhere, so Chrome, Edge, Brave, Firefox, Safari and the IDE's webviews behave the same.
 *
 * Messages (the browser side is templates/components/codexr/voice/codexrVoiceRuntime/localSpeech.js, and
 * dictationSession.ts for dictation; they must match):
 *
 *   voice-speech        { requestId, action: 'status' | 'download' }
 *   voice-speech-status { requestId, state, received?, total?, detail?, model }
 *   voice-stream        { requestId, lang, seq, pcm, end? }       one piece of the audio being recorded
 *   voice-stream-text   { requestId, text, final, ok?, reason?, detail? }
 *
 * The audio is 16 kHz mono 16-bit little-endian PCM, base64, each piece at most 3 seconds (a room message stays far
 * under the room's 256 KB limit), at most SPEECH_MAX_SECONDS in all. The piece with `end: true` (its pcm may be
 * empty) closes the recording; the host then answers one `final: true` message. Pure: no I/O.
 */

export const VOICE_SPEECH_MESSAGE = 'voice-speech';
export const VOICE_SPEECH_STATUS_MESSAGE = 'voice-speech-status';
export const VOICE_STREAM_MESSAGE = 'voice-stream';
export const VOICE_STREAM_TEXT_MESSAGE = 'voice-stream-text';

export const SPEECH_SAMPLE_RATE = 16_000;
/** #1175: the text is built while the person speaks, so a press may be long: two minutes. */
export const SPEECH_MAX_SECONDS = 120;
/** 16-bit samples. */
export const SPEECH_MAX_BYTES = SPEECH_SAMPLE_RATE * 2 * SPEECH_MAX_SECONDS;
/** At most three seconds per piece: 96,000 bytes, 128,000 characters of base64. */
export const SPEECH_PIECE_MAX_BYTES = SPEECH_SAMPLE_RATE * 2 * 3;
const MAX_PIECE_BASE64 = Math.ceil(SPEECH_PIECE_MAX_BYTES / 3) * 4;
/** Pieces are sent every 0.25 s or so; twenty a second over the limit leaves room for a jittery timer. */
export const SPEECH_MAX_PIECES = SPEECH_MAX_SECONDS * 20;

export type SpeechLang = 'en' | 'es';

export interface SpeechModelFile {
    readonly name: string;
    readonly bytes: number;
    /** Checked after the download: a truncated or altered file is never loaded. */
    readonly sha256: string;
}

/**
 * The one model, downloaded once after the person consents and kept under the host's per-user storage.
 * `approxMegabytes` is what the consent card states.
 */
export interface SpeechModelSpec {
    readonly id: string;
    readonly revision: string;
    readonly label: string;
    readonly approxMegabytes: number;
    readonly source: string;
    readonly licence: string;
    readonly files: readonly SpeechModelFile[];
}

/**
 * #1175: NVIDIA Parakeet TDT 0.6B v3 (25 European languages, punctuated), 8-bit, as sherpa-onnx runs it, pinned to
 * a commit. Chosen on 22-Dec by measuring the same Spanish and English sentences with five candidates: it was the
 * only one exact in both languages (Nemotron 3.5 streaming and Moonshine streaming mangled Spanish, Whisper small
 * and large-v3-turbo were exact but far too slow to show text while speaking). The same model is the best for
 * Spanish and for English, so one download covers both and there is nothing to choose.
 */
export const SPEECH_MODEL: SpeechModelSpec = Object.freeze({
    id: 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
    revision: '47ae16ffe8296c615b38407145d645adf5f9e8c0',
    label: 'NVIDIA Parakeet TDT 0.6B v3 (Spanish and English)',
    approxMegabytes: 672,
    source: 'huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
    licence: 'CC-BY-4.0',
    files: Object.freeze([
        Object.freeze({ name: 'tokens.txt', bytes: 93_939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' }),
        Object.freeze({ name: 'decoder.int8.onnx', bytes: 11_845_274, sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5' }),
        Object.freeze({ name: 'joiner.int8.onnx', bytes: 6_355_277, sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98' }),
        Object.freeze({ name: 'encoder.int8.onnx', bytes: 653_312_901, sha256: '269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8' }),
    ]),
});

/** Models earlier builds downloaded (the Whisper ones), deleted once the current one is in place. */
export const SUPERSEDED_SPEECH_MODELS: readonly string[] = Object.freeze([
    'onnx-community/whisper-base',
    'onnx-community/whisper-small',
    'onnx-community/whisper-large-v3-turbo',
]);

export function speechModelUrl(file: string, model: SpeechModelSpec = SPEECH_MODEL): string {
    return `https://huggingface.co/${model.id}/resolve/${model.revision}/${file}`;
}

/** What every status message carries about the model, for the consent card and the docs. */
export function speechModelSummary(model: SpeechModelSpec = SPEECH_MODEL): { label: string; megabytes: number; source: string; licence: string } {
    return { label: model.label, megabytes: model.approxMegabytes, source: model.source, licence: model.licence };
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

export interface StreamPiece {
    readonly requestId: string;
    readonly lang: SpeechLang;
    /** 0, 1, 2… in order: each piece is the audio recorded since the previous one. */
    readonly seq: number;
    readonly pcm: string;
    /** The key was released: this is the last piece (its pcm may be empty). */
    readonly end: boolean;
}

function validPcm(pcm: unknown, end: boolean): pcm is string {
    if (pcm === '' && end) {
        return true;
    }
    return typeof pcm === 'string' && pcm.length > 0 && pcm.length <= MAX_PIECE_BASE64 && pcm.length % 4 === 0 && BASE64.test(pcm);
}

/** #1175: one piece of the audio being recorded, or null when malformed. */
export function parseStreamPiece(payload: unknown): StreamPiece | null {
    const value = record(payload);
    if (!value) {
        return null;
    }
    const { requestId, lang, seq, pcm } = value;
    const end = value['end'] === true;
    if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId) || (lang !== 'en' && lang !== 'es')) {
        return null;
    }
    if (!Number.isInteger(seq) || (seq as number) < 0 || (seq as number) >= SPEECH_MAX_PIECES || !validPcm(pcm, end)) {
        return null;
    }
    return { requestId, lang, seq: seq as number, pcm, end };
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

/** A downsampler fed piece by piece (#1175): the pieces it returns, joined, are downsampleTo16k of the whole clip. */
export interface Resampler {
    /** The 16 kHz samples ready after `samples`; `last` flushes the end of the clip. */
    push(samples: Float32Array, last?: boolean): Float32Array;
}

/**
 * #1175: downsampleTo16k for audio that arrives in pieces (dictation sends a piece every 0.25 s). Each output
 * sample waits until the input under its whole filter window has arrived, so no piece has an edge: the same
 * operations as downsampleTo16k, in the same order, and the scene's `createResampler` mirrors this one.
 */
export function createResampler(inputRate: number): Resampler {
    if (!(inputRate > SPEECH_SAMPLE_RATE)) {
        return { push: (samples) => samples.slice() };
    }
    const ratio = inputRate / SPEECH_SAMPLE_RATE;
    const cutoff = 0.45 / ratio;
    const half = Math.ceil(6 * ratio);
    let buffer = new Float32Array(0);
    let bufferStart = 0;
    let next = 0;
    return {
        push(samples, last = false) {
            const joined = new Float32Array(buffer.length + samples.length);
            joined.set(buffer, 0);
            joined.set(samples, buffer.length);
            buffer = joined;
            const total = bufferStart + buffer.length;
            const end = Math.floor(total / ratio);
            const out: number[] = [];
            for (; next < end; next++) {
                const center = next * ratio;
                let lastAt = Math.floor(center) + half;
                if (!last && lastAt > total - 1) {
                    break;
                }
                const first = Math.max(0, Math.floor(center) - half + 1);
                lastAt = Math.min(total - 1, lastAt);
                let sum = 0;
                let weights = 0;
                for (let at = first; at <= lastAt; at++) {
                    const x = at - center;
                    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
                    const weight = sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / (half + 1)));
                    sum += (buffer[at - bufferStart] ?? 0) * weight;
                    weights += weight;
                }
                out.push(weights !== 0 ? sum / weights : 0);
            }
            const keepFrom = Math.max(bufferStart, Math.floor(next * ratio) - half + 1);
            buffer = buffer.slice(keepFrom - bufferStart);
            bufferStart = keepFrom;
            return Float32Array.from(out);
        },
    };
}

const FRAME_SAMPLES = SPEECH_SAMPLE_RATE / 50;
const MIN_SPEECH_RMS = 0.006;
const MIN_VOICED_SECONDS = 0.15;
const LEAD_SECONDS = 0.25;
const TAIL_SECONDS = 0.35;
const TARGET_PEAK = 0.9;
const MAX_GAIN = 12;

/**
 * #692: the push-to-talk audio as the model hears it best. A model may invent
 * words over silence and a quiet microphone costs it words, so before
 * transcribing: the silence before and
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

const PAUSE_WINDOW_FRAMES = 15;

/**
 * #1175: where to cut a long recording into two segments: the middle of the quietest 0.3 s between `from` and `to`
 * (sample indexes), so the cut falls in a pause between words and no word is split. Null when the range is shorter
 * than one window.
 */
export function quietestCut(samples: Float32Array, from: number, to: number): number | null {
    const energy = frameEnergies(samples.subarray(from, to));
    if (!energy || energy.length < PAUSE_WINDOW_FRAMES) {
        return null;
    }
    let sum = 0;
    for (let frame = 0; frame < PAUSE_WINDOW_FRAMES; frame++) {
        sum += energy[frame] ?? 0;
    }
    let best = sum;
    let bestStart = 0;
    for (let frame = PAUSE_WINDOW_FRAMES; frame < energy.length; frame++) {
        sum += (energy[frame] ?? 0) - (energy[frame - PAUSE_WINDOW_FRAMES] ?? 0);
        if (sum < best) {
            best = sum;
            bestStart = frame - PAUSE_WINDOW_FRAMES + 1;
        }
    }
    return from + (bestStart + Math.floor(PAUSE_WINDOW_FRAMES / 2)) * FRAME_SAMPLES;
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

/** Bracketed tags and fillers the model may write over a breath or a cough: never something said to the chat. */
const NOISE_ONLY = /^(?:hmm+|mm+|eh+|ah+|oh+|uh+|um+)[.!?…]*$/iu;

/** Words 1 to 4 long repeated three or more times in a row (a decoding loop) are kept once. */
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
 * What the model returned, cleaned for the chat: one line, no bracketed noise tags, no decoding loops, no lone
 * filler, at most 2,000 characters (a two-minute press).
 */
export function cleanTranscript(text: unknown): string {
    if (typeof text !== 'string') {
        return '';
    }
    const clean = collapseRepeats(text
        .replace(/[[(][^\])]{0,40}[\])]/g, ' ')
        .replace(/[\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim())
        .replace(/^[\s.,;:…-]+/u, '')
        .replace(/\s+([.,!?])/gu, '$1')
        .trim();
    return NOISE_ONLY.test(clean) || !/[\p{L}\p{N}]/u.test(clean) ? '' : clean.slice(0, 2000);
}

/** Two pieces of text joined with one space (the model starts each segment with a capital and ends it with a stop). */
export function joinTranscripts(first: string, second: string): string {
    return [first.trim(), second.trim()].filter(Boolean).join(' ');
}
