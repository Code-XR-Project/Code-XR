// Vite configurations of the IDE's bundles, shared by build.mjs and dev.mjs so
// development and production bundle the same way.
//
//   out/sidecar/index.cjs        the Node sidecar (#482): the IDE's services on the Node the
//                                installers ship, talking to the Rust core (src-tauri) over stdio
//   out/renderer/                renderer (browser, served by the core from codexr://app/)
//   out/bridge/index.js          window.codexr for the main webview (an IIFE the Rust core injects)
//   out/sceneBridge/index.js     CodeXRHostBridge for the scene view (an IIFE the Rust core injects)
//   out/previewPicker/index.js   the element picker of the local preview (#949, an IIFE the Rust core injects)
//   out/codexrMcp/index.cjs      the Code-XR MCP server for external agents (AF10; a Node child process)
//   out/extensionHost/index.cjs  extension host (#259: a Node child process of the sidecar)
//   out/localAgent/index.cjs     the local-model ACP agent (#312: a Node child process per chat)
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const IDE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT_DIR = path.join(IDE_ROOT, 'out');
/**
 * The extension's vscode-free core (#13), bundled into the sidecar from
 * source. Type-checked through declarations: see scripts/coreTypes.mjs.
 */
export const CORE_SRC = path.resolve(IDE_ROOT, '..', 'vscode-extension', 'src', 'core');
/** #174: the core's logging (its sink) lives beside it, in the extension's platform layer. */
export const LOGGING_SRC = path.resolve(IDE_ROOT, '..', 'vscode-extension', 'src', 'platform', 'logging');
/** #311: local models (presets, discovery, agent loop), shared with the VS Code extension. Pure TypeScript, bundled from source. */
export const LOCAL_MODELS_SRC = path.resolve(IDE_ROOT, '..', '..', 'packages', 'local-models', 'src');
/** #709: the MCP server catalogue and the config import parser, shared with the VS Code extension. Plain JS + declarations, bundled from source. */
export const MCP_CONFIG_SRC = path.resolve(IDE_ROOT, '..', '..', 'packages', 'mcp-config', 'src');
/** #714: user preferences shared with the VS Code extension (keys, defaults, validation). Plain JS + declarations, bundled from source. */
export const USER_PREFERENCES_SRC = path.resolve(IDE_ROOT, '..', '..', 'packages', 'user-preferences', 'src');
/** #1025: experiment mode (study logic, controller and screens), shared with the VS Code extension. Plain JS + declarations, bundled from source. */
export const EXPERIMENT_MODE_SRC = path.resolve(IDE_ROOT, '..', '..', 'packages', 'experiment-mode', 'src');

const BUILTIN_EXTERNALS = [...builtinModules, ...builtinModules.map((m) => `node:${m}`)];

