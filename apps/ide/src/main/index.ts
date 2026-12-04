import { app, BrowserWindow, nativeTheme } from './host/desktop.ts';
import fs from 'node:fs';
import path from 'node:path';
import { applyProcessHardening } from './hardening.ts';
import { registerAppSchemeAsPrivileged, serveRenderer } from './appProtocol.ts';
import { serveWebviews } from './extensions/webviewServer.ts';
import { registerIpcHandlers } from './ipc.ts';
import { ExtensionHostManager } from './extensions/extensionHostManager.ts';
import { ExtensionsService } from './extensions/extensionsService.ts';
import { fileStorage, memoryStorage, SettingsService } from './settings/settingsService.ts';
import { KeybindingsService } from './settings/keybindingsService.ts';
import { KEYBINDINGS_FILE_NAME } from '../shared/keybindings.ts';
import { applyColorTheme } from './settings/theme.ts';
import { OutputService } from './outputPanel/outputService.ts';
import { CLAUDE_REMOTE_CONTROL_SETTING, COLOR_THEME_SETTING, formatSettingsFile } from '../shared/settings.ts';
import { startCore, type CoreServices } from './core/coreRuntime.ts';
import { installApplicationMenu, setAboutDependencies } from './menu.ts';
import { checkForUpdates } from './updates/updateCheck.ts';
import { canRepair, describeDependencies, formatDependencies } from './dependencies/dependencyReport.ts';
import { createMainWindow } from './window.ts';
import { decideDisplayLanguage, withLocale } from './displayLanguage.ts';
import { getLocale, LOCALE_SETTING } from '../shared/i18n/i18n.ts';
import { runSmoke, SMOKE_FLAG, SMOKE_RESULT_PREFIX } from './smoke.ts';
import { BENCH_FLAG, BENCH_QUERY_PARAMETER } from './bench.ts';
import { probeProgramInput } from './smokeProgramInput.ts';
import { initWorkspaceTrust } from './trust/workspaceTrust.ts';
import { JsonKeyValueStore } from './core/jsonStore.ts';
import { APP_ORIGIN, trustedOrigins } from './security.ts';
import { log } from './log.ts';
import { IPC_EVENTS } from '../shared/api.ts';
import { folderArgument } from './workspace/workspacePath.ts';
import { initRecentFolders, openRecentFolder, recentFolderList, setWorkspace } from './workspace/workspaceWindows.ts';
import { chooseStartupFolder } from './workspace/startupFolder.ts';
import { createTerminalHost, type TerminalHost } from './terminal/terminalHost.ts';
import { startAgents, type AgentServices } from './agents/agentsRuntime.ts';
import { startAgentSessions, type AgentSessionsRuntime } from './agentSessions/agentSessionsRuntime.ts';
import { setScenePreloadPath } from './analysis/sceneView.ts';
import { appIconPath } from './appIcon.ts';
import { createLspHost, type LspHost } from './lsp/lspHost.ts';
import { stopAllDebugSessions } from './debug/debugHost.ts';

// Layout of the build output (see scripts/build.mjs): out/main/index.cjs is
// this file, next to out/preload/index.cjs and out/renderer/.
const OUT_DIR = path.resolve(__dirname, '..');
const PRELOAD_PATH = path.join(OUT_DIR, 'preload', 'index.cjs');
/** #16: the scene view's own preload (only `CodeXRHostBridge.openInEditor`). */
const SCENE_PRELOAD_PATH = path.join(OUT_DIR, 'scenePreload', 'index.cjs');
/**
 * #259: the extension host, a Node child process per window. Installers
 * unpack it from the asar archive (electron-builder.config.cjs) so it runs
 * from a real file, like the TypeScript language server.
 */
const EXTENSION_HOST_PATH = unpackedPath(path.join(OUT_DIR, 'extensionHost', 'index.cjs'));
const RENDERER_DIR = path.join(OUT_DIR, 'renderer');

// The dev server is honoured only from an unpackaged build, so an installed
// IDE can never be pointed at another origin through the environment.
const devServerUrl = app.isPackaged ? undefined : process.env.CODEXR_IDE_DEV_SERVER_URL || undefined;
const devServerOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;
const isDevelopment = devServerUrl !== undefined;
const isSmoke = process.argv.includes(SMOKE_FLAG);
const isBench = process.argv.includes(BENCH_FLAG);

const origins = trustedOrigins(devServerOrigin);

registerAppSchemeAsPrivileged();
applyProcessHardening(origins, devServerOrigin);

