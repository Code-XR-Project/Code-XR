import { SPEECH_SAMPLE_RATE, createResampler, downsampleTo16k } from './speechProtocol';
import type { DictationAudio, DictationTimers } from './dictationSession';

/**
 * #951: where dictation's audio comes from (core/voice/dictationSession.ts).
 *
 * `createMicrophoneAudio` is the page's microphone, captured the way the
 * scene captures a voice command (#687): getUserMedia, a ScriptProcessor (a
 * worklet would be a module the pages' CSP must allow), the same
 * windowed-sinc downsampling to 16 kHz as the host (speechProtocol.ts), and a
 * piece of new audio every 0.25 s for the live transcript (#697, #1175),
 * downsampled as it arrives with no edge between pieces (createResampler), so
 * the pieces joined are exactly what stop() returns. The page is
 * typed structurally, so this module stays free of the DOM library and runs
 * in the IDE's workbench, the extension's webview and the unit tests alike.
 *
 * `createRecordedAudio` plays 16 kHz samples (a WAV read with decodeWav) in
 * real time through the same interface: the acceptance test feeds a recorded
 * file to the whole pipeline where the machine has no microphone, and the
 * extension transcribes a WAV file where its webview cannot record.
 */

export const DICTATION_PIECE_SECONDS = 0.25;

interface AudioNodeLike {
    connect(target: unknown): void;
    disconnect(): void;
}

interface ProcessorLike extends AudioNodeLike {
    onaudioprocess: ((event: { inputBuffer: { getChannelData(channel: number): Float32Array } }) => void) | null;
}

interface AudioContextLike {
    readonly sampleRate: number;
    readonly destination: unknown;
    createMediaStreamSource(stream: unknown): AudioNodeLike;
    createScriptProcessor(bufferSize: number, inputs: number, outputs: number): ProcessorLike;
    resume?(): Promise<void> | void;
    close?(): Promise<void> | void;
}

interface MediaStreamLike {
    getTracks?(): Array<{ stop(): void }>;
}

/** What the microphone needs from the page (`window`). */
export interface AudioPage {
    readonly navigator?: { readonly mediaDevices?: { getUserMedia?(constraints: unknown): Promise<MediaStreamLike> } };
    readonly AudioContext?: new () => AudioContextLike;
    readonly webkitAudioContext?: new () => AudioContextLike;
}

/** Whether this page can record at all (WebKitGTK without its media stream setting has no getUserMedia). */
export function canRecordAudio(page: AudioPage): boolean {
    return typeof page.navigator?.mediaDevices?.getUserMedia === 'function' && !!(page.AudioContext ?? page.webkitAudioContext);
}

function joined(frames: readonly Float32Array[]): Float32Array {
    const out = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
    let at = 0;
    for (const frame of frames) {
        out.set(frame, at);
        at += frame.length;
    }
    return out;
}

/** Disconnects the nodes, stops the tracks and closes the context; each step may already be done. */
function stopGraph(processor: AudioNodeLike | null, source: AudioNodeLike | null, stream: MediaStreamLike | null, context: AudioContextLike | null): void {
    const quietly = (step: () => void): void => {
        try {
            step();
        } catch {
            // Already gone.
        }
    };
    quietly(() => processor?.disconnect());
    quietly(() => source?.disconnect());
    stream?.getTracks?.().forEach((track) => quietly(() => track.stop()));
    quietly(() => void context?.close?.());
}

