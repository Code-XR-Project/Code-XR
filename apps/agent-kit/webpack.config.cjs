//@ts-check
'use strict';

/**
 * The codexr command (#1102): one Node bundle, dist/codexr.js, with the
 * vscode-free core of apps/vscode-extension compiled in (the same way the
 * extension builds dist/codexr-mcp.js). The MCP App view's script and the
 * ext-apps SDK are inlined as text (#1106).
 */
const path = require('path');
const webpack = require('webpack');
const CopyPlugin = require('copy-webpack-plugin');

const extensionSrc = path.resolve(__dirname, '..', 'vscode-extension', 'src');

/**
 * The in-chat city (#1106) as one browser script (the ext-apps SDK included),
 * built first; the Node bundle below inlines it as text.
 * @type {import('webpack').Configuration}
 */
const view = {
  name: 'view',
  target: 'web',
  mode: 'production',
  entry: { cityView: './src/view/cityView.mjs' },
  output: { path: path.resolve(__dirname, 'dist', 'view'), filename: '[name].js', iife: true, clean: true },
  performance: { hints: false },
  devtool: false,
};

/** @type {import('webpack').Configuration} */
const node = {
  dependencies: ['view'],
  name: 'agent-kit',
  target: 'node',
  mode: 'none',
  entry: { codexr: './src/main.ts' },
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: '[name].js',
    chunkFilename: '[id].codexr.js',
    libraryTarget: 'commonjs2',
    clean: false,
  },
  // The core never loads vscode. The speech engine is the `speech` bundle
  // below, loaded from disk at run time, never part of codexr.js.
  externals: { vscode: 'commonjs vscode', '@huggingface/transformers': 'commonjs @huggingface/transformers' },
  resolve: {
    extensions: ['.ts', '.js'],
    alias: {
      '@codexr/core': path.join(extensionSrc, 'core'),
      '@codexr/platform': path.join(extensionSrc, 'platform'),
      '@codexr-kit-view': path.resolve(__dirname, 'dist', 'view'),
      '@codexr-kit-assets': path.resolve(__dirname, 'src', 'view'),
    },
  },
  module: {
    rules: [
      {
        oneOf: [
          { resourceQuery: /raw/, type: 'asset/source' },
          {
            test: /\.ts$/,
            exclude: /node_modules/,
            use: [{ loader: 'ts-loader', options: { transpileOnly: true, configFile: path.resolve(__dirname, 'tsconfig.json') } }],
          },
        ],
      },
    ],
  },
  plugins: [new webpack.BannerPlugin({ banner: '#!/usr/bin/env node', raw: true, entryOnly: true })],
  devtool: false,
};

/**
 * #1164, #1175: the local speech engines (speech-to-text on sherpa-onnx's
 * WebAssembly build, Code-XR's own voice on ONNX Runtime's; no native code),
 * the same sources and build as the extension's dist/speech
 * (apps/vscode-extension/webpack.config.js). The scene of /code-xr asks the
 * kit's server to transcribe every press of the microphone and to read every
 * answer aloud; without this folder both answer "unavailable". stagePlugin.cjs puts it at
 * runtime/dist/speech, where core/voice/localSpeech.ts and localVoice.ts look.
 * @type {import('webpack').Configuration}
 */
const speech = {
  name: 'speech',
  target: 'node',
  mode: 'none',
  entry: {
    recognizerEngine: path.join(extensionSrc, 'core', 'voice', 'recognizerEngine.ts'),
    voiceEngine: path.join(extensionSrc, 'core', 'voice', 'voiceEngine.ts'),
  },
  output: { path: path.resolve(__dirname, 'dist', 'speech'), filename: '[name].js', chunkFilename: '[id].speech.js', libraryTarget: 'commonjs2', clean: true },
  resolve: {
    extensions: ['.ts', '.js'],
    alias: { '@huggingface/transformers$': require.resolve('@huggingface/transformers') },
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        use: [{ loader: 'ts-loader', options: { transpileOnly: true, configFile: path.resolve(__dirname, 'tsconfig.json') } }],
      },
      {
        test: /[\\/]@huggingface[\\/]transformers[\\/]dist[\\/]transformers\.node\.cjs$/,
        use: [{ loader: path.resolve(__dirname, '..', 'vscode-extension', 'scripts', 'webpack', 'transformersNodeLoader.cjs') }],
      },
    ],
  },
  plugins: [
    new CopyPlugin({
      patterns: [
        { context: path.dirname(require.resolve('onnxruntime-web')), from: 'ort-wasm-simd-threaded.{wasm,mjs}', to: '[name][ext]', noErrorOnMissing: false },
        {
          context: path.dirname(require.resolve('sherpa-onnx')),
          from: '{sherpa-onnx-wasm-nodejs.js,sherpa-onnx-wasm-nodejs.wasm,sherpa-onnx-asr.js}',
          to: 'sherpa-onnx/[name][ext]',
          noErrorOnMissing: false,
        },
      ],
    }),
  ],
  ignoreWarnings: [{ module: /[\\/]@huggingface[\\/]transformers[\\/]dist[\\/]transformers\.node\.cjs$/, message: /Critical dependency: require function is used/ }],
  performance: { hints: false },
  devtool: false,
};

module.exports = [view, node, speech];