if (!isSmoke && !isBench && !app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        const [win] = BrowserWindow.getAllWindows();
        if (win) {
            if (win.isMinimized()) { win.restore(); }
            win.focus();
        }
    });
    app.whenReady().then(start).catch((error: unknown) => {
        log.error('Startup failed.', error);
        app.exit(1);
    });
}

// #137: every pty dies with the app. `app.exit` (the smoke run) skips
// will-quit, so that path kills them itself.
let terminals: TerminalHost | null = null;
// A12: MCP server processes likewise.
let agentServices: AgentServices | null = null;
// AF1: coding agents (one process per chat) likewise; their chats are written first.
let agentSessions: AgentSessionsRuntime | null = null;
// #21: so do the language servers.
let languageServers: LspHost | null = null;
app.on('will-quit', () => {
    void terminals?.killAll();
    void agentServices?.mcp.closeAll();
    void agentSessions?.service.stopAll();
    void languageServers?.stopAll();
    // #180: debug sessions end their adapter and their program.
    void stopAllDebugSessions();
});

async function start(): Promise<void> {
    // #174: the Output panel collects from the first line on.
    const output = new OutputService();
    output.install();
    nativeTheme.themeSource = 'system';
    if (!isDevelopment) {
        serveRenderer(RENDERER_DIR);
    }
    // #261: extensions' webviews, in development too (the dev server serves only the workbench).
    serveWebviews();
    const terminalHost = createTerminalHost({ isSmoke });
    terminals = terminalHost;
    setScenePreloadPath(SCENE_PRELOAD_PATH);
    // macOS shows the dock icon, not the window's: the Code-XR logo there too.
    app.dock?.setIcon(appIconPath());
    const core = startCore({ isSmoke });
    setAboutDependencies({
        async describe() {
            const [python, parsers, cloudflared] = await Promise.all([core.python.status(), core.python.parsersStatus(), core.cloudflared.status()]);
            return { text: formatDependencies(describeDependencies(python, parsers, cloudflared)), repairable: canRepair(python, cloudflared) };
        },
        repair: () => void installDependencies(core),
    });
    // #18: the user's settings; the smoke run keeps its own in memory.
    // #403, CI12: no launch animation and no welcome tour over the smoke run's probes.
    const settings = new SettingsService(isSmoke || isBench ? memoryStorage(formatSettingsFile({ 'workbench.startupAnimation': false, 'workbench.welcomeTour': false })) : fileStorage(path.join(app.getPath('userData'), 'settings.json')));
    // #18, part 3: the user's keybindings, likewise in memory for the smoke run.
    const keybindingsFile = path.join(app.getPath('userData'), KEYBINDINGS_FILE_NAME);
    const keybindings = isSmoke ? new KeybindingsService(memoryStorage(), null) : new KeybindingsService(fileStorage(keybindingsFile), keybindingsFile);
    agentServices = startAgents({ isSmoke, commandRunner: terminalHost.commandRunner });
    // The smoke run may never start an agent: the service refuses to spawn there.
    agentSessions = startAgentSessions({ isSmoke, terminal: terminalHost, profiles: agentServices.profiles, analysisOutput: (contents) => core.analysis.outputDirectory(contents), analysis: core.analysis,
        // #456: Claude Code chats on claude.ai, from the user's settings (the smoke run never asks).
        ...(isSmoke ? {} : {
            claudeRemoteControlSetting: {
                get: async () => (await settings.snapshot(null)).effective[CLAUDE_REMOTE_CONTROL_SETTING],
                set: async (mode: 'always' | 'never') => {
                    await settings.update(null, 'user', CLAUDE_REMOTE_CONTROL_SETTING, mode);
                },
            },
        }),
    });
    // #177: workspace trust decisions, in the user-data folder (in memory for the smoke run).
    const trustFile = isSmoke ? null : new JsonKeyValueStore(path.join(app.getPath('userData'), 'workspace-trust.json'));
    let smokeTrust: unknown = [];
    initWorkspaceTrust({
        load: () => (trustFile ? trustFile.get('folders') : smokeTrust),
        save: async (decisions) => {
            if (trustFile) {
                await trustFile.update('folders', decisions);
            } else {
                smokeTrust = decisions;
            }
        },
    });
    const lsp = createLspHost();
    languageServers = lsp;
    // #251: VS Code extensions, in the user-data folder (a throwaway one in the smoke run).
    const extensions = new ExtensionsService({
        root: isSmoke ? path.join(app.getPath('temp'), `codexr-smoke-extensions-${process.pid}`) : path.join(app.getPath('userData'), 'extensions'),
        settings,
        disableExtensions: process.argv.includes('--disable-extensions'),
    });
    // #259: the extensions' code runs in a host process per window, never here or in the renderer.
    const extensionHosts = new ExtensionHostManager({ service: extensions, hostScript: EXTENSION_HOST_PATH, isDevelopment });
    extensions.attachHost((handle) => extensionHosts.register(handle));
    app.on('will-quit', () => void extensionHosts.stopAll());
    registerIpcHandlers(origins, isDevelopment, core, terminalHost, settings, keybindings, output, agentServices, lsp, agentSessions, extensions);
    const userSettings = (await settings.snapshot(null)).effective;
    // #171: the stored theme, before the first window paints.
    applyColorTheme(userSettings[COLOR_THEME_SETTING]);
    // CI13 (#405): the display language, before the menu and the first window are built.
    const locale = decideDisplayLanguage(userSettings[LOCALE_SETTING], isSmoke);
    log.info(`Display language: ${locale}.`);
    installApplicationMenu(isDevelopment);
    if (!isSmoke && !isBench) {
        await initRecentFolders(path.join(app.getPath('userData'), 'recent-folders.json'), (list) => installApplicationMenu(isDevelopment, list))
            .catch((error: unknown) => log.warn(`Recent folders unavailable: ${String(error)}`));
    }

    const win = await openMainWindow();
    log.info(`Window loaded from ${win.webContents.getURL()}${isDevelopment ? ' (dev server)' : ''}.`);
    // #20: an update check is a network call, so it runs unasked only once the person turned it on.
    if (!isSmoke && !isBench && (await settings.snapshot(null)).effective['update.checkOnStartup'] === true) {
        void checkForUpdates(win, { manual: false });
    }

    const startup = chooseStartupFolder(folderArgument(process.argv), recentFolderList(), isSmoke);
    if (startup.kind !== 'none') {
        try {
            // #151: the last folder goes through the recent list, which drops it if it is gone.
            const info = startup.kind === 'argument'
                ? await setWorkspace(win.webContents, startup.folder)
                : await openRecentFolder(win.webContents, startup.folder);
            win.webContents.send(IPC_EVENTS.workspaceChanged, info);
        } catch (error) {
            log.warn(`Could not reopen ${startup.folder}: ${String(error)}`);
        }
    }

    // #154: the IDE installs its own analysis dependencies, with progress in the
    // window's notifications, never in the smoke run (it must download nothing).
    if (!isSmoke && !isBench) {
        void installDependencies(core);
    }

    if (isSmoke) {
        const smoke = await runSmoke(win, origins);
        const programInput = await probeProgramInput(terminalHost, win.webContents, app.getPath('temp'));
        const inputFailures = programInput.filter((run) => !run.answered && !(run.name === 'node-in-ide' && process.platform === 'win32')).map((run) => `typing did not reach a program run in a terminal (${run.name}): ${JSON.stringify(run)}`);
        const result = { ...smoke, ok: smoke.ok && inputFailures.length === 0, failures: [...smoke.failures, ...inputFailures], programInput };
        process.stdout.write(`${SMOKE_RESULT_PREFIX}${JSON.stringify(result)}\n`);
        await terminalHost.killAll();
        await lsp.stopAll();
        app.exit(result.ok ? 0 : 1);
        return;
    }

    app.on('activate', () => {
        // macOS: re-open a window when the dock icon is clicked and none is open.
        if (BrowserWindow.getAllWindows().length === 0) {
            void openMainWindow();
        }
    });
}

