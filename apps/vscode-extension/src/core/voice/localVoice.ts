import * as fs from 'fs';
import * as path from 'path';
import { defaultEngineThreads, loadEngineInWorker } from './engineWorker';
import { downloadFile, LocalModel, onePerHost, type LocalModelStatus } from './localModelService';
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

export type VoiceStatus = LocalModelStatus;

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

export function voiceModelDir(modelRoot: string): string {
    return path.join(modelRoot, ...VOICE_MODEL.id.split('/'));
}

/** Every file of the voice into `folder`; its JSON files must parse. Answers their sizes. */
async function fetchVoiceModel(fetchImpl: typeof fetch, folder: string, onBytes: (count: number) => void): Promise<Record<string, number>> {
    const sizes: Record<string, number> = {};
    for (const file of VOICE_MODEL.files) {
        sizes[file] = await downloadFile(fetchImpl, voiceModelUrl(file), path.join(folder, file), onBytes);
    }
    for (const file of VOICE_MODEL.files.filter((name) => name.endsWith('.json'))) {
        JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'));
    }
    return sizes;
}

export function createLocalVoiceService(options: LocalVoiceOptions): LocalVoiceService {
    const engineFile = path.join(options.engineDir, VOICE_ENGINE_FILE);
    const modelDir = voiceModelDir(options.modelRoot);
    // #1164: in a worker thread, so synthesizing never blocks the server (engineWorker.ts).
    const loadEngine = options.loadEngine ?? ((file: string) => loadEngineInWorker(file) as VoiceEngineModule);
    const service = new LocalModel<VoiceSynthesizer>({
        name: 'the voice',
        summary: voiceModelSummary(),
        engineFile,
        modelDir,
        files: VOICE_MODEL.files,
        expectedBytes: VOICE_MODEL.approxMegabytes * 1_000_000,
        fetchFiles: async (folder, onBytes) => ({
            id: VOICE_MODEL.id, revision: VOICE_MODEL.revision, sizes: await fetchVoiceModel(options.fetchImpl ?? fetch, folder, onBytes),
        }),
        loadEngine: () => loadEngine(engineFile).createSynthesizer({
            modelRoot: options.modelRoot,
            modelId: VOICE_MODEL.id,
            threads: options.threads ?? defaultEngineThreads(),
            voiceFile: path.join(modelDir, VOICE_MODEL.voice),
            steps: VOICE_MODEL.steps,
            speed: VOICE_MODEL.speed,
        }),
    });
    return {
        status: () => service.status(),
        download: (onProgress) => service.download(onProgress),
        synthesize: (text, lang) => service.ask((engine) => engine.synthesize(text, lang)),
        warm: () => service.warm(),
    };
}

/** The service of a host's paths (one per install and storage folder). */
export const localVoiceFor = onePerHost(createLocalVoiceService);
