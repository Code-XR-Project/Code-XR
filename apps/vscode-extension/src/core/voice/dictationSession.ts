import {
    SPEECH_MAX_SECONDS,
    SPEECH_SAMPLE_RATE,
    VOICE_SPEECH_MESSAGE,
    VOICE_SPEECH_STATUS_MESSAGE,
    VOICE_STREAM_MESSAGE,
    VOICE_STREAM_TEXT_MESSAGE,
    type SpeechLang,
} from './speechProtocol';
import { pcmPieces } from './dictationText';

/**
 * #951: dictation into a text field (the Code-XR IDE's chat composer, the VS
 * Code extension's "Dictate Prompt"), with the same local speech model the
 * scene's microphone uses (#687, #1175). This is the client side, shared by
 * both hosts and free of DOM and Node: it records through a `DictationAudio`,
 * speaks the scene's own speech protocol (speechProtocol.ts) over a
 * `DictationTransport`, and the host answers with the room handlers
 * themselves (core/server/analysis/dictationHost.ts hands each message to
 * voiceSpeechBridge.ts), so the model, its consent, its storage, the audio
 * preparation and the transcript cleaning are the scene's, never a copy.
 *
 * The session:
 * - `start()` asks the model's status (which also warms the engine). Ready:
 *   it records; absent or failed: it stops at `needs-model` (the caller shows
 *   the consent card with the size and the source); `acceptDownload()` then
 *   downloads, with progress.
 * - While it records, every piece of new audio goes to the host (#1175:
 *   `voice-stream`), which answers the words so far: `partial` follows them.
 * - `stop()` sends the audio not sent yet as the last piece; the final text
 *   goes to `onText`, which inserts it (insertDictatedText for a plain text field).
 * - `discard()` (Esc) drops the recording, or a transcription still running:
 *   nothing is inserted and a late answer is ignored.
 * Nothing is stored: the audio lives in memory until it is sent.
 */

/** One message either way: `{ type, payload }`, the room's own shape. */
export interface DictationMessage {
    readonly type: string;
    readonly payload: Record<string, unknown>;
}

export interface DictationTransport {
    send(message: DictationMessage): void;
    /** Messages from the host; returns the function that unsubscribes. */
    onMessage(listener: (message: DictationMessage) => void): () => void;
}

/** The microphone (core/voice/dictationCapture.ts), or recorded audio in a test. */
export interface DictationAudio {
    /** Starts recording; `onPiece` gets the 16 kHz audio recorded since the previous piece. Rejects with the browser's error. */
    start(onPiece: (samples: Float32Array) => void): Promise<void>;
    /** Stops and returns everything recorded, at 16 kHz. */
    stop(): Float32Array;
    abort(): void;
}

export interface DictationTimers {
    set(callback: () => void, ms: number): unknown;
    clear(handle: unknown): void;
}

export type DictationPhase = 'idle' | 'checking' | 'needs-model' | 'downloading' | 'recording' | 'transcribing';

/** Why the last attempt ended without text (null after a success or a discard). */
export type DictationProblem =
    | 'unavailable'
    | 'no-connection'
    | 'not-allowed'
    | 'no-microphone'
    | 'no-capture'
    | 'no-speech'
    | 'too-long'
    | 'busy'
    | 'timeout'
    | 'download-failed'
    | 'failed';

export interface DictationModelInfo {
    readonly label: string;
    readonly megabytes: number;
    readonly source: string;
}

export interface DictationSnapshot {
    readonly phase: DictationPhase;
    /** The words heard so far while recording; empty otherwise. */
    readonly partial: string;
    readonly problem: DictationProblem | null;
    readonly detail: string;
    /** What the consent card states (from the host's status). */
    readonly model: DictationModelInfo | null;
    /** Bytes received and expected while the model downloads. */
    readonly download: { readonly received: number; readonly total: number } | null;
    /** The model was just downloaded: the next start records at once. */
    readonly modelJustReady: boolean;
}

export interface DictationSessionOptions {
    readonly transport: DictationTransport;
    readonly audio: DictationAudio;
    /** Asked at each start: the IDE's language or the dictation setting (dictationLanguage below). */
    lang(): SpeechLang;
    onChange(snapshot: DictationSnapshot): void;
    /** The final, cleaned text: insert it. */
    onText(text: string): void;
    readonly timers?: DictationTimers;
    readonly newId?: (prefix: string) => string;
}

