'use strict';

/**
 * A real KitRuntime over temporary folders, whose analyses take no Python:
 * each one registers a server that only notes what it is asked for, as the
 * core's launcher does with a real one. One per test file, as the core keeps
 * process-wide state (`node --test` runs each file in its own process).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadTs } = require('./loadTs.cjs');

const core = (relative) => loadTs(`../../vscode-extension/src/core/${relative}`);

/** A scene's server: what it was asked for, in order. */
function fakeServer(port, network) {
    const calls = [];
    return {
        calls,
        instance: {
            stop: async () => { calls.push(['stop']); },
            forceStop: () => {},
            createAuthenticatedBrowserUrl: (url) => url,
            openToNetwork: async (key, addresses, certificate) => {
                calls.push(['open', key, addresses, certificate]);
                return { port, certificate: certificate?.kind ?? 'generated', names: [], ...network.answer };
            },
            closeToNetwork: () => { calls.push(['close']); return true; },
            getConnectedParticipants: () => [],
        },
    };
}

/** `t` is any of the file's tests or `test.after`'s holder; `options` goes to the runtime. */
async function createRuntime(options = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-runtime-'));
    const root = path.join(base, 'project');
    fs.mkdirSync(root);
    const { HeadlessHost } = loadTs('host/headlessHost.ts');
    const { projectPaths } = loadTs('host/kitPaths.ts');
    const { KitRuntime } = loadTs('runtime/kitRuntime.ts');
    const { DEFAULT_KIT_SETTINGS } = loadTs('settings/kitSettings.ts');
    const { AnalysisOrchestrator } = core('analysis/analysisOrchestrator.ts');
    const { UnifiedSessionRegistry } = core('analysis/session/sessionRegistry.ts');
    const { getActiveServerRegistry } = core('server/registry/activeServerRegistry.ts');
    const { getLaunchNotifier } = core('server/launchNotifier.ts');

    const storageDir = path.join(base, 'home');
    const paths = projectPaths(storageDir, root);
    const host = new HeadlessHost({
        installRoot: base, mode: 'production', storageDir, workspaceStorageDir: paths.workspaceStorageDir, root,
        log: () => {}, interactive: false, openUrl: async () => true,
    });
    const runtime = new KitRuntime({ root, host, paths, settings: DEFAULT_KIT_SETTINGS, ...options });
    runtime.pythonReady = () => true;
    await runtime.status();

    const servers = [];
    const network = { answer: {} };
    const sessions = [];
    const registry = getActiveServerRegistry();
    UnifiedSessionRegistry.getInstance(null).getAllSessions = () => sessions;
    AnalysisOrchestrator.orchestrateAnalysis = async (target) => {
        const port = 4100 + servers.length;
        const server = fakeServer(port, network);
        servers.push(server);
        const analyses = path.join(paths.workspaceStorageDir, 'directoryAnalysis');
        fs.mkdirSync(analyses, { recursive: true });
        const outputPath = fs.mkdtempSync(path.join(analyses, 'analysis-'));
        fs.writeFileSync(path.join(outputPath, 'data.json'), JSON.stringify([{ filePath: 'a.py' }, { filePath: 'b.py' }]));
        const url = `http://localhost:${port}`;
        server.id = registry.registerServer({ port, url, launchMode: 'lateralPanel', certMode: 'http', timestamp: Date.now(), serverInstance: server.instance }).id;
        sessions.push({ id: `session-${port}`, serverId: server.id, outputPath, startTime: new Date(), targetPath: target, analysisMode: 'XR' });
        server.analysisDir = outputPath;
        await getLaunchNotifier().handleAutoOpening({}, url, undefined, 'lateralPanel', server.id);
    };
    return {
        runtime, root, paths, servers, network, registry, settings: DEFAULT_KIT_SETTINGS,
        analyze: (request = {}) => runtime.analyze({ path: null, depth: 'normal', open: false, setupPython: false, ...request }),
        close: async () => { await runtime.dispose(); fs.rmSync(base, { recursive: true, force: true }); },
    };
}

module.exports = { createRuntime, core };
