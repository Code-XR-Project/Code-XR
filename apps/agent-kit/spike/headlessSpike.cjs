'use strict';

/**
 * K0 spike (#1101): run a Code-XR folder analysis and serve its XR scene from
 * a plain Node process, with no editor. Loads the core compiled by
 * `npm run compile-tests` (apps/vscode-extension/out) and gives it a minimal
 * host. Findings: ../docs/k0-spike.md.
 *
 *   node apps/agent-kit/spike/headlessSpike.cjs --target <folder> [--yes]
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const extensionRoot = path.resolve(__dirname, '..', '..', 'vscode-extension');
const out = (rel) => require(path.join(extensionRoot, 'out', rel));

const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);

const target = path.resolve(arg('target', process.cwd()));
const storage = path.resolve(arg('storage', path.join(os.homedir(), '.codexr-spike')));
fs.mkdirSync(storage, { recursive: true });

const stateFile = path.join(storage, 'state.json');
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
const globalState = {
    get: (key, fallback) => (key in state ? state[key] : fallback),
    update: async (key, value) => { state[key] = value; fs.writeFileSync(stateFile, JSON.stringify(state, null, 2)); },
};
const noop = { dispose() {} };
const host = {
    paths: { installRoot: extensionRoot, globalStorageDir: storage, workspaceStorageDir: undefined, mode: 'development' },
    globalState,
    notifier: {
        notify: async (severity, message) => { console.error(`[${severity}] ${message}`); return undefined; },
        confirm: async (message, options) => {
            console.error(`[confirm] ${message}${options.detail ? `\n  ${options.detail}` : ''}`);
            return flag('yes') ? options.actions[0] : undefined;
        },
        status: (message) => { console.error(`[status] ${message}`); return noop; },
        createStatusIndicator: () => ({ text: '', show() {}, hide() {}, dispose() {} }),
    },
    withProgress: async (options, task) => {
        console.error(`[progress] ${options.title}`);
        return task({ report: (v) => v.message && console.error(`  ${v.message}`) },
            { isCancellationRequested: false, onCancellationRequested: () => noop });
    },
    prompt: async () => undefined,
    clipboardWrite: async () => {},
    openExternal: async (url) => { console.error(`[open] ${url}`); return true; },
    workspaceFolders: () => [target],
    signal: () => {},
};

async function main() {
    const started = Date.now();
    out('core/host/hostRegistry.js').initializeHost(host);
    const context = {
        extensionPath: extensionRoot,
        extensionMode: 2,
        globalStorageUri: { fsPath: storage },
        storageUri: { fsPath: path.join(storage, 'workspace') },
        globalState,
        subscriptions: [],
    };
    out('core/analysis/configuration/analysisConfigurationStorage.js').AnalysisConfigurationStorage.initialize(context);
    out('core/collaboration/collaborationProfileManager.js').CollaborationProfileManager.initialize(context);
    out('core/server/serverControl.js').ServerControl.initialize(context);

    let resolveUrl;
    const served = new Promise((resolve) => { resolveUrl = resolve; });
    out('core/server/launchNotifier.js').setLaunchNotifier({
        warnHttpsOverriddenForPanel() {},
        notifyPortChanged: (requested, final) => console.error(`[port] ${requested} busy, using ${final}`),
        handleAutoOpening: async (_settings, url, _html, _mode, serverId) => resolveUrl({ url, serverId }),
    });
    const { ServerSettingsManager } = out('core/server/serverSettingsManager.js');
    const settings = ServerSettingsManager.getInstance(context);
    await settings.ensureInitialized();
    const current = settings.getServerSettings();
    await settings.updateServerSettings({
        launch: { ...current.launch, openMode: 'lateralPanel', autoOpen: true },
        remoteAccess: { ...current.remoteAccess, enabled: false, enabledByDefaultApplied: true },
    });

    const { VenvManager } = out('core/python-env/venvManager.js');
    const venv = new VenvManager(context);
    const venvStart = Date.now();
    await venv.initializeEnvironment();
    console.error(`[spike] python env ready in ${((Date.now() - venvStart) / 1000).toFixed(1)} s`);

    const { AnalysisOrchestrator } = out('core/analysis/analysisOrchestrator.js');
    await AnalysisOrchestrator.orchestrateAnalysis(target, 'XR', 'directory', context, true);
    const { url, serverId } = await served;
    console.log(JSON.stringify({ url, serverId, seconds: (Date.now() - started) / 1000 }));
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
