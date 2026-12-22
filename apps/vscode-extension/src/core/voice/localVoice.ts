import * as fs from 'fs';
import * as path from 'path';
import { defaultEngineThreads, loadEngineInWorker } from './engineWorker';
import { downloadFile, type SpeechModelState } from './localSpeech';
import { VOICE_MODEL, voiceModelSummary, voiceModelUrl, type VoiceLang } from './voiceOutputProtocol';

/**
 * #1164: the host side of Code-XR's own voice, shared by the VS Code
 * extension and the Code-XR IDE's sidecar, like local speech-to-text beside it
 * (localSpeech.ts). The voice model is kept under the host's per-user storage,
 * downloaded only when the scene asks after the person accepted its consent
 * card (size, source and licence stated), and run with the voice engine
 * bundle (voiceEngine.ts, `createSynthesizer`). After the download nothing
 * goes over the network, and the text and the audio stay in memory.
 */

export interface VoiceStatus {
    readonly state: SpeechModelState;
    readonly received?: number;
    readonly total?: number;
    readonly detail?: string;
    readonly model: { readonly label: string; readonly megabytes: number; readonly source: string; readonly licence: string };
}

export interface VoiceSynthesizer {
    synthesize(text: string, lang: VoiceLang): Promise<{ audio: Float32Array; sampleRate: number }>;
}

/** What dist/speech/voiceEngine.js exports. */
export interface VoiceEngineModule {
    createSynthesizer(options: { modelRoot: string; modelId: string; threads: number; voiceFile: string; steps: number; speed: number }): Promise<VoiceSynthesizer>;
}

export interface LocalVoiceOptions {
    /** Folder holding voiceEngine.js and its .wasm (`<installRoot>/dist/speech`). */
    readonly engineDir: string;
    /** Folder the models are kept in (`<globalStorage>/speech-models`, shared with speech-to-text). */
    readonly modelRoot: string;
    readonly fetchImpl?: typeof fetch;
    readonly loadEngine?: (file: string) => VoiceEngineModule;
    readonly threads?: number;
}

export interface LocalVoiceService {
    status(): VoiceStatus;
    /** Downloads the voice (single flight); `onProgress` gets each status while it runs. */
    download(onProgress?: (status: VoiceStatus) => void): Promise<VoiceStatus>;
    /** One sentence at a time (the engine is single-session). */
    synthesize(text: string, lang: VoiceLang): Promise<{ audio: Float32Array; sampleRate: number }>;
    /** Loads the engine in the background so the first sentence does not wait for it; a no-op until ready. */
    warm(): void;
}

export const VOICE_ENGINE_FILE = 'voiceEngine.js';
const COMPLETE_MARKER = '.complete.json';
const PROGRESS_EVERY_MS = 250;

export function voiceModelDir(modelRoot: string): string {
    return path.join(modelRoot, ...VOICE_MODEL.id.split('/'));
}

function isComplete(modelRoot: string): boolean {
    const dir = voiceModelDir(modelRoot);
    return fs.existsSync(path.join(dir, COMPLETE_MARKER)) && VOICE_MODEL.files.every((file) => fs.existsSync(path.join(dir, file)));
}

function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

class LocalVoice implements LocalVoiceService {
    private readonly engineFile: string;
    private readonly approxTotal = VOICE_MODEL.approxMegabytes * 1_000_000;
    private downloading: Promise<VoiceStatus> | null = null;
    private received = 0;
    private lastError = '';
    private synthesizer: Promise<VoiceSynthesizer> | null = null;
    private queue: Promise<unknown> = Promise.resolve();
    private readonly options: LocalVoiceOptions;

    constructor(options: LocalVoiceOptions) {
        this.options = options;
        this.engineFile = path.join(options.engineDir, VOICE_ENGINE_FILE);
    }

    status(): VoiceStatus {
        const model = voiceModelSummary();
        if (!fs.existsSync(this.engineFile)) {
            return { state: 'unavailable', detail: 'the speech engine is not installed with this build', model };
        }
        if (this.downloading) {
            return { state: 'downloading', received: this.received, total: Math.max(this.approxTotal, this.received), model };
        }
        if (isComplete(this.options.modelRoot)) {
            return { state: 'ready', model };
        }
        return this.lastError ? { state: 'failed', detail: this.lastError, model } : { state: 'absent', model };
    }