export function createMicrophoneAudio(page: AudioPage): DictationAudio {
    let stream: MediaStreamLike | null = null;
    let context: AudioContextLike | null = null;
    let source: AudioNodeLike | null = null;
    let processor: ProcessorLike | null = null;
    let frames: Float32Array[] = [];
    let unsent = 0;

    function release(): void {
        stopGraph(processor, source, stream, context);
        context = null;
        stream = null;
        source = null;
        processor = null;
    }

    return {
        async start(onPiece) {
            frames = [];
            unsent = 0;
            const devices = page.navigator?.mediaDevices;
            const Context = page.AudioContext ?? page.webkitAudioContext;
            if (!devices?.getUserMedia || !Context) {
                throw Object.assign(new Error('this page cannot record audio'), { name: 'NotSupportedError' });
            }
            const media = await devices.getUserMedia({
                audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
            stream = media;
            const audio = new Context();
            context = audio;
            source = audio.createMediaStreamSource(media);
            processor = audio.createScriptProcessor(4096, 1, 1);
            const rate = audio.sampleRate;
            const pieces = createResampler(rate);
            let pending: Float32Array[] = [];
            processor.onaudioprocess = (event) => {
                // A block can still arrive after release while the context closes: it is not part of the recording.
                if (context !== audio) {
                    return;
                }
                const block = new Float32Array(event.inputBuffer.getChannelData(0));
                frames.push(block);
                pending.push(block);
                unsent += block.length;
                if (unsent >= DICTATION_PIECE_SECONDS * rate) {
                    const piece = pieces.push(joined(pending));
                    pending = [];
                    unsent = 0;
                    onPiece(piece);
                }
            };
            source.connect(processor);
            processor.connect(audio.destination);
            await audio.resume?.();
        },
        stop() {
            const rate = context?.sampleRate ?? 48000;
            const all = joined(frames);
            frames = [];
            release();
            return downsampleTo16k(all, rate);
        },
        abort() {
            frames = [];
            release();
        },
    };
}

/** Plays `samples` (16 kHz) as if they were being spoken: a piece every 0.25 s, stop() returns what was "heard" so far. */
export function createRecordedAudio(samples: Float32Array, timers: DictationTimers, now: () => number = Date.now): DictationAudio {
    let started = 0;
    let handle: unknown = null;
    let sentUpTo = 0;
    const heard = (): number => Math.min(samples.length, Math.floor(((now() - started) / 1000) * SPEECH_SAMPLE_RATE));
    const halt = (): void => {
        if (handle !== null) {
            timers.clear(handle);
            handle = null;
        }
    };
    return {
        async start(onPiece) {
            started = now();
            sentUpTo = 0;
            const tick = (): void => {
                const upTo = heard();
                if (upTo > sentUpTo) {
                    onPiece(samples.slice(sentUpTo, upTo));
                    sentUpTo = upTo;
                }
                handle = upTo < samples.length ? timers.set(tick, DICTATION_PIECE_SECONDS * 1000) : null;
            };
            handle = timers.set(tick, DICTATION_PIECE_SECONDS * 1000);
        },
        stop() {
            halt();
            return samples.slice(0, heard());
        },
        abort() {
            halt();
        },
    };
}

interface WavFormat {
    format: number;
    channels: number;
    rate: number;
    bits: number;
    data: { start: number; length: number } | null;
}

/** The `fmt ` and `data` chunks of a RIFF/WAVE file; null when it is not one. */
function wavChunks(bytes: Uint8Array, view: DataView): WavFormat | null {
    const tag = (at: number): string => String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);
    if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
        return null;
    }
    const found: WavFormat = { format: 0, channels: 0, rate: 0, bits: 0, data: null };
    for (let at = 12; at + 8 <= bytes.length;) {
        const id = tag(at);
        const size = view.getUint32(at + 4, true);
        const body = at + 8;
        if (id === 'fmt ' && body + 16 <= bytes.length) {
            found.format = view.getUint16(body, true);
            found.channels = view.getUint16(body + 2, true);
            found.rate = view.getUint32(body + 4, true);
            found.bits = view.getUint16(body + 14, true);
            // WAVE_FORMAT_EXTENSIBLE: the real format is the sub-format GUID's first two bytes.
            if (found.format === 0xfffe && body + 26 <= bytes.length) {
                found.format = view.getUint16(body + 24, true);
            }
        } else if (id === 'data') {
            found.data = { start: body, length: Math.min(size, bytes.length - body) };
            return found;
        }
        at = body + size + (size % 2);
    }
    return found;
}

/** One sample at byte `at`, in [-1, 1). */
function sampleAt(bytes: Uint8Array, view: DataView, at: number, bits: number, float: boolean): number {
    if (float) {
        return view.getFloat32(at, true);
    }
    switch (bits) {
        case 8:
            return ((bytes[at] ?? 128) - 128) / 128;
        case 16:
            return view.getInt16(at, true) / 32768;
        case 24: {
            const value = (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16);
            return ((value << 8) >> 8) / 8388608;
        }
        default:
            return view.getInt32(at, true) / 2147483648;
    }
}

/**
 * A RIFF/WAVE file (PCM 8/16/24/32-bit or 32-bit float, any rate, any
 * channel count) as mono samples at its own rate; null for anything else.
 */
export function decodeWav(bytes: Uint8Array): { samples: Float32Array; rate: number } | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const wav = wavChunks(bytes, view);
    const data = wav && readable(wav) ? wav.data : null;
    if (!wav || !data) {
        return null;
    }
    const float = wav.format === 3;
    const width = wav.bits / 8;
    const frames = Math.floor(data.length / (width * wav.channels));
    const samples = new Float32Array(frames);
    for (let frame = 0; frame < frames; frame++) {
        let sum = 0;
        for (let channel = 0; channel < wav.channels; channel++) {
            sum += sampleAt(bytes, view, data.start + (frame * wav.channels + channel) * width, wav.bits, float);
        }
        samples[frame] = sum / wav.channels;
    }
    return { samples, rate: wav.rate };
}

/** PCM 8/16/24/32-bit or 32-bit float, with data, channels and a rate. */
function readable(wav: WavFormat): boolean {
    const pcm = wav.format === 1 && [8, 16, 24, 32].includes(wav.bits);
    const float = wav.format === 3 && wav.bits === 32;
    return wav.data !== null && wav.channels >= 1 && wav.rate >= 1 && (pcm || float);
}