export interface DictationSession {
    readonly snapshot: DictationSnapshot;
    /** The microphone button and the shortcut: start when idle, stop while recording. */
    toggle(): void;
    start(): void;
    stop(): void;
    /** Esc: drops what is being recorded or transcribed, or closes the consent card. */
    discard(): void;
    acceptDownload(): void;
    dispose(): void;
}

export const DICTATION_STATUS_TIMEOUT_MS = 8000;
export const DICTATION_RESULT_TIMEOUT_MS = 45000;
/** Shorter than this is a slip of the finger, not dictation (the scene's LOCAL_MIN_SECONDS). */
export const DICTATION_MIN_SECONDS = 0.3;

const IDLE: DictationSnapshot = Object.freeze({
    phase: 'idle', partial: '', problem: null, detail: '', model: null, download: null, modelJustReady: false,
});

const defaultTimers: DictationTimers = {
    set: (callback, ms) => setTimeout(callback, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

let sequence = 0;
function defaultId(prefix: string): string {
    sequence += 1;
    return `${prefix}-${sequence}-${Date.now().toString(36)}`;
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function modelInfo(value: unknown): DictationModelInfo | null {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const { label, megabytes, source } = value as Record<string, unknown>;
    return typeof label === 'string' && typeof megabytes === 'number' && typeof source === 'string' ? { label, megabytes, source } : null;
}

function captureProblem(error: unknown): DictationProblem {
    const name = error && typeof error === 'object' ? String((error as { name?: unknown }).name ?? '') : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
        return 'not-allowed';
    }
    return name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no-microphone' : 'no-capture';
}

const STATUS_PROBLEMS: Readonly<Record<string, DictationProblem>> = {
    unavailable: 'unavailable',
    refused: 'failed',
};

const RESULT_PROBLEMS: Readonly<Record<string, DictationProblem>> = {
    empty: 'no-speech',
    'too-long': 'too-long',
    busy: 'busy',
    unavailable: 'unavailable',
    refused: 'failed',
};

class Session implements DictationSession {
    private state: DictationSnapshot = IDLE;
    private readonly timers: DictationTimers;
    private readonly newId: (prefix: string) => string;
    private readonly off: () => void;
    /** The request the next host answer must carry; anything else is stale. */
    private statusId = '';
    /** #1175: the press being recorded and transcribed: its pieces, partial texts and final text carry this id. */
    private liveId = '';
    private liveSeq = 0;
    private liveLang: SpeechLang = 'en';
    private sentSamples = 0;
    private resultId = '';
    private timer: unknown = null;
    private limitTimer: unknown = null;
    private disposed = false;

    constructor(private readonly options: DictationSessionOptions) {
        this.timers = options.timers ?? defaultTimers;
        this.newId = options.newId ?? defaultId;
        this.off = options.transport.onMessage((message) => this.receive(message));
    }

    get snapshot(): DictationSnapshot {
        return this.state;
    }

    toggle(): void {
        if (this.state.phase === 'recording') {
            this.stop();
        } else if (this.state.phase === 'idle') {
            this.start();
        }
    }

    start(): void {
        if (this.disposed || (this.state.phase !== 'idle' && this.state.phase !== 'needs-model')) {
            return;
        }
        this.statusId = this.newId('ds');
        this.set({ ...IDLE, phase: 'checking', model: this.state.model });
        this.arm(DICTATION_STATUS_TIMEOUT_MS, () => this.fail('no-connection'));
        this.options.transport.send({ type: VOICE_SPEECH_MESSAGE, payload: { requestId: this.statusId, action: 'status' } });
    }

    acceptDownload(): void {
        if (this.state.phase !== 'needs-model') {
            return;
        }
        this.statusId = this.newId('dd');
        this.set({ ...this.state, phase: 'downloading', problem: null, detail: '', download: { received: 0, total: (this.state.model?.megabytes ?? 0) * 1_000_000 } });
        this.options.transport.send({ type: VOICE_SPEECH_MESSAGE, payload: { requestId: this.statusId, action: 'download' } });
    }

    stop(): void {
        if (this.state.phase !== 'recording') {
            return;
        }
        this.clearLimit();
        const liveId = this.liveId;
        this.liveId = '';
        let samples: Float32Array;
        try {
            samples = this.options.audio.stop();
        } catch (error) {
            this.endUnanswered(liveId);
            this.fail('no-capture', String(error));
            return;
        }
        if (samples.length < DICTATION_MIN_SECONDS * SPEECH_SAMPLE_RATE) {
            this.endUnanswered(liveId);
            this.fail('no-speech');
            return;
        }
        // The audio recorded after the last piece, then the end of the press: the host answers the final text.
        this.resultId = liveId;
        this.set({ ...this.state, phase: 'transcribing' });
        this.arm(DICTATION_RESULT_TIMEOUT_MS, () => this.fail('timeout'));
        const rest = samples.subarray(Math.min(this.sentSamples, samples.length), SPEECH_MAX_SECONDS * SPEECH_SAMPLE_RATE);
        const pieces = rest.length ? pcmPieces(rest) : [''];
        pieces.forEach((pcm, index) => this.sendPiece(this.resultId, pcm, index === pieces.length - 1));
    }

    /** A press dropped after some of it was sent: its end lets the host stop transcribing it (the answer is ignored). */
    private endUnanswered(requestId: string): void {
        if (requestId && this.liveSeq > 0) {
            this.sendPiece(requestId, '', true);
        }
    }

    private sendPiece(requestId: string, pcm: string, end: boolean): void {
        const seq = this.liveSeq;
        this.liveSeq += 1;
        this.options.transport.send({ type: VOICE_STREAM_MESSAGE, payload: { requestId, lang: this.liveLang, seq, pcm, ...(end ? { end: true } : {}) } });
    }

    discard(): void {
        const phase = this.state.phase;
        if (phase === 'recording') {
            this.options.audio.abort();
        }
        if (phase === 'idle' || phase === 'downloading') {
            // A download keeps going (its card still shows progress): Esc only leaves the field.
            return;
        }
        this.reset(IDLE);
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        if (this.state.phase === 'recording') {
            this.options.audio.abort();
        }
        this.disposed = true;
        this.clearTimers();
        this.off();
    }

    private receive(message: DictationMessage): void {
        const payload = message && typeof message.payload === 'object' && message.payload !== null ? message.payload : {};
        const requestId = text(payload['requestId']);
        const route = this.routes[message?.type ?? ''];
        if (!this.disposed && route && requestId && requestId === route.expected()) {
            route.handle(payload);
        }
    }

    /** Which request each host answer must carry, and who takes it. */
    private readonly routes: Readonly<Record<string, { expected(): string; handle(payload: Record<string, unknown>): void }>> = {
        [VOICE_SPEECH_STATUS_MESSAGE]: { expected: () => this.statusId, handle: (payload) => this.onStatus(payload) },
        [VOICE_STREAM_TEXT_MESSAGE]: { expected: () => this.liveId || this.resultId, handle: (payload) => this.onStreamText(payload) },
    };

    private onStreamText(payload: Record<string, unknown>): void {
        if (payload['final'] === true) {
            this.onResult(payload);
        } else {
            this.onPartial(text(payload['text']).trim());
        }
    }

    private onPartial(words: string): void {
        if (this.state.phase === 'recording' && words && words !== this.state.partial) {
            this.set({ ...this.state, partial: words });
        }
    }

    private onStatus(payload: Record<string, unknown>): void {
        if (this.state.phase === 'downloading') {
            this.onDownloadStatus(payload);
        } else if (this.state.phase === 'checking') {
            this.onCheckStatus(payload);
        }
    }

    private onDownloadStatus(payload: Record<string, unknown>): void {
        const state = text(payload['state']);
        const model = modelInfo(payload['model']) ?? this.state.model;
        if (state === 'downloading') {
            const received = Number(payload['received']) || 0;
            const total = Number(payload['total']) || this.state.download?.total || 0;
            this.set({ ...this.state, model, download: { received, total } });
        } else if (state === 'ready') {
            this.reset({ ...IDLE, model, modelJustReady: true });
        } else {
            this.reset({ ...IDLE, phase: 'needs-model', model, problem: 'download-failed', detail: text(payload['detail']) });
        }
    }

    private onCheckStatus(payload: Record<string, unknown>): void {
        const state = text(payload['state']);
        const model = modelInfo(payload['model']) ?? this.state.model;
        this.statusId = '';
        this.clearTimer();
        if (state === 'ready') {
            this.record(model);
        } else if (state === 'absent' || state === 'failed' || state === 'downloading') {
            // `downloading`: another surface (the scene) is downloading it; accepting joins that download (the host runs one).
            this.set({ ...IDLE, phase: 'needs-model', model, problem: state === 'failed' ? 'download-failed' : null, detail: text(payload['detail']) });
        } else {
            this.fail(STATUS_PROBLEMS[state] ?? 'no-connection', text(payload['detail']));
        }
    }

    private record(model: DictationModelInfo | null): void {
        this.liveId = this.newId('dp');
        this.liveSeq = 0;
        this.sentSamples = 0;
        this.liveLang = this.options.lang();
        const liveId = this.liveId;
        this.set({ ...IDLE, phase: 'recording', model });
        this.options.audio.start((samples) => {
            if (this.liveId !== liveId || this.state.phase !== 'recording' || samples.length === 0) {
                return;
            }
            // Within the two-minute limit; a long piece (a stalled audio thread) goes as several, so none is lost.
            const room = SPEECH_MAX_SECONDS * SPEECH_SAMPLE_RATE - this.sentSamples;
            const piece = samples.subarray(0, Math.max(0, room));
            if (piece.length === 0) {
                return;
            }
            this.sentSamples += piece.length;
            pcmPieces(piece).forEach((pcm) => this.sendPiece(liveId, pcm, false));
        }).then(() => {
            if (this.liveId !== liveId || this.state.phase !== 'recording') {
                this.options.audio.abort();
                return;
            }
            this.limitTimer = this.timers.set(() => {
                this.limitTimer = null;
                this.stop();
            }, SPEECH_MAX_SECONDS * 1000);
        }, (error: unknown) => {
            if (this.liveId === liveId && this.state.phase === 'recording') {
                this.fail(captureProblem(error), error instanceof Error ? error.message : String(error));
            }
        });
    }

    private onResult(payload: Record<string, unknown>): void {
        if (this.state.phase !== 'transcribing') {
            return;
        }
        this.resultId = '';
        this.clearTimer();
        const words = text(payload['text']).trim();
        if (payload['ok'] === true && words) {
            this.reset({ ...IDLE, model: this.state.model });
            this.options.onText(words);
            return;
        }
        const reason = text(payload['reason']);
        if (reason === 'model-missing') {
            this.reset({ ...IDLE, phase: 'needs-model', model: this.state.model });
            return;
        }
        this.fail(RESULT_PROBLEMS[reason] ?? 'failed', text(payload['detail']));
    }

    private fail(problem: DictationProblem, detail = ''): void {
        if (this.state.phase === 'recording') {
            this.options.audio.abort();
        }
        this.reset({ ...IDLE, model: this.state.model, problem, detail: detail.slice(0, 200) });
    }

    private reset(next: DictationSnapshot): void {
        this.statusId = '';
        this.liveId = '';
        this.resultId = '';
        this.clearTimers();
        this.set(next);
    }

    private set(next: DictationSnapshot): void {
        this.state = Object.freeze(next);
        if (!this.disposed) {
            this.options.onChange(this.state);
        }
    }

    private arm(ms: number, onTimeout: () => void): void {
        this.clearTimer();
        this.timer = this.timers.set(() => {
            this.timer = null;
            onTimeout();
        }, ms);
    }

    private clearTimer(): void {
        if (this.timer !== null) {
            this.timers.clear(this.timer);
            this.timer = null;
        }
    }

    private clearLimit(): void {
        if (this.limitTimer !== null) {
            this.timers.clear(this.limitTimer);
            this.limitTimer = null;
        }
    }

    private clearTimers(): void {
        this.clearTimer();
        this.clearLimit();
    }
}

export function createDictationSession(options: DictationSessionOptions): DictationSession {
    return new Session(options);
}