    download(onProgress?: (value: VoiceStatus) => void): Promise<VoiceStatus> {
        const current = this.status();
        if (current.state === 'ready' || current.state === 'unavailable' || this.downloading) {
            return this.downloading ?? Promise.resolve(current);
        }
        this.received = 0;
        this.lastError = '';
        const run = this.fetchAll(onProgress).catch((error: unknown) => {
            this.downloading = null;
            this.lastError = `the download failed: ${errorText(error)}`;
            fs.rmSync(`${voiceModelDir(this.options.modelRoot)}.partial`, { recursive: true, force: true });
            return this.status();
        });
        this.downloading = run;
        return run;
    }

    synthesize(text: string, lang: VoiceLang): Promise<{ audio: Float32Array; sampleRate: number }> {
        const state = this.status().state;
        if (state !== 'ready') {
            return Promise.reject(new Error(`the voice is ${state}`));
        }
        const run = this.queue.then(() => this.engine()).then((instance) => instance.synthesize(text, lang));
        this.queue = run.catch(() => undefined);
        return run;
    }

    warm(): void {
        if (this.synthesizer || this.status().state !== 'ready') {
            return;
        }
        this.queue = this.queue.then(() => this.engine()).catch(() => undefined);
    }

    private async fetchAll(onProgress?: (value: VoiceStatus) => void): Promise<VoiceStatus> {
        const finalDir = voiceModelDir(this.options.modelRoot);
        const partial = `${finalDir}.partial`;
        fs.rmSync(partial, { recursive: true, force: true });
        let reportedAt = 0;
        const sizes: Record<string, number> = {};
        for (const file of VOICE_MODEL.files) {
            sizes[file] = await downloadFile(this.options.fetchImpl ?? fetch, voiceModelUrl(file), path.join(partial, file), (count) => {
                this.received += count;
                if (Date.now() - reportedAt >= PROGRESS_EVERY_MS) {
                    reportedAt = Date.now();
                    onProgress?.(this.status());
                }
            });
        }
        for (const file of VOICE_MODEL.files.filter((name) => name.endsWith('.json'))) {
            JSON.parse(fs.readFileSync(path.join(partial, file), 'utf8'));
        }
        fs.writeFileSync(path.join(partial, COMPLETE_MARKER), JSON.stringify({ id: VOICE_MODEL.id, revision: VOICE_MODEL.revision, sizes, at: new Date().toISOString() }));
        fs.rmSync(finalDir, { recursive: true, force: true });
        fs.renameSync(partial, finalDir);
        this.downloading = null;
        this.warm();
        return this.status();
    }

    private engine(): Promise<VoiceSynthesizer> {
        // #1164: in a worker thread, so synthesizing never blocks the server (engineWorker.ts).
        const loadEngine = this.options.loadEngine ?? ((file: string) => loadEngineInWorker(file) as VoiceEngineModule);
        this.synthesizer ??= Promise.resolve()
            .then(() => loadEngine(this.engineFile).createSynthesizer({
                modelRoot: this.options.modelRoot,
                modelId: VOICE_MODEL.id,
                threads: this.options.threads ?? defaultEngineThreads(),
                voiceFile: path.join(voiceModelDir(this.options.modelRoot), VOICE_MODEL.voice),
                steps: VOICE_MODEL.steps,
                speed: VOICE_MODEL.speed,
            }))
            .catch((error: unknown) => {
                this.synthesizer = null;
                throw error;
            });
        return this.synthesizer;
    }
}

export function createLocalVoiceService(options: LocalVoiceOptions): LocalVoiceService {
    return new LocalVoice(options);
}

const services = new Map<string, LocalVoiceService>();

/** The service of a host's paths (one per install and storage folder). */
export function localVoiceFor(paths: { installRoot: string; globalStorageDir: string }): LocalVoiceService {
    const key = `${paths.installRoot}\u0000${paths.globalStorageDir}`;
    let service = services.get(key);
    if (!service) {
        service = createLocalVoiceService({
            engineDir: path.join(paths.installRoot, 'dist', 'speech'),
            modelRoot: path.join(paths.globalStorageDir, 'speech-models'),
        });
        services.set(key, service);
    }
    return service;
}
