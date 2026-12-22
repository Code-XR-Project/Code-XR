import * as fs from 'fs';
import * as os from 'os';
import { createRequire } from 'module';
import * as path from 'path';
import { SPEECH_MODEL, SUPERSEDED_SPEECH_MODELS, speechModelSummary, speechModelUrl, type SpeechLang } from './speechProtocol';

/**
 * #687: the host side of local speech-to-text, shared by the VS Code
 * extension and the Code-XR IDE's sidecar. It keeps the Whisper model under
 * the host's per-user storage, downloads it only when asked (the scene asks
 * only after the person accepted its consent card, which states the size and
 * the source) and transcribes with the speech engine shipped beside the core.
 *
 * The engine (core/voice/whisperEngine.ts: transformers.js on ONNX Runtime's
 * WebAssembly build, no native code) is its own bundle, `dist/speech/
 * whisperEngine.js` with its .wasm, loaded here only on the first
 * transcription: it is never part of the extension's or the sidecar's main
 * bundle, and a host without it reports `unavailable`.
 *
 * After the download nothing goes over the network: the engine runs with
 * remote models off. Audio stays in memory: nothing here writes it anywhere.
 */

export type SpeechModelState = 'absent' | 'downloading' | 'ready' | 'failed' | 'unavailable';

export interface SpeechStatus {
    readonly state: SpeechModelState;
    readonly received?: number;
    readonly total?: number;
    readonly detail?: string;
    readonly model: { readonly label: string; readonly megabytes: number; readonly source: string };
}

export interface SpeechTranscriber {
    transcribe(audio: Float32Array, lang: SpeechLang): Promise<string>;
}

/** What dist/speech/whisperEngine.js exports. */
export interface SpeechEngineModule {
    createTranscriber(options: { modelRoot: string; modelId: string; dtype: string; threads: number }): Promise<SpeechTranscriber>;
}

export interface LocalSpeechOptions {
    /** Folder holding whisperEngine.js and its .wasm (`<installRoot>/dist/speech`). */
    readonly engineDir: string;
    /** Folder the models are kept in (`<globalStorage>/speech-models`). */
    readonly modelRoot: string;
    readonly fetchImpl?: typeof fetch;
    readonly loadEngine?: (file: string) => SpeechEngineModule;
    readonly threads?: number;
}

export interface LocalSpeechService {
    status(): SpeechStatus;
    /** Downloads the model (single flight); `onProgress` gets each status while it runs. */
    download(onProgress?: (status: SpeechStatus) => void): Promise<SpeechStatus>;
    transcribe(audio: Float32Array, lang: SpeechLang): Promise<string>;
    /**
     * #692: loads the engine and runs it once on a second of silence, in the
     * background, so the first real transcription does not pay the model load
     * and the WebAssembly warm-up. Called when the scene asks for the status
     * (the press of the microphone) and after a download; a no-op once warm or
     * while the model is not ready.
     */
    warm(): void;
}

export const SPEECH_ENGINE_FILE = 'whisperEngine.js';
const COMPLETE_MARKER = '.complete.json';
const PROGRESS_EVERY_MS = 250;

export function speechModelDir(modelRoot: string): string {
    return path.join(modelRoot, ...SPEECH_MODEL.id.split('/'));
}

function isModelComplete(modelRoot: string): boolean {
    const dir = speechModelDir(modelRoot);
    return fs.existsSync(path.join(dir, COMPLETE_MARKER)) && SPEECH_MODEL.files.every((file) => fs.existsSync(path.join(dir, file)));
}

function defaultLoadEngine(file: string): SpeechEngineModule {
    // Resolved at run time, so neither webpack nor Vite pulls the engine into the host bundle.
    return createRequire(file)(file) as SpeechEngineModule;
}

/** Up to four threads, leaving one core to the editor and the scene. */
function defaultThreads(): number {
    return Math.max(1, Math.min(4, (os.cpus().length || 2) - 1));
}

function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

