import { SPEECH_SAMPLE_RATE, cleanTranscript, joinTranscripts, prepareSpeechAudio, quietestCut } from './speechProtocol';

/**
 * #1175: the text of one press of the microphone, built while the person speaks. The audio arrives in pieces a few
 * times a second; after each one the segment being spoken (the audio since the last cut) is transcribed again and
 * the text so far is reported, so the caption follows the voice. Parakeet is an offline model, but running it again
 * on a segment of a few seconds costs a fraction of real time, and every run sees the whole segment, so a word
 * misheard at its first syllable is corrected by the next run.
 *
 * A long press is cut into segments at pauses: once the open segment passes SEGMENT_MAX_SECONDS it is split at the
 * quietest 0.3 s after its first SEGMENT_MIN_SECONDS, the part before the cut is transcribed one last time and kept,
 * and only the rest is transcribed from then on. A run therefore never costs more than one segment, however long
 * the press. Releasing the key (finish) waits for the run in flight and transcribes what came after it.
 *
 * One run at a time; pieces that land meanwhile only mark the text stale, and the next run covers them all. Pure
 * apart from the injected transcriber: no I/O.
 */

const SEGMENT_MAX_SECONDS = 10;
const SEGMENT_MIN_SECONDS = 4;
/** New audio needed before the text is worth transcribing again. */
const MIN_NEW_SECONDS = 0.3;
/** Audio needed before the first text: under a second the model guesses at half a syllable. */
const MIN_FIRST_SECONDS = 1;
/** The cut stays this far behind the newest audio, so the last word is never split. */
const CUT_MARGIN_SECONDS = 0.5;

export interface LiveTranscriptOptions {
    /** Transcribes one clip of 16 kHz samples (already in the press's language). */
    transcribe(audio: Float32Array): Promise<string>;
    /** The text so far changed. */
    onText?(text: string): void;
}

export class LiveTranscript {
    private samples = new Float32Array(SPEECH_SAMPLE_RATE * 4);
    private length = 0;
    private segmentStart = 0;
    private committed = '';
    private segmentText = '';
    private decodedTo = 0;
    private reported = '';
    private running: Promise<void> | null = null;
    private stale = false;
    private closed = false;
    private failure: unknown = null;

    constructor(private readonly options: LiveTranscriptOptions) {}

    /** Seconds recorded so far. */
    get seconds(): number {
        return this.length / SPEECH_SAMPLE_RATE;
    }

    /** The text so far (what the last run reported). */
    get text(): string {
        return this.reported;
    }

    /** One piece of audio (16 kHz); starts a run unless one is in flight. */
    push(piece: Float32Array): void {
        if (this.closed || piece.length === 0) {
            return;
        }
        this.append(piece);
        if (this.running) {
            this.stale = true;
            return;
        }
        if (this.length >= MIN_FIRST_SECONDS * SPEECH_SAMPLE_RATE && this.length - this.decodedTo >= MIN_NEW_SECONDS * SPEECH_SAMPLE_RATE) {
            this.running = this.run().finally(() => {
                this.running = null;
            });
        }
    }

    /** The key was released: the final text of the whole press ('' when nothing was said). Rejects if a run failed. */
    async finish(): Promise<string> {
        this.closed = true;
        while (this.running) {
            await this.running;
        }
        if (this.failure) {
            throw this.failure;
        }
        // The audio after the last run: transcribed again only if it holds speech. People release the key after
        // their last word, so the last run usually heard everything and the final text is ready at once.
        if (this.decodedTo < this.length && (this.decodedTo === 0 || prepareSpeechAudio(this.samples.slice(this.decodedTo, this.length)))) {
            await this.step();
        }
        return joinTranscripts(this.committed, this.segmentText);
    }

    /** The press was dropped: no further runs. */
    cancel(): void {
        this.closed = true;
    }

    private append(piece: Float32Array): void {
        if (this.length + piece.length > this.samples.length) {
            const grown = new Float32Array(Math.max(this.samples.length * 2, this.length + piece.length));
            grown.set(this.samples.subarray(0, this.length));
            this.samples = grown;
        }
        this.samples.set(piece, this.length);
        this.length += piece.length;
    }

    private async run(): Promise<void> {
        try {
            do {
                this.stale = false;
                await this.step();
            } while (this.stale && !this.closed && this.length - this.decodedTo >= MIN_NEW_SECONDS * SPEECH_SAMPLE_RATE);
        } catch (error) {
            this.failure = error;
        }
    }

    /** Transcribes the open segment up to the newest audio (cutting it first when it grew too long) and reports. */
    private async step(): Promise<void> {
        const end = this.length;
        // Several cuts when the engine fell behind: no segment, kept or open, is longer than SEGMENT_MAX_SECONDS.
        while (end - this.segmentStart > SEGMENT_MAX_SECONDS * SPEECH_SAMPLE_RATE) {
            const from = this.segmentStart + SEGMENT_MIN_SECONDS * SPEECH_SAMPLE_RATE;
            const to = Math.min(end - CUT_MARGIN_SECONDS * SPEECH_SAMPLE_RATE, this.segmentStart + SEGMENT_MAX_SECONDS * SPEECH_SAMPLE_RATE);
            const cut = quietestCut(this.samples, from, to) ?? to;
            this.committed = joinTranscripts(this.committed, await this.transcribe(this.segmentStart, cut));
            this.segmentStart = cut;
        }
        this.segmentText = await this.transcribe(this.segmentStart, end);
        this.decodedTo = end;
        const text = joinTranscripts(this.committed, this.segmentText);
        if (text && text !== this.reported) {
            this.reported = text;
            this.options.onText?.(text);
        }
    }

    private async transcribe(from: number, to: number): Promise<string> {
        // A copy: the buffer may grow (and be replaced) while the engine works on it.
        const speech = prepareSpeechAudio(this.samples.slice(from, to));
        return speech ? cleanTranscript(await this.options.transcribe(speech)) : '';
    }
}
