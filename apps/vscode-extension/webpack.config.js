//@ts-check

'use strict';

const path = require('path');
const CopyPlugin = require('copy-webpack-plugin');

/**@type {import('webpack').Configuration}*/
const config = {
  name: 'extension',
  target: 'node',
  mode: 'none',
  // Two bundles: the extension, and the Code-XR MCP server agents run as a
  // separate stdio process (#632, src/app/mcp/codexrMcpMain.ts; no vscode).
  entry: {
    extension: './src/extension.ts',
    'codexr-mcp': './src/app/mcp/codexrMcpMain.ts',
    // The local speech engines, loaded at run time in a worker thread and never
    // part of extension.js; the IDE and the Agent Kit ship the same dist/speech
    // folder. #1175: speech-to-text (Parakeet on sherpa-onnx's WebAssembly
    // build), loaded by src/core/voice/localSpeech.ts; #1164: Code-XR's own
    // voice (Supertonic on ONNX Runtime's), loaded by src/core/voice/localVoice.ts.
    'speech/recognizerEngine': './src/core/voice/recognizerEngine.ts',
    'speech/voiceEngine': './src/core/voice/voiceEngine.ts',
  },
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: '[name].js',
    // The lazy chunks keep the name they had with a single bundle.
    chunkFilename: '[id].extension.js',
    libraryTarget: 'commonjs2',
    // #951: the dictation webview's bundle (webviewConfig below) shares dist/.
    clean: { keep: /^webview[\\/]/ }
  },
  externals: {
    vscode: 'commonjs vscode'
  },
  resolve: {
    extensions: ['.ts', '.js'],
    // #687: the speech engine's import() of transformers.js takes its CommonJS
    // Node build (the one scripts/webpack/transformersNodeLoader.cjs patches).
    alias: {
      '@huggingface/transformers$': require.resolve('@huggingface/transformers')
    }
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        use: [
          {
            loader: 'ts-loader'
          }
        ]
      },
      {
        // #687: see scripts/webpack/transformersNodeLoader.cjs.
        test: /[\\/]@huggingface[\\/]transformers[\\/]dist[\\/]transformers\.node\.cjs$/,
        use: [{ loader: path.resolve(__dirname, 'scripts', 'webpack', 'transformersNodeLoader.cjs') }]
      }
    ]
  },
  plugins: [
    new CopyPlugin({
      patterns: [
        {
          // The Python backend lives outside this package (<repo>/backend/src)
          // and ships inside the VSIX at the same dist path as before. The
          // context keeps the glob relative: with an absolute `from` outside
          // the compiler context the ignore patterns stop matching and
          // __pycache__ leaks into the VSIX. A missing backend is an error
          // here, never a VSIX without its analyzers.
          context: path.resolve(__dirname, '..', '..', 'backend'),
          from: 'src',
          to: 'code_analysis/python',
          globOptions: {
            ignore: ['**/*.ts', '**/__pycache__/**'],
          },
          noErrorOnMissing: false
        },
        {
          // #687: ONNX Runtime's WebAssembly binary and the module that
          // instantiates it, beside the speech engine that loads them from disk.
          context: path.dirname(require.resolve('onnxruntime-web')),
          from: 'ort-wasm-simd-threaded.{wasm,mjs}',
          to: 'speech/[name][ext]',
          noErrorOnMissing: false
        },
        {
          // #1175: sherpa-onnx's WebAssembly build for Node and its offline
          // recognizer API, read from disk by the speech-to-text engine (its
          // .js finds the .wasm beside itself, so they are copied, not bundled).
          context: path.dirname(require.resolve('sherpa-onnx')),
          from: '{sherpa-onnx-wasm-nodejs.js,sherpa-onnx-wasm-nodejs.wasm,sherpa-onnx-asr.js}',
          to: 'speech/sherpa-onnx/[name][ext]',
          noErrorOnMissing: false
        }
        // templates/ and examples/ are NOT copied here: the runtime reads them
        // at <extensionPath>/templates and <extensionPath>/examples, which the
        // package.json `files` allowlist ships as they are. A dist/ copy would
        // only ship them twice (test/packaging/packagedLayout.test.cjs).
      ],
    }),
  ],
  // Source maps help the F5 dev flow; the packaged VSIX must not carry them
  // (extension.js.map alone is ~3.5 MB). scripts/package-vsix.mjs sets this
  // variable for the vsce run, whose vscode:prepublish hook re-runs webpack.
  devtool: process.env.CODEXR_NO_SOURCEMAPS ? false : 'nosources-source-map',
  // #687: transformers.js carries ONNX Runtime's browser build with a dynamic
  // require shim; the speech engine never reaches it (it runs the Node entry).
  ignoreWarnings: [
    { module: /[\\/]@huggingface[\\/]transformers[\\/]dist[\\/]transformers\.node\.cjs$/, message: /Critical dependency: require function is used/ },
  ],
  infrastructureLogging: {
    level: 'log',
  },
};

/**
 * #951: the "Dictate Prompt" webview's script: the shared dictation session
 * and microphone capture (src/core/voice/dictationBrowser.ts) for the
 * browser, as `window.CodeXRDictation`. A config of its own because the
 * extension's target is Node.
 * @type {import('webpack').Configuration}
 */
const webviewConfig = {
  name: 'webview',
  // After the extension's build, whose clean of dist/ keeps webview/ but must not race with it.
  dependencies: ['extension'],
  target: 'web',
  mode: 'none',
  entry: {
    dictation: './src/core/voice/dictationBrowser.ts',
    // #1028: experiment mode's participant screens, shared with the Code-XR IDE.
    experiment: { import: '../../packages/experiment-mode/src/view.js', library: { name: 'CodeXRExperiment', type: 'var' } }
  },
  output: {
    path: path.resolve(__dirname, 'dist', 'webview'),
    filename: '[name].js',
    library: { name: 'CodeXRDictation', type: 'var' },
    clean: true
  },
  resolve: { extensions: ['.ts', '.js'] },
  module: {
    rules: [{ test: /\.ts$/, exclude: /node_modules/, use: [{ loader: 'ts-loader' }] }]
  },
  devtool: false,
  infrastructureLogging: { level: 'log' },
};

module.exports = [config, webviewConfig];

