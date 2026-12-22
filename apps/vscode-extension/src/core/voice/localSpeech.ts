import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { loadEngineInWorker } from './engineWorker';
import { SPEECH_MODEL, SUPERSEDED_SPEECH_MODELS, speechModelSummary, speechModelUrl, type SpeechLang, type SpeechModelSpec } from './speechProtocol';

/**
 * #687, #1175: the host side of local speech-to-text, shared by the VS Code extension, the Code-XR IDE's sidecar and
 * the Agent Kit's server. It keeps the one speech model (speechProtocol.ts SPEECH_MODEL, Parakeet TDT v3) under the
 * host's per-user storage, downloads it only when asked (the scene asks only after the person accepted its consent
 * card, which states the size, the source and the licence), checks every file's SHA-256, and transcribes with the
 * engine shipped beside the core.
 *
 * The engine (core/voice/recognizerEngine.ts: sherpa-onnx's WebAssembly build, no native code) is its own bundle,
 * `dist/speech/recognizerEngine.js` with its runtime files, loaded only on first use and always in a worker thread
 * (engineWorker.ts) so a transcription never holds up the server; a host without it reports `unavailable`.
 *
 * After the download nothing goes over the network. Audio stays in memory: nothing here writes it anywhere.
 */

export type SpeechModelState = 'absent' | 'downloading' | 'ready' | 'failed' | 'unavailable';

export interface SpeechStatus {
    readonly state: SpeechModelState;
    readonly received?: number;
    readonly total?: number;
    readonly detail?: string;
    readonly model: { readonly label: string; readonly megabytes: number; readonly source: string; readonly licence: string };
}

export interface SpeechTranscriber {
    transcribe(audio: Float32Array, lang: SpeechLang): Promise<string>;
}

/** What dist/speech/recognizerEngine.js exports. */
export interface SpeechEngineModule {
    createTranscriber(options: { modelDir: string }): Promise<SpeechTranscriber>;
}

export interface LocalSpeechOptions {
    /** Folder holding recognizerEngine.js and its sherpa-onnx runtime (`<installRoot>/dist/speech`). */
    readonly engineDir: string;
    /** Folder the models are kept in (`<globalStorage>/speech-models`). */
    readonly modelRoot: string;
    readonly fetchImpl?: typeof fetch;
    readonly loadEngine?: (file: string) => SpeechEngineModule;
    /** Tests only: a smaller model. */
    readonly model?: SpeechModelSpec;
}

export interface LocalSpeechService {
    status(): SpeechStatus;
    /** Downloads the model (single flight); `onProgress` gets each status while it runs. */
    download(onProgress?: (status: SpeechStatus) => void): Promise<SpeechStatus>;
    /** One clip; runs after any transcription already queued (the engine is single-session). */
    transcribe(audio: Float32Array, lang: SpeechLang): Promise<string>;
    /**
     * #692: loads the engine and runs it once on a second of silence, in the background, so the first real
     * transcription does not pay the model load. Called when the scene asks for the status and after a download;
     * a no-op once warm or while the model is not ready.
     */
    warm(): void;
}

export const SPEECH_ENGINE_FILE = 'recognizerEngine.js';
const COMPLETE_MARKER = '.complete.json';
const PROGRESS_EVERY_MS = 250;

export function speechModelDir(modelRoot: string, model: SpeechModelSpec = SPEECH_MODEL): string {
    return path.join(modelRoot, ...model.id.split('/'));
}

function isModelComplete(modelRoot: string, model: SpeechModelSpec): boolean {
    const dir = speechModelDir(modelRoot, model);
    return fs.existsSync(path.join(dir, COMPLETE_MARKER)) && model.files.every((file) => fs.existsSync(path.join(dir, file.name)));
}

/** Resolved at run time, so neither webpack nor Vite pulls the engine into the host bundle; in a worker thread. */
function defaultLoadEngine(file: string): SpeechEngineModule {
    return loadEngineInWorker(file);
}

function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

/** One file to `target`, counting bytes through `onBytes`. */
export async function downloadFile(fetchImpl: typeof fetch, url: string, target: string, onBytes: (count: number) => void, hash?: crypto.Hash): Promise<number> {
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
            hash?.update(value);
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

/** Every model file into `<model>.partial`, each checked by size and SHA-256, then moved into place with its marker. */
async function fetchModel(fetchImpl: typeof fetch, modelRoot: string, model: SpeechModelSpec, onBytes: (count: number) => void): Promise<void> {
    const finalDir = speechModelDir(modelRoot, model);
    const partial = `${finalDir}.partial`;
    fs.rmSync(partial, { recursive: true, force: true });
    for (const file of model.files) {
        const hash = crypto.createHash('sha256');
        const size = await downloadFile(fetchImpl, speechModelUrl(file.name, model), path.join(partial, file.name), onBytes, hash);
        const digest = hash.digest('hex');
        if (size !== file.bytes || digest !== file.sha256) {
            throw new Error(`${file.name} does not match the expected file (${size} bytes, sha256 ${digest.slice(0, 12)}…)`);
        }
    }
    fs.writeFileSync(path.join(partial, COMPLETE_MARKER), JSON.stringify({ id: model.id, revision: model.revision, at: new Date().toISOString() }));
    fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(partial, finalDir);
    // #1175: the Whisper models earlier builds used are no longer read; their space (up to ~1 GB) goes back.
    removeSupersededModels(modelRoot);
}

/** Deletes the models earlier builds downloaded, and any owner folder they leave empty. */
export function removeSupersededModels(modelRoot: string): void {
    for (const id of SUPERSEDED_SPEECH_MODELS) {
        const dir = path.join(modelRoot, ...id.split('/'));
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(`${dir}.partial`, { recursive: true, force: true });
        const owner = path.dirname(dir);
        try {
            if (fs.readdirSync(owner).length === 0) {
                fs.rmdirSync(owner);
            }
        } catch {
            // Not there: nothing to tidy.
        }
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
        this.approxTotal = this.model.files.reduce((sum, file) => sum + file.bytes, 0);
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
        const run = this.queue.then(() => this.engine()).then((instance) => instance.transcribe(new Float32Array(16_000), 'en'));
        this.queue = run.catch(() => {
            this.warmed = false;
        });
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
            .then(() => loadEngine(this.engineFile).createTranscriber({ modelDir: speechModelDir(this.options.modelRoot, this.model) }))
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
