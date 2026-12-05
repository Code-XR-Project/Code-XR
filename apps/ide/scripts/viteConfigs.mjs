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
//
// The Tauri build (#480-#483, scripts/tauri.mjs) adds three more:
//   out/sidecar/index.cjs   the Node sidecar: the main process's services on plain Node,
//                           with src/main/host/desktop.ts swapped for src/sidecar/tauriHost.ts
//   out/bridge/index.js     window.codexr for the Tauri webview (an IIFE the Rust core injects)
//   out/sceneBridge/index.js  CodeXRHostBridge for the Tauri scene view (an IIFE the Rust core injects)
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePath } from 'vite';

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

const BUILTIN_EXTERNALS = [...builtinModules, ...builtinModules.map((m) => `node:${m}`)];
const NODE_EXTERNALS = ['electron', /^electron\//, ...BUILTIN_EXTERNALS];
/**
 * Native modules cannot be bundled: they load their compiled `.node` file
 * from their own package folder at run time. node-pty (#137, the terminal)
 * stays a plain `require('node-pty')` of the main process, resolved from
 * node_modules; it uses N-API, so the same binary loads in Node and Electron.
 */
const MAIN_NATIVE_EXTERNALS = ['node-pty'];

/** #482: the seam the sidecar build swaps (see src/main/host/desktop.ts). */
const DESKTOP_SEAM = path.join(IDE_ROOT, 'src', 'main', 'host', 'desktop.ts');
// Vite's own spelling of the id (forward slashes): with Windows backslashes the seam and
// the sidecar's `./tauriHost.ts` were two modules, so ipc.ts registered its handlers in a
// second copy whose map nobody read ("No handler registered", Windows only).
const TAURI_HOST = normalizePath(path.join(IDE_ROOT, 'src', 'sidecar', 'tauriHost.ts'));

/**
 * The sidecar's resolver: the desktop seam resolves to the Tauri host, and a
 * direct `electron` import anywhere in the bundle fails the build (it would
 * bundle the npm package's path stub and break at run time).
 */
function tauriSeamPlugin() {
    return {
        name: 'codexr-tauri-desktop-seam',
        enforce: 'pre',
        resolveId(source, importer) {
            if (source === 'electron' || source.startsWith('electron/')) {
                throw new Error(`The sidecar cannot import ${source} (from ${importer}): import src/main/host/desktop.ts instead.`);
            }
            if (importer && source.endsWith('host/desktop.ts') && path.resolve(path.dirname(importer), source) === DESKTOP_SEAM) {
                return TAURI_HOST;
            }
            return null;
        },
    };
}

/** @param {'main' | 'preload' | 'scenePreload' | 'codexrMcp' | 'extensionHost' | 'localAgent' | 'sidecar'} target @param {{ dev?: boolean }} [opts] */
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
                external: target === 'main' ? [...NODE_EXTERNALS, ...MAIN_NATIVE_EXTERNALS]
                    // #482: no electron in the sidecar, not even as an external (tauriSeamPlugin rejects it).
                    : target === 'sidecar' ? [...BUILTIN_EXTERNALS, ...MAIN_NATIVE_EXTERNALS] : NODE_EXTERNALS,
                output: { format: 'cjs', entryFileNames: 'index.cjs' },
            },
        },
        ssr: { noExternal: true },
        plugins: target === 'sidecar' ? [tauriSeamPlugin()] : [],
        resolve: { alias: [{ find: /^@codexr\/core\//, replacement: `${CORE_SRC}/` }, { find: /^@codexr\/logging\//, replacement: `${LOGGING_SRC}/` }, { find: /^@codexr\/local-models\//, replacement: `${LOCAL_MODELS_SRC}/` }] },
    };
}

/**
 * #481: the Tauri bridge, one IIFE with no exports, injected by the Rust core
 * before the page's scripts. WebKit (macOS, Linux) runs it too: ES2022.
 * @param {{ dev?: boolean }} [opts]
 */
export function bridgeConfig(opts = {}) {
    return {
        configFile: false,
        root: IDE_ROOT,
        logLevel: 'warn',
        mode: opts.dev ? 'development' : 'production',
        build: {
            outDir: path.join(OUT_DIR, 'bridge'),
            emptyOutDir: true,
            target: 'es2022',
            minify: false,
            sourcemap: false,
            lib: { entry: path.join(IDE_ROOT, 'src', 'bridge', 'index.ts'), formats: ['iife'], name: 'codexrBridge', fileName: () => 'index.js' },
        },
    };
}

/**
 * #483: the scene view's bridge in the Tauri build, one IIFE with no exports,
 * injected by the Rust core into the scene webview before the analysis page's
 * scripts. The three engines run it: ES2022.
 * @param {{ dev?: boolean }} [opts]
 */
export function sceneBridgeConfig(opts = {}) {
    const config = bridgeConfig(opts);
    return {
        ...config,
        build: {
            ...config.build,
            outDir: path.join(OUT_DIR, 'sceneBridge'),
            lib: { entry: path.join(IDE_ROOT, 'src', 'sceneBridge', 'index.ts'), formats: ['iife'], name: 'codexrSceneBridge', fileName: () => 'index.js' },
        },
    };
}

/**
 * #487: the engines the renderer runs on. Electron 45 is Chromium 140 (so is
 * WebView2's evergreen runtime, or newer); WKWebView and WebKitGTK are WebKit,
 * so the syntax is lowered and the CSS prefixed (`-webkit-user-select`,
 * `-webkit-backdrop-filter`...) for Safari 16's WebKit: Electron 45's floor
 * is macOS 12, whose system WebKit is Safari 16 or newer once updated
 * (WebKitGTK 2.40 and later are newer still).
 */
export const RENDERER_TARGETS = ['chrome140', 'safari16'];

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
            target: RENDERER_TARGETS,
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