/** @param {'codexrMcp' | 'extensionHost' | 'localAgent' | 'sidecar'} target @param {{ dev?: boolean }} [opts] */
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
                // Everything but Node's own modules is bundled in, so out/ is self-contained.
                external: BUILTIN_EXTERNALS,
                output: { format: 'cjs', entryFileNames: 'index.cjs' },
            },
        },
        ssr: { noExternal: true },
        resolve: { alias: [{ find: /^@codexr\/core\//, replacement: `${CORE_SRC}/` }, { find: /^@codexr\/logging\//, replacement: `${LOGGING_SRC}/` }, { find: /^@codexr\/local-models\//, replacement: `${LOCAL_MODELS_SRC}/` }, { find: /^@codexr\/mcp-config\//, replacement: `${MCP_CONFIG_SRC}/` }, { find: /^@codexr\/user-preferences\//, replacement: `${USER_PREFERENCES_SRC}/` }, { find: /^@codexr\/experiment-mode\//, replacement: `${EXPERIMENT_MODE_SRC}/` }] },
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

/** #949: the local preview's element picker, injected into the preview webview by the core (src-tauri/src/preview.rs). */
export function previewPickerConfig(opts = {}) {
    const config = bridgeConfig(opts);
    return {
        ...config,
        build: {
            ...config.build,
            outDir: path.join(OUT_DIR, 'previewPicker'),
            lib: { entry: path.join(IDE_ROOT, 'src', 'previewPicker', 'index.ts'), formats: ['iife'], name: 'codexrPreviewPicker', fileName: () => 'index.js' },
        },
        // The picker itself is the shared core's, the one the VS Code extension injects too.
        resolve: { alias: [{ find: /^@codexr\/core\/agent-prompts\//, replacement: `${CORE_SRC}/agent-prompts/` }] },
    };
}

/**
 * #487: the engines the renderer runs on. WebView2's evergreen runtime is
 * Chromium 140 or newer; WKWebView and WebKitGTK are WebKit, so the syntax is
 * lowered and the CSS prefixed (`-webkit-user-select`, `-webkit-backdrop-filter`...)
 * for Safari 16's WebKit: the floor is macOS 12, whose system WebKit is
 * Safari 16 or newer once updated (WebKitGTK 2.40 and later are newer still).
 */
export const RENDERER_TARGETS = ['chrome140', 'safari16'];

/**
 * #499: Monaco's main entry (`monaco-editor`, editor.main.js) brings `monaco.lsp`,
 * a bundled LSP client of 125 KB that the IDE never uses (its language
 * features go through lsp/languageClient.ts and the sidecar). It is
 * evaluated with the rest of the editor's chunks on every first file open,
 * on JavaScriptCore with no code cache across launches: it is left out, and
 * `monaco.lsp` is an empty namespace.
 */
export const MONACO_LSP_CLIENT = /monaco-editor[\\/]esm[\\/]external[\\/]monaco-lsp-client[\\/]out[\\/]index\.js$/;
const EMPTY_LSP_CLIENT = '\0codexr-empty-monaco-lsp-client';

function withoutMonacoLspClient() {
    return {
        name: 'codexr-without-monaco-lsp-client',
        enforce: 'pre',
        async resolveId(source, importer, options) {
            if (!source.includes('monaco-lsp-client')) {
                return null;
            }
            const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
            return resolved && MONACO_LSP_CLIENT.test(resolved.id) ? EMPTY_LSP_CLIENT : null;
        },
        load(id) {
            return id === EMPTY_LSP_CLIENT ? 'export {};' : null;
        },
    };
}

/**
 * #518: Monaco's entry (`monaco-editor` → esm/vs/index.js) imports every editor
 * contribution for its side effect, and so does esm/vs/internal/common/workers.js,
 * which the CSS, HTML, JSON and TypeScript modes load: both are stripped (strip
 * only the entry and the modes bring all of it back in a chunk of their own).
 * These the IDE never uses: no inline
 * completion provider is registered anywhere (renderer or extension host), the
 * GPU renderer, middle-click scrolling, placeholder text, section headers and the
 * floating menu are off by default and never turned on, and the standalone
 * actions (Inspect Tokens, the high-contrast toggle, the iPad keyboard button,
 * in-place replace, the long-lines and line-terminator prompts, the inline
 * progress bar) are not reachable from the IDE. JavaScriptCore parses the whole
 * chunk on every launch with no code cache, so they are dropped from the entry.
 * A module another contribution imports still comes in through that import (part
 * of the inline-completion model does, through suggest and hover): only the
 * side-effect line goes. The colour picker stays (CSS files use it).
 */
export const MONACO_CONTRIBUTION_HOSTS = /monaco-editor[\\/]esm[\\/]vs[\\/](?:index|internal[\\/]common[\\/]workers)\.js$/;
/** Paths under monaco-editor/esm/vs/. */
export const MONACO_UNUSED_CONTRIBUTIONS = [
    'editor/contrib/floatingMenu/browser/floatingMenu.contribution.js',
    'editor/contrib/gpu/browser/gpuActions.js',
    'editor/contrib/inlineCompletions/browser/inlineCompletions.contribution.js',
    'editor/contrib/inlineProgress/browser/inlineProgress.js',
    'editor/contrib/inPlaceReplace/browser/inPlaceReplace.js',
    'editor/standalone/browser/inspectTokens/inspectTokens.js',
    'editor/standalone/browser/iPadShowKeyboard/iPadShowKeyboard.js',
    'editor/contrib/longLinesHelper/browser/longLinesHelper.js',
    'editor/contrib/middleScroll/browser/middleScroll.contribution.js',
    'editor/contrib/placeholderText/browser/placeholderText.contribution.js',
    'editor/contrib/sectionHeaders/browser/sectionHeaders.js',
    'editor/standalone/browser/toggleHighContrast/toggleHighContrast.js',
    'editor/contrib/unusualLineTerminators/browser/unusualLineTerminators.js',
];

/**
 * Drops the side-effect imports of MONACO_UNUSED_CONTRIBUTIONS from one of the
 * MONACO_CONTRIBUTION_HOSTS (`import './editor/…';` in index.js,
 * `import '../../editor/…';` in internal/common/workers.js). Throws when one is
 * missing, so a Monaco upgrade that renames a contribution fails the build
 * instead of quietly shipping it again.
 * @param {string} code @param {string} [file] named in the error
 */
export function stripUnusedMonacoContributions(code, file = 'monaco-editor') {
    let stripped = code;
    for (const contribution of MONACO_UNUSED_CONTRIBUTIONS) {
        const line = [`import './${contribution}';`, `import '../../${contribution}';`].find((candidate) => stripped.includes(candidate));
        if (!line) {
            throw new Error(`${file} no longer imports ${contribution}: update MONACO_UNUSED_CONTRIBUTIONS (scripts/viteConfigs.mjs).`);
        }
        stripped = stripped.replace(line, '');
    }
    return stripped;
}

function withoutUnusedMonacoContributions() {
    return {
        name: 'codexr-without-unused-monaco-contributions',
        enforce: 'pre',
        transform(code, id) {
            const file = id.split('?')[0];
            return MONACO_CONTRIBUTION_HOSTS.test(file) ? { code: stripUnusedMonacoContributions(code, file), map: null } : null;
        },
    };
}

/**
 * #499: modules the window's entry and the views loaded later both use. They
 * go in one chunk with what they import (the texts in theirs): each on its
 * own, the first load asks for a file of a hundred bytes per utility.
 */
const FIRST_LOAD_CHUNKS = [
    { name: 'i18n', test: /src[\\/]shared[\\/]i18n[\\/]/, priority: 1 },
    { name: 'settings', test: /src[\\/](?:renderer[\\/]dom|shared[\\/](?:api|defaultKeybindings|errorText|records|settings))\.ts$/ },
];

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
            rolldownOptions: { output: { codeSplitting: { groups: FIRST_LOAD_CHUNKS } } },
        },
        plugins: [withoutMonacoLspClient(), withoutUnusedMonacoContributions()],
        // #173/#178: the pure, dependency-free metric logic of the core is
        // shared with the VS Code extension; the rest of the core stays in the sidecar.
        resolve: { alias: [
            // #311: the local-model presets and endpoint rules, for the add-local-model form.
            { find: /^@codexr\/local-models\//, replacement: `${LOCAL_MODELS_SRC}/` },
            // #709: the MCP catalogue and the JSON import parser, for the MCP panel.
            { find: /^@codexr\/mcp-config\//, replacement: `${MCP_CONFIG_SRC}/` },
            // #714: the shared user preferences (the Voice settings).
            { find: /^@codexr\/user-preferences\//, replacement: `${USER_PREFERENCES_SRC}/` },
            // #1027: the experiment screens (the renderer shows them; the controller runs in the sidecar).
            { find: /^@codexr\/experiment-mode\//, replacement: `${EXPERIMENT_MODE_SRC}/` },
            { find: /^@codexr\/core\/metrics\//, replacement: `${CORE_SRC}/metrics/` },
            // #19: the QR code of the headset address, shared with the extension.
            { find: /^@codexr\/core\/xr\//, replacement: `${CORE_SRC}/xr/` },
            // #398: the analysable file extensions (a dependency-free table), for the analysis menus.
            { find: /^@codexr\/core\/analysis\/languages\//, replacement: `${CORE_SRC}/analysis/languages/` },
            // #514: the "Ask agent" prompt templates (pure, type-only imports of core/metrics).
            { find: /^@codexr\/core\/agent-prompts\//, replacement: `${CORE_SRC}/agent-prompts/` },
            // #521: per-hunk review and the review-comment prompt (pure, no imports).
            { find: /^@codexr\/core\/agent-review\//, replacement: `${CORE_SRC}/agent-review/` },
            // #530: the agent board's columns, card order, latest step and arrow keys (pure, no imports).
            { find: /^@codexr\/core\/agent-board\//, replacement: `${CORE_SRC}/agent-board/` },
            { find: /^@codexr\/core\/agent-connections\//, replacement: `${CORE_SRC}/agent-connections/` },
            // #538: chat search matching and highlights (pure, no imports).
            { find: /^@codexr\/core\/agent-transcript\//, replacement: `${CORE_SRC}/agent-transcript/` },
            // #950: automations' triggers, schedule and prompt templates (pure, imports core/metrics only).
            { find: /^@codexr\/core\/automations\//, replacement: `${CORE_SRC}/automations/` },
            // #548: the avatar gallery (previews of the scene's avatar model) and its arrow keys, shared
            // with the extension's picker. One module only: the rest of core/collaboration needs Node.
            { find: /^@codexr\/core\/collaboration\/avatarGallery$/, replacement: `${CORE_SRC}/collaboration/avatarGallery.ts` },
            // #1005: the suggested questions of "Ask This File" (pure, no imports).
            { find: /^@codexr\/core\/agent-context\/building-talk\/questionIntent$/, replacement: `${CORE_SRC}/agent-context/building-talk/questionIntent.ts` },
            // #951: dictation in the chat composer: the session, the microphone capture and the text rules (pure; their only
            // import is the speech protocol beside them). The rest of core/voice needs Node.
            { find: /^@codexr\/core\/voice\/(dictationSession|dictationCapture|dictationText)$/, replacement: `${CORE_SRC}/voice/$1.ts` },
        ] },
    };
}