function openMainWindow(): Promise<BrowserWindow> {
    return createMainWindow({
        preloadPath: PRELOAD_PATH,
        // CI13 (#405): the renderer reads its language from the URL, so it draws in it from the first paint.
        url: benchUrl(withLocale(devServerUrl ?? `${APP_ORIGIN}/index.html`, getLocale())),
        show: !isSmoke,
    });
}

/** A benchmark run tells the renderer to start its driver (renderer/bench/benchDriver.ts). */
function benchUrl(url: string): string {
    if (!isBench) {
        return url;
    }
    const parsed = new URL(url);
    parsed.searchParams.set(BENCH_QUERY_PARAMETER, '1');
    return parsed.toString();
}

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

/**
 * #154/#160: the IDE installs what it needs with no question: the Python
 * environment, then cloudflared, one download at a time. Never throws.
 */
async function installDependencies(core: CoreServices): Promise<void> {
    await core.python.ensureReady().catch((error: unknown) => log.error('Could not set up the Python environment.', error));
    await core.cloudflared.ensureInstalled();
}

/** The `app.asar.unpacked` copy of a file of the archive, when there is one. */
function unpackedPath(file: string): string {
    const unpacked = file.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    return unpacked !== file && fs.existsSync(unpacked) ? unpacked : file;
}
