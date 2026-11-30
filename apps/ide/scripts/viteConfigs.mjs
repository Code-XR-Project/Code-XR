// Vite configurations for the three Electron targets, shared by build.mjs
// and dev.mjs so development and production bundle the same way.
//
//   out/main/index.cjs      main process   (Node, CommonJS)
//   out/preload/index.cjs   preload        (sandboxed: may only require 'electron')
//   out/renderer/           renderer       (browser, served from codexr://app/)
//   out/codexrMcp/index.cjs the Code-XR MCP server for external agents (AF10;
//                           a separate process run with ELECTRON_RUN_AS_NODE)
//   out/extensionHost/index.cjs  extension host (#259: a Node child process on Electron's own Node)
//   out/localAgent/index.cjs     the local-model ACP agent (#312: a child process per chat, ELECTRON_RUN_AS_NODE)
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const IDE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT_DIR = path.join(IDE_ROOT, 'out');
/**
 * The extension's vscode-free core (#13), bundled into the main process from
 * source. Type-checked through declarations: see scripts/coreTypes.mjs.
 */
export const CORE_SRC = path.resolve(IDE_ROOT, '..', 'vscode-extension', 'src', 'core');
/** #174: the core's logging (its sink) lives beside it, in the extension's platform layer. */
export const LOGGING_SRC = path.resolve(IDE_ROOT, '..', 'vscode-extension', 'src', 'platform', 'logging');
/** #311: local models (presets, discovery, agent loop), shared with the VS Code extension. Pure TypeScript, bundled from source. */
export const LOCAL_MODELS_SRC = path.resolve(IDE_ROOT, '..', '..', 'packages', 'local-models', 'src');

const NODE_EXTERNALS = ['electron', /^electron\//, ...builtinModules, ...builtinModules.map((m) => `node:${m}`)];
/**
 * Native modules cannot be bundled: they load their compiled `.node` file
 * from their own package folder at run time. node-pty (#137, the terminal)
 * stays a plain `require('node-pty')` of the main process, resolved from
 * node_modules; it uses N-API, so the same binary loads in Node and Electron.
 */
const MAIN_NATIVE_EXTERNALS = ['node-pty'];

/** @param {'main' | 'preload' | 'scenePreload' | 'codexrMcp' | 'extensionHost' | 'localAgent'} target @param {{ dev?: boolean }} [opts] */
export function nodeTargetConfig(target, opts = {}) {
    return {
        configFile: false,
        root: IDE_ROOT,
        logLevel: 'warn',
        mode: opts.dev ? 'development' : 'production',
        build: {
            outDir: path.join(OUT_DIR, target),
            emptyOutDir: true,
            target: 'node22',
            minify: false,
            sourcemap: opts.dev ? 'inline' : false,
            ssr: path.join(IDE_ROOT, 'src', target, 'index.ts'),
            rolldownOptions: {
                // A sandboxed preload cannot load local files: everything but
                // electron itself must be bundled in. The main process follows
                // the same rule so out/ is self-contained, native modules aside.
                external: target === 'main' ? [...NODE_EXTERNALS, ...MAIN_NATIVE_EXTERNALS] : NODE_EXTERNALS,
                output: { format: 'cjs', entryFileNames: 'index.cjs' },
            },
        },
        ssr: { noExternal: true },
        resolve: { alias: [{ find: /^@codexr\/core\//, replacement: `${CORE_SRC}/` }, { find: /^@codexr\/logging\//, replacement: `${LOGGING_SRC}/` }, { find: /^@codexr\/local-models\//, replacement: `${LOCAL_MODELS_SRC}/` }] },
    };
}

/** @param {{ dev?: boolean }} [opts] */
export function rendererConfig(opts = {}) {
    return {
        configFile: false,
        root: path.join(IDE_ROOT, 'src', 'renderer'),
        base: './',
        logLevel: opts.dev ? 'info' : 'warn',
        mode: opts.dev ? 'development' : 'production',
        build: {
            outDir: path.join(OUT_DIR, 'renderer'),
            emptyOutDir: true,
            target: 'chrome140',
            sourcemap: false,
        },
        server: { host: '127.0.0.1', port: 5174, strictPort: false },
        // #173/#178: the pure, dependency-free metric logic of the core is
        // shared with the VS Code extension; the rest of the core stays in main.
        resolve: { alias: [
            // #311: the local-model presets and endpoint rules, for the add-local-model form.
            { find: /^@codexr\/local-models\//, replacement: `${LOCAL_MODELS_SRC}/` },
            { find: /^@codexr\/core\/metrics\//, replacement: `${CORE_SRC}/metrics/` },
            // #19: the QR code of the headset address, shared with the extension.
            { find: /^@codexr\/core\/xr\//, replacement: `${CORE_SRC}/xr/` },
            // #398: the analysable file extensions (a dependency-free table), for the analysis menus.
            { find: /^@codexr\/core\/analysis\/languages\//, replacement: `${CORE_SRC}/analysis/languages/` },
        ] },
    };
}
