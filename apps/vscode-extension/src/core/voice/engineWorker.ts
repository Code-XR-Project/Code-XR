import * as os from 'os';
import * as path from 'path';
import { Worker } from 'worker_threads';

/**
 * #1164 (Brave report, 22-Dec): the speech engines (dist/speech/recognizerEngine.js, sherpa-onnx's WebAssembly build,
 * and dist/speech/voiceEngine.js, ONNX Runtime's with `proxy` off) compute on the thread that calls them. Loaded in the host's own thread it froze the analysis
 * server for the whole transcription or synthesis: no WebSocket frame, no heartbeat answered, the scene's socket
 * dropped and its answer was lost. Here every engine instance runs in a worker thread of its own, so the server
 * never waits on it; the main thread only passes the audio or the text and gets the result back.
 *
 * Same contract as the bundle's exports (createTranscriber, createSynthesizer), plus release(), which ends the worker.
 */

const WORKER_SOURCE = `
const { parentPort, workerData } = require('worker_threads');
const reason = (error) => String((error && error.message) || error).slice(0, 300);
Promise.resolve().then(() => {
    const engine = require(workerData.file);
    return workerData.kind === 'synthesizer' ? engine.createSynthesizer(workerData.options) : engine.createTranscriber(workerData.options);
}).then((instance) => {
    parentPort.on('message', (request) => {
        const run = workerData.kind === 'synthesizer' ? instance.synthesize(request.text, request.lang) : instance.transcribe(request.audio, request.lang);
        Promise.resolve(run).then(
            (result) => {
                if (workerData.kind === 'synthesizer') {
                    parentPort.postMessage({ id: request.id, audio: result.audio, sampleRate: result.sampleRate }, [result.audio.buffer]);
                } else {
                    parentPort.postMessage({ id: request.id, text: result });
                }
            },
            (error) => parentPort.postMessage({ id: request.id, error: reason(error) }),
        );
    });
    parentPort.postMessage({ ready: true });
}, (error) => parentPort.postMessage({ ready: false, error: reason(error) }));
`;

interface WorkerReply {
    readonly id?: number;
    readonly ready?: boolean;
    readonly error?: string;
    readonly text?: string;
    readonly audio?: Float32Array;
    readonly sampleRate?: number;
}

/** Up to eight engine threads, leaving one core to the editor, the server and the scene (#1164: was four). */
export function defaultEngineThreads(cpuCount: number = os.cpus().length): number {
    return Math.max(1, Math.min(8, (cpuCount || 2) - 1));
}

class EngineWorker {
    private readonly worker: Worker;
    private readonly pending = new Map<number, { resolve: (reply: WorkerReply) => void; reject: (error: Error) => void }>();
    private nextId = 1;
    private failure: Error | null = null;
    readonly ready: Promise<void>;

    constructor(file: string, kind: 'transcriber' | 'synthesizer', options: Record<string, unknown>) {
        this.worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { file: path.resolve(file), kind, options } });
        // The host may exit while an idle engine is loaded.
        this.worker.unref();
        this.ready = new Promise<void>((resolve, reject) => {
            this.worker.on('message', (reply: WorkerReply) => {
                if (reply.ready === true) {
                    resolve();
                } else if (reply.ready === false) {
                    reject(new Error(reply.error ?? 'the speech engine did not load'));
                } else if (typeof reply.id === 'number') {
                    const waiting = this.pending.get(reply.id);
                    this.pending.delete(reply.id);
                    if (reply.error !== undefined) {
                        waiting?.reject(new Error(reply.error));
                    } else {
                        waiting?.resolve(reply);
                    }
                }
            });
            const fail = (error: Error): void => {
                this.failure = error;
                reject(error);
                for (const waiting of this.pending.values()) {
                    waiting.reject(error);
                }
                this.pending.clear();
            };
            this.worker.on('error', fail);
            this.worker.on('exit', (code) => fail(new Error(`the speech engine stopped (exit code ${code})`)));
        });
        // Unhandled when nobody awaits it yet: the failure is reported to the next request instead.
        this.ready.catch(() => undefined);
    }

    request(message: Record<string, unknown>, transfer: ArrayBuffer[] = []): Promise<WorkerReply> {
        if (this.failure) {
            return Promise.reject(this.failure);
        }
        const id = this.nextId++;
        return new Promise<WorkerReply>((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.worker.postMessage({ ...message, id }, transfer);
        });
    }

    async release(): Promise<void> {
        await this.worker.terminate();
    }
}

export interface WorkerTranscriber {
    transcribe(audio: Float32Array, lang: string): Promise<string>;
    release(): Promise<void>;
}

export interface WorkerSynthesizer {
    synthesize(text: string, lang: string): Promise<{ audio: Float32Array; sampleRate: number }>;
    release(): Promise<void>;
}

/** The engine bundle at `file`, each instance in its own worker thread. */
export function loadEngineInWorker(file: string): {
    createTranscriber(options: { modelDir: string }): Promise<WorkerTranscriber>;
    createSynthesizer(options: { modelRoot: string; modelId: string; threads: number; voiceFile: string; steps: number; speed: number }): Promise<WorkerSynthesizer>;
} {
    return {
        async createTranscriber(options) {
            const worker = new EngineWorker(file, 'transcriber', { ...options });
            await worker.ready;
            return {
                async transcribe(audio: Float32Array, lang: string): Promise<string> {
                    // A copy is transferred: the caller keeps its own samples.
                    const copy = audio.slice();
                    const reply = await worker.request({ audio: copy, lang }, [copy.buffer as ArrayBuffer]);
                    return typeof reply.text === 'string' ? reply.text : '';
                },
                release: () => worker.release(),
            };
        },
        async createSynthesizer(options) {
            const worker = new EngineWorker(file, 'synthesizer', { ...options });
            await worker.ready;
            return {
                async synthesize(text: string, lang: string) {
                    const reply = await worker.request({ text, lang });
                    return { audio: reply.audio ?? new Float32Array(0), sampleRate: reply.sampleRate ?? 0 };
                },
                release: () => worker.release(),
            };
        },
    };
}
