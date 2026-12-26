import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { loadEngineInWorker } from './engineWorker';
import { downloadFile, LocalModel, onePerHost, type LocalModelStatus } from './localModelService';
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

export type SpeechStatus = LocalModelStatus;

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

export function speechModelDir(modelRoot: string, model: SpeechModelSpec = SPEECH_MODEL): string {
    return path.join(modelRoot, ...model.id.split('/'));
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

/** Every file of the model into `folder`, each checked by size and SHA-256. */
async function fetchSpeechModel(fetchImpl: typeof fetch, model: SpeechModelSpec, folder: string, onBytes: (count: number) => void): Promise<void> {
    for (const file of model.files) {
        const hash = crypto.createHash('sha256');
        const size = await downloadFile(fetchImpl, speechModelUrl(file.name, model), path.join(folder, file.name), onBytes, hash);
        const digest = hash.digest('hex');
        if (size !== file.bytes || digest !== file.sha256) {
            throw new Error(`${file.name} does not match the expected file (${size} bytes, sha256 ${digest.slice(0, 12)}…)`);
        }
    }
}

export function createLocalSpeechService(options: LocalSpeechOptions): LocalSpeechService {
    const model = options.model ?? SPEECH_MODEL;
    const engineFile = path.join(options.engineDir, SPEECH_ENGINE_FILE);
    const modelDir = speechModelDir(options.modelRoot, model);
    // Resolved at run time, so neither webpack nor Vite pulls the engine into the host bundle; in a worker thread.
    const loadEngine = options.loadEngine ?? ((file: string): SpeechEngineModule => loadEngineInWorker(file));
    const service = new LocalModel<SpeechTranscriber>({
        name: 'the speech model',
        summary: speechModelSummary(model),
        engineFile,
        modelDir,
        files: model.files.map((file) => file.name),
        expectedBytes: model.files.reduce((sum, file) => sum + file.bytes, 0),
        fetchFiles: async (folder, onBytes) => {
            await fetchSpeechModel(options.fetchImpl ?? fetch, model, folder, onBytes);
            return { id: model.id, revision: model.revision };
        },
        // #1175: the Whisper models earlier builds used are no longer read; their space (up to ~1 GB) goes back.
        installed: () => removeSupersededModels(options.modelRoot),
        loadEngine: () => loadEngine(engineFile).createTranscriber({ modelDir }),
        firstRun: (engine) => engine.transcribe(new Float32Array(16_000), 'en'),
    });
    return {
        status: () => service.status(),
        download: (onProgress) => service.download(onProgress),
        transcribe: (audio, lang) => service.ask((engine) => engine.transcribe(audio, lang)),
        warm: () => service.warm(),
    };
}

/** The service of a host's paths (one per install and storage folder). */
export const localSpeechFor = onePerHost(createLocalSpeechService);
