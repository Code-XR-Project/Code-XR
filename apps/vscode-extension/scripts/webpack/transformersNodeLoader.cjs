'use strict';

/**
 * #687: webpack loader for @huggingface/transformers' Node build, bundled into
 * dist/speech/whisperEngine.js (src/core/voice/whisperEngine.ts).
 *
 * - transformers.js loads `onnxruntime-node` through a run-time createRequire,
 *   which webpack cannot see and which would need ONNX Runtime's native
 *   binaries (~290 MB for every platform). The speech engine runs ONNX Runtime's
 *   WebAssembly build instead, so that call becomes a plain
 *   require('onnxruntime-web'), which webpack bundles (its Node entry).
 * - `sharp` (images only, native) is never used by speech recognition: an
 *   empty module stands in for it.
 *
 * Each replacement must happen exactly once: a transformers.js upgrade that
 * changes these lines fails the build here instead of shipping a broken engine.
 */
const REPLACEMENTS = [
    { from: 'requireFromHere("onnxruntime-node")', to: 'require("onnxruntime-web")' },
    { from: 'require("sharp")', to: '({})' },
];

module.exports = function transformersNodeLoader(source) {
    let output = source;
    for (const { from, to } of REPLACEMENTS) {
        const count = output.split(from).length - 1;
        if (count !== 1) {
            throw new Error(`transformersNodeLoader: expected one ${from} in ${this.resourcePath}, found ${count}`);
        }
        output = output.replace(from, to);
    }
    return output;
};
