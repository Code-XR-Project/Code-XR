/**
 * #1164: Code-XR's own voice (Supertonic 2), its own bundle (`dist/speech/voiceEngine.js`, webpack.config.js), loaded
 * at run time by core/voice/localVoice.ts in a worker thread of the extension host, the IDE's sidecar or the Agent
 * Kit's server (nothing imports this file: it is a webpack entry of its own). Transformers.js on ONNX Runtime's
 * WebAssembly build: no native module, no compiler, the same file on Windows, macOS and Linux. Its two runtime
 * files, the .wasm and the .mjs that instantiates it, sit beside this bundle. (Until #1175 it also ran Whisper for
 * speech-to-text; that is now recognizerEngine.ts.)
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

type TtsPipeline = (text: string, options: Record<string, unknown>) => Promise<{ audio: Float32Array; sampling_rate: number }>;

interface Transformers {
    env: { allowRemoteModels: boolean; allowLocalModels: boolean; localModelPath: string; useBrowserCache: boolean; useFSCache: boolean; cacheDir: string | null };
    pipeline(task: string, model: string, options: Record<string, unknown>): Promise<TtsPipeline>;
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

interface OrtSessionFactory {
    create(model: unknown, options?: Record<string, unknown>): Promise<unknown>;
}

let externalDataPatched = false;

/**
 * #1164: a model whose weights sit in a `<model>.onnx_data` file beside it
 * (Supertonic 2). In Node transformers.js hands ONNX Runtime the model's path
 * and expects the native runtime to find that file itself; the WebAssembly
 * build used here cannot ("Module.MountedFiles is not available"), so the
 * file is read here and passed as the session's external data.
 */
function patchExternalData(): void {
    if (externalDataPatched) {
        return;
    }
    externalDataPatched = true;
    const session = (ortModule as unknown as { InferenceSession: OrtSessionFactory }).InferenceSession;
    const create = session.create.bind(session);
    session.create = (model: unknown, options?: Record<string, unknown>) => {
        if (typeof model === 'string' && !options?.['externalData']) {
            const dataFile = `${model}_data`;
            if (fs.existsSync(dataFile)) {
                const data = fs.readFileSync(dataFile);
                return create(model, { ...options, externalData: [{ path: path.basename(dataFile), data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }] });
            }
        }
        return create(model, options);
    };
}

/** transformers.js, offline, reading models only from `modelRoot`. */
async function loadTransformers(modelRoot: string, threads: number): Promise<Transformers> {
    prepareRuntime(threads);
    patchExternalData();
    // Eager: webpack keeps it inside this bundle (aliased to the package's CommonJS build in webpack.config.js).
    const transformers = (await import(/* webpackMode: "eager" */ '@huggingface/transformers')) as unknown as Transformers;
    transformers.env.allowRemoteModels = false;
    transformers.env.allowLocalModels = true;
    transformers.env.localModelPath = modelRoot.endsWith(path.sep) ? modelRoot : modelRoot + path.sep;
    transformers.env.useBrowserCache = false;
    transformers.env.useFSCache = false;
    transformers.env.cacheDir = null;
    return transformers;
}

export interface SynthesizerOptions {
    readonly modelRoot: string;
    readonly modelId: string;
    readonly threads: number;
    /** The voice's style file (Supertonic's voices/<name>.bin), already on disk. */
    readonly voiceFile: string;
    readonly steps: number;
    readonly speed: number;
}

/**
 * #1164: Code-XR's own voice, the same everywhere (Adrián, 22-dic: no
 * operating-system or browser voices). Supertonic 2 through the same
 * transformers.js and ONNX Runtime bundle; the language goes in the text as a
 * tag (`<es>...</es>`).
 */
export async function createSynthesizer(options: SynthesizerOptions): Promise<{ synthesize(text: string, lang: string): Promise<{ audio: Float32Array; sampleRate: number }> }> {
    const transformers = await loadTransformers(options.modelRoot, options.threads);
    const tts = await transformers.pipeline('text-to-speech', options.modelId, { device: 'cpu', local_files_only: true });
    const bytes = fs.readFileSync(options.voiceFile);
    const style = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    return {
        async synthesize(text: string, lang: string): Promise<{ audio: Float32Array; sampleRate: number }> {
            const tag = lang === 'es' ? 'es' : 'en';
            const result = await tts(`<${tag}>${text}</${tag}>`, { speaker_embeddings: style, num_inference_steps: options.steps, speed: options.speed });
            return { audio: result.audio, sampleRate: result.sampling_rate };
        },
    };
}
