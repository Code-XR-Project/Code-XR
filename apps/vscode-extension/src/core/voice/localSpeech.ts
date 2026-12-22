import * as fs from 'fs';
import * as path from 'path';
import { defaultEngineThreads, loadEngineInWorker } from './engineWorker';
import { SPEECH_MODEL, SPEECH_MODELS, SUPERSEDED_SPEECH_MODELS, speechModelSummary, speechModelUrl, type SpeechLang, type SpeechModelKey, type SpeechModelSpec } from './speechProtocol';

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
    /** Frees the model's sessions (#1164: switching models must not keep both in memory). */
    release?(): Promise<void>;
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
    /** #1164: which Whisper this service runs; small (the fast one) when left out. */
    readonly model?: SpeechModelSpec;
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
    /** #1164: drops the loaded engine (the other model is about to be used); the files stay. */
    release(): void;
}

export const SPEECH_ENGINE_FILE = 'whisperEngine.js';
const COMPLETE_MARKER = '.complete.json';
const PROGRESS_EVERY_MS = 250;

export function speechModelDir(modelRoot: string, model: SpeechModelSpec = SPEECH_MODEL): string {
    return path.join(modelRoot, ...model.id.split('/'));
}

function isModelComplete(modelRoot: string, model: SpeechModelSpec): boolean {
    const dir = speechModelDir(modelRoot, model);
    return fs.existsSync(path.join(dir, COMPLETE_MARKER)) && model.files.every((file) => fs.existsSync(path.join(dir, file)));
}

/**
 * Resolved at run time, so neither webpack nor Vite pulls the engine into the host bundle. #1164: in a worker
 * thread, so a transcription never blocks the server (see engineWorker.ts).
 */
function defaultLoadEngine(file: string): SpeechEngineModule {
    return loadEngineInWorker(file);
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

function checkJsonFiles(dir: string, model: SpeechModelSpec): void {
    for (const file of model.files.filter((name) => name.endsWith('.json'))) {
        JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    }
}

/** Every model file into `<model>.partial`, checked, then moved into place with its completion marker. */
async function fetchModel(fetchImpl: typeof fetch, modelRoot: string, model: SpeechModelSpec, onBytes: (count: number) => void): Promise<void> {
    const finalDir = speechModelDir(modelRoot, model);
    const partial = `${finalDir}.partial`;
    fs.rmSync(partial, { recursive: true, force: true });
    const sizes: Record<string, number> = {};
    for (const file of model.files) {
        sizes[file] = await downloadFile(fetchImpl, speechModelUrl(file, model), path.join(partial, file), onBytes);
    }
    checkJsonFiles(partial, model);
    fs.writeFileSync(path.join(partial, COMPLETE_MARKER), JSON.stringify({ id: model.id, revision: model.revision, sizes, at: new Date().toISOString() }));
    fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(partial, finalDir);
    // #692: the model an earlier build used (whisper-base) is no longer read; its space goes back.
    for (const id of SUPERSEDED_SPEECH_MODELS) {
        fs.rmSync(path.join(modelRoot, ...id.split('/')), { recursive: true, force: true });
    }
}

class LocalSpeech implements LocalSpeechService {
    private readonly engineFile: string;
    private readonly model: SpeechModelSpec;
    private readonly approxTotal: number;
    private downloading: Promise<SpeechStatus> | null = null;
    private received = 0;
    private lastError = '';
    private transcriber: Promise<SpeechTranscriber> | null = null;
    private queue: Promise<unknown> = Promise.resolve();
    private warmed = false;

    constructor(private readonly options: LocalSpeechOptions) {
        this.engineFile = path.join(options.engineDir, SPEECH_ENGINE_FILE);
        this.model = options.model ?? SPEECH_MODEL;
        this.approxTotal = this.model.approxMegabytes * 1_000_000;
    }

    status(): SpeechStatus {
        const model = speechModelSummary(this.model);
        if (!fs.existsSync(this.engineFile)) {
            return { state: 'unavailable', detail: 'the speech engine is not installed with this build', model };
        }
        if (this.downloading) {
            return { state: 'downloading', received: this.received, total: Math.max(this.approxTotal, this.received), model };
        }
        if (isModelComplete(this.options.modelRoot, this.model)) {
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
            fs.rmSync(`${speechModelDir(this.options.modelRoot, this.model)}.partial`, { recursive: true, force: true });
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
        // #1173: the accurate model only loads: a run on silence costs it tens of seconds, which the first real
        // sentence would then wait for. Small still runs once, which takes it about a second.
        const loadOnly = this.model !== SPEECH_MODEL;
        const run = this.queue.then(() => this.engine()).then((instance) => (loadOnly ? '' : instance.transcribe(new Float32Array(16_000), 'en')));
        this.queue = run.catch(() => {
            this.warmed = false;
        });
    }

    release(): void {
        const loaded = this.transcriber;
        if (!loaded) {
            return;
        }
        this.transcriber = null;
        this.warmed = false;
        // After whatever is queued, so a transcription in flight finishes on the sessions it started with.
        this.queue = this.queue.then(() => loaded).then((instance) => instance.release?.()).catch(() => undefined);
    }

    private async fetchAll(onProgress?: (value: SpeechStatus) => void): Promise<SpeechStatus> {
        let reportedAt = 0;
        await fetchModel(this.options.fetchImpl ?? fetch, this.options.modelRoot, this.model, (count) => {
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
                modelId: this.model.id,
                dtype: this.model.dtype,
                threads: this.options.threads ?? defaultEngineThreads(),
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

/** The service of a host's paths and model (one per install, storage folder and model). */
export function localSpeechFor(paths: { installRoot: string; globalStorageDir: string }, modelKey: SpeechModelKey = 'fast'): LocalSpeechService {
    const base = `${paths.installRoot}\u0000${paths.globalStorageDir}`;
    const key = `${base}\u0000${modelKey}`;
    let service = services.get(key);
    if (!service) {
        service = createLocalSpeechService({
            engineDir: path.join(paths.installRoot, 'dist', 'speech'),
            modelRoot: path.join(paths.globalStorageDir, 'speech-models'),
            model: SPEECH_MODELS[modelKey],
        });
        services.set(key, service);
    }
    return service;
}

/**
 * #1164: the service that is about to transcribe. The other model's loaded engine is released first, so switching
 * between them never keeps both (~1 GB) in memory; asking for a status never does this.
 */
export function speechForTranscribing(paths: { installRoot: string; globalStorageDir: string }, modelKey: SpeechModelKey): LocalSpeechService {
    const base = `${paths.installRoot}\u0000${paths.globalStorageDir}`;
    for (const other of Object.keys(SPEECH_MODELS) as SpeechModelKey[]) {
        if (other !== modelKey) {
            services.get(`${base}\u0000${other}`)?.release();
        }
    }
    return localSpeechFor(paths, modelKey);
}
