/**
 * #1175: the speech-to-text engine, its own bundle (`dist/speech/recognizerEngine.js`, webpack.config.js), loaded at
 * run time by core/voice/localSpeech.ts inside a worker thread (engineWorker.ts) of the extension host, the IDE's
 * sidecar or the Agent Kit's server. Nothing imports this file: it is a webpack entry of its own.
 *
 * NVIDIA Parakeet TDT 0.6B v3 through sherpa-onnx's WebAssembly build for Node (the npm package `sherpa-onnx`,
 * Apache-2.0): no native module and no per-platform binary, the same files on Windows, macOS and Linux. Its two
 * runtime files sit in `sherpa-onnx/` beside this bundle (copied by webpack, never bundled: the .js finds its
 * .wasm next to itself). The model is read from disk; nothing here touches the network.
 *
 * The model is offline (non-streaming): each call transcribes one whole clip. The live text comes from calling it
 * again on the segment being spoken as it grows (liveTranscript.ts), which costs a fraction of real time.
 */
import * as path from 'path';

interface SherpaStream {
    acceptWaveform(sampleRate: number, samples: Float32Array): void;
    free(): void;
}

interface SherpaOfflineRecognizer {
    createStream(): SherpaStream;
    decode(stream: SherpaStream): void;
    getResult(stream: SherpaStream): { text?: string };
    free(): void;
}

interface SherpaAsr {
    OfflineRecognizer: new (config: Record<string, unknown>, module: unknown) => SherpaOfflineRecognizer;
}

declare const __non_webpack_require__: NodeRequire | undefined;

/** Node's own require, not webpack's: the runtime files are read from disk beside the bundle. */
const runtimeRequire: NodeRequire = typeof __non_webpack_require__ === 'function' ? __non_webpack_require__ : require;

export const SHERPA_RUNTIME_DIR = 'sherpa-onnx';
export const SHERPA_RUNTIME_FILES: readonly string[] = Object.freeze(['sherpa-onnx-wasm-nodejs.js', 'sherpa-onnx-wasm-nodejs.wasm', 'sherpa-onnx-asr.js']);

export interface RecognizerOptions {
    /** The folder holding encoder.int8.onnx, decoder.int8.onnx, joiner.int8.onnx and tokens.txt. */
    readonly modelDir: string;
    /** Where the sherpa-onnx runtime files are; `<this bundle's folder>/sherpa-onnx` when left out. */
    readonly runtimeDir?: string;
}

const SAMPLE_RATE = 16_000;

function loadSherpa(runtimeDir: string): { asr: SherpaAsr; module: unknown } {
    // Emscripten's MODULARIZE factory fills the object it is given synchronously (the build compiles the .wasm
    // synchronously); the promise it also returns is not needed.
    const module: Record<string, unknown> = {};
    (runtimeRequire(path.join(runtimeDir, 'sherpa-onnx-wasm-nodejs.js')) as (target: unknown) => unknown)(module);
    const asr = runtimeRequire(path.join(runtimeDir, 'sherpa-onnx-asr.js')) as SherpaAsr;
    return { asr, module };
}

export async function createTranscriber(options: RecognizerOptions): Promise<{ transcribe(audio: Float32Array, lang: string): Promise<string>; release(): Promise<void> }> {
    const { asr, module } = loadSherpa(options.runtimeDir ?? path.join(__dirname, SHERPA_RUNTIME_DIR));
    const file = (name: string): string => path.join(options.modelDir, name);
    let recognizer: SherpaOfflineRecognizer | null = new asr.OfflineRecognizer({
        featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
        modelConfig: {
            transducer: { encoder: file('encoder.int8.onnx'), decoder: file('decoder.int8.onnx'), joiner: file('joiner.int8.onnx') },
            modelType: 'nemo_transducer',
            tokens: file('tokens.txt'),
            // The WebAssembly build has one thread; the worker it runs in keeps it off the server's thread.
            numThreads: 1,
            provider: 'cpu',
            debug: 0,
        },
        decodingMethod: 'greedy_search',
    }, module);
    return {
        /** Parakeet v3 tells the language itself (Spanish and English alike); `lang` is not needed. */
        async transcribe(audio: Float32Array): Promise<string> {
            if (!recognizer) {
                throw new Error('the speech engine was released');
            }
            const stream = recognizer.createStream();
            try {
                stream.acceptWaveform(SAMPLE_RATE, audio);
                recognizer.decode(stream);
                const text = recognizer.getResult(stream).text;
                return typeof text === 'string' ? text : '';
            } finally {
                stream.free();
            }
        },
        async release(): Promise<void> {
            recognizer?.free();
            recognizer = null;
        },
    };
}
