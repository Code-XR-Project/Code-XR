/**
 * #687: the local speech engine, its own bundle (`dist/speech/whisperEngine.js`,
 * webpack.config.js), loaded at run time by core/voice/localSpeech.ts in the
 * extension host or the IDE's sidecar (nothing imports this file: it is a
 * webpack entry of its own). Whisper through transformers.js, on
 * ONNX Runtime's WebAssembly build: no native module, no compiler, the same
 * file on Windows, macOS and Linux. Its two runtime files, the .wasm and the
 * .mjs that instantiates it, sit beside this bundle.
 *
 * Offline by construction: remote models are off and the .wasm is read from
 * disk, so nothing here touches the network (transformers.js would otherwise
 * point ONNX Runtime at a CDN for the .wasm). The model must already be in
 * `modelRoot` (localSpeech.ts downloads it after consent).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import * as ortModule from 'onnxruntime-web';

const WASM_FILE = 'ort-wasm-simd-threaded.wasm';
const WASM_FACTORY = 'ort-wasm-simd-threaded.mjs';

interface OrtEnv {
    wasm: { wasmBinary?: Uint8Array; wasmPaths?: unknown; numThreads?: number; proxy?: boolean };
}

type AsrPipeline = (audio: Float32Array, options: Record<string, unknown>) => Promise<{ text?: string } | Array<{ text?: string }>>;

interface Transformers {
    env: { allowRemoteModels: boolean; allowLocalModels: boolean; localModelPath: string; useBrowserCache: boolean; useFSCache: boolean; cacheDir: string | null };
    pipeline(task: string, model: string, options: Record<string, unknown>): Promise<AsrPipeline>;
}

export interface EngineOptions {
    readonly modelRoot: string;
    readonly modelId: string;
    readonly dtype: string;
    readonly threads: number;
}

const LANGUAGES: Record<string, string> = { en: 'english', es: 'spanish' };
const SAMPLE_RATE = 16_000;

/** About twelve tokens a second of audio: a greedy decoding loop stops there (mirrors maxTranscriptTokens in speechProtocol.ts). */
function maxNewTokens(sampleCount: number): number {
    return Math.min(224, Math.ceil((sampleCount / SAMPLE_RATE) * 12) + 16);
}

/** ONNX Runtime first, pointed at the files beside this bundle, before transformers.js reads its env. */
function prepareRuntime(threads: number): void {
    // Only the few settings used here, typed locally: the packages' own types are far wider.
    const ort = ortModule as unknown as { env: OrtEnv };
    ort.env.wasm.wasmBinary = fs.readFileSync(path.join(__dirname, WASM_FILE));
    ort.env.wasm.wasmPaths = { mjs: pathToFileURL(path.join(__dirname, WASM_FACTORY)).href };
    ort.env.wasm.numThreads = Math.max(1, Math.min(threads, os.cpus().length || 1));
    ort.env.wasm.proxy = false;
}

export async function createTranscriber(options: EngineOptions): Promise<{ transcribe(audio: Float32Array, lang: string): Promise<string> }> {
    prepareRuntime(options.threads);
    // Eager: webpack keeps it inside this bundle (aliased to the package's CommonJS build in webpack.config.js).
    const transformers = (await import(/* webpackMode: "eager" */ '@huggingface/transformers')) as unknown as Transformers;
    transformers.env.allowRemoteModels = false;
    transformers.env.allowLocalModels = true;
    transformers.env.localModelPath = options.modelRoot.endsWith(path.sep) ? options.modelRoot : options.modelRoot + path.sep;
    transformers.env.useBrowserCache = false;
    transformers.env.useFSCache = false;
    transformers.env.cacheDir = null;
    const asr = await transformers.pipeline('automatic-speech-recognition', options.modelId, {
        dtype: options.dtype,
        device: 'cpu',
        local_files_only: true,
    });
    return {
        async transcribe(audio: Float32Array, lang: string): Promise<string> {
            // Greedy decoding (transformers.js has no beam search), in the chosen language, capped to the audio's length (#692).
            const result = await asr(audio, {
                language: LANGUAGES[lang] ?? 'english',
                task: 'transcribe',
                return_timestamps: false,
                do_sample: false,
                max_new_tokens: maxNewTokens(audio.length),
            });
            const first = Array.isArray(result) ? result[0] : result;
            return typeof first?.text === 'string' ? first.text : '';
        },
    };
}