/** One file to `target`, counting bytes through `onBytes`. */
export async function downloadFile(fetchImpl: typeof fetch, url: string, target: string, onBytes: (count: number) => void): Promise<number> {
    const response = await fetchImpl(url, { redirect: 'follow' });
    if (!response.ok || !response.body) {
        throw new Error(`${url} answered HTTP ${response.status}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const out = fs.createWriteStream(target);
    let written = 0;
    try {
        const reader = response.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            written += value.byteLength;
            onBytes(value.byteLength);
            if (!out.write(value)) {
                await new Promise<void>((resolve) => out.once('drain', () => resolve()));
            }
        }
    } finally {
        // Wait for 'close', not just 'finish': on Windows the directory cannot be renamed while the file is still open.
        await new Promise<void>((resolve, reject) => {
            out.once('error', reject);
            out.once('close', () => resolve());
            out.end();
        });
    }
    if (written === 0) {
        throw new Error(`${url} was empty`);
    }
    return written;
}

function checkJsonFiles(dir: string): void {
    for (const file of SPEECH_MODEL.files.filter((name) => name.endsWith('.json'))) {
        JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    }
}

/** Every model file into `<model>.partial`, checked, then moved into place with its completion marker. */
async function fetchModel(fetchImpl: typeof fetch, modelRoot: string, onBytes: (count: number) => void): Promise<void> {
    const finalDir = speechModelDir(modelRoot);
    const partial = `${finalDir}.partial`;
    fs.rmSync(partial, { recursive: true, force: true });
    const sizes: Record<string, number> = {};
    for (const file of SPEECH_MODEL.files) {
        sizes[file] = await downloadFile(fetchImpl, speechModelUrl(file), path.join(partial, file), onBytes);
    }
    checkJsonFiles(partial);
    fs.writeFileSync(path.join(partial, COMPLETE_MARKER), JSON.stringify({ id: SPEECH_MODEL.id, revision: SPEECH_MODEL.revision, sizes, at: new Date().toISOString() }));
    fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(partial, finalDir);
    // #692: the model an earlier build used (whisper-base) is no longer read; its space goes back.
    for (const id of SUPERSEDED_SPEECH_MODELS) {
        fs.rmSync(path.join(modelRoot, ...id.split('/')), { recursive: true, force: true });
    }
}

class LocalSpeech implements LocalSpeechService {
    private readonly engineFile: string;
    private readonly approxTotal = SPEECH_MODEL.approxMegabytes * 1_000_000;
    private downloading: Promise<SpeechStatus> | null = null;
    private received = 0;
    private lastError = '';
    private transcriber: Promise<SpeechTranscriber> | null = null;
    private queue: Promise<unknown> = Promise.resolve();
    private warmed = false;

    constructor(private readonly options: LocalSpeechOptions) {
        this.engineFile = path.join(options.engineDir, SPEECH_ENGINE_FILE);
    }

    status(): SpeechStatus {
        const model = speechModelSummary();
        if (!fs.existsSync(this.engineFile)) {
            return { state: 'unavailable', detail: 'the speech engine is not installed with this build', model };
        }
        if (this.downloading) {
            return { state: 'downloading', received: this.received, total: Math.max(this.approxTotal, this.received), model };
        }
        if (isModelComplete(this.options.modelRoot)) {
            return { state: 'ready', model };
        }
        return this.lastError ? { state: 'failed', detail: this.lastError, model } : { state: 'absent', model };
    }

    download(onProgress?: (value: SpeechStatus) => void): Promise<SpeechStatus> {
        const current = this.status();
        if (current.state === 'ready' || current.state === 'unavailable' || this.downloading) {
            return this.downloading ?? Promise.resolve(current);
        }
        this.received = 0;
        this.lastError = '';
        const run = this.fetchAll(onProgress).catch((error: unknown) => {
            this.downloading = null;
            this.lastError = `the download failed: ${errorText(error)}`;
            fs.rmSync(`${speechModelDir(this.options.modelRoot)}.partial`, { recursive: true, force: true });
            return this.status();
        });
        this.downloading = run;
        return run;
    }

    transcribe(audio: Float32Array, lang: SpeechLang): Promise<string> {
        const state = this.status().state;
        if (state !== 'ready') {
            return Promise.reject(new Error(`the speech model is ${state}`));
        }
        // One transcription at a time: the engine is single-session.
        const run = this.queue.then(() => this.engine()).then((instance) => instance.transcribe(audio, lang));
        this.queue = run.catch(() => undefined);
        return run;
    }

    warm(): void {
        if (this.warmed || this.status().state !== 'ready') {
            return;
        }
        this.warmed = true;
        const run = this.queue.then(() => this.engine()).then((instance) => instance.transcribe(new Float32Array(16_000), 'en'));
        this.queue = run.catch(() => {
            this.warmed = false;
        });
    }

    private async fetchAll(onProgress?: (value: SpeechStatus) => void): Promise<SpeechStatus> {
        let reportedAt = 0;
        await fetchModel(this.options.fetchImpl ?? fetch, this.options.modelRoot, (count) => {
            this.received += count;
            if (Date.now() - reportedAt >= PROGRESS_EVERY_MS) {
                reportedAt = Date.now();
                onProgress?.(this.status());
            }
        });
        this.downloading = null;
        this.warm();
        return this.status();
    }

    private engine(): Promise<SpeechTranscriber> {
        const loadEngine = this.options.loadEngine ?? defaultLoadEngine;
        this.transcriber ??= Promise.resolve()
            .then(() => loadEngine(this.engineFile).createTranscriber({
                modelRoot: this.options.modelRoot,
                modelId: SPEECH_MODEL.id,
                dtype: SPEECH_MODEL.dtype,
                threads: this.options.threads ?? defaultThreads(),
            }))
            .catch((error: unknown) => {
                this.transcriber = null;
                throw error;
            });
        return this.transcriber;
    }
}

export function createLocalSpeechService(options: LocalSpeechOptions): LocalSpeechService {
    return new LocalSpeech(options);
}

const services = new Map<string, LocalSpeechService>();

/** The service of a host's paths (one per install and storage folder). */
export function localSpeechFor(paths: { installRoot: string; globalStorageDir: string }): LocalSpeechService {
    const key = `${paths.installRoot}\u0000${paths.globalStorageDir}`;
    let service = services.get(key);
    if (!service) {
        service = createLocalSpeechService({
            engineDir: path.join(paths.installRoot, 'dist', 'speech'),
            modelRoot: path.join(paths.globalStorageDir, 'speech-models'),
        });
        services.set(key, service);
    }
    return service;
}
