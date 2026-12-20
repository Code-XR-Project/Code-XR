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
  // The core never loads vscode; the voice engine's optional transformers
  // import is only reached from a scene's speech request, which the kit
  // does not serve (no local speech models here).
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

module.exports = [view, node];
