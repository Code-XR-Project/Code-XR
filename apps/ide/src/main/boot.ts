import { app, type BrowserWindow } from './host/desktop.ts';
import { setExcludedFolders } from '@codexr/core/analysis/watchers/excludedFolders';
import { chatSyncSettingKey, type ChatSyncToolId } from '@codexr/core/chat-sync/chatSync';
import path from 'node:path';
import { registerIpcHandlers } from './ipc.ts';
import { ExtensionHostManager } from './extensions/extensionHostManager.ts';
import { ExtensionsService } from './extensions/extensionsService.ts';
import { fileStorage, memoryStorage, SettingsService } from './settings/settingsService.ts';
import { KeybindingsService } from './settings/keybindingsService.ts';
import { KEYBINDINGS_FILE_NAME } from '../shared/keybindings.ts';
import { applyColorTheme } from './settings/theme.ts';
import { applyScenePreferences } from './settings/scenePreferences.ts';
import { OutputService } from './outputPanel/outputService.ts';
import { CLAUDE_REMOTE_CONTROL_SETTING, COLOR_THEME_SETTING, EXCLUDED_FOLDERS_SETTING, formatSettingsFile, REMEMBER_DECISIONS_SETTING } from '../shared/settings.ts';
import { startCore, type CoreServices } from './core/coreRuntime.ts';
import { installApplicationMenu, setAboutDependencies } from './menu.ts';
import { checkForUpdates } from './updates/updateCheck.ts';
import { canRepair, describeDependencies, formatDependencies } from './dependencies/dependencyReport.ts';
import { decideDisplayLanguage } from './displayLanguage.ts';
import { LOCALE_SETTING, type Locale } from '../shared/i18n/i18n.ts';
import { initWorkspaceTrust } from './trust/workspaceTrust.ts';
import { JsonKeyValueStore } from './core/jsonStore.ts';
import { log } from './log.ts';
import { IPC_EVENTS } from '../shared/api.ts';
import { folderArgument } from './workspace/workspacePath.ts';
import { initRecentFolders, openRecentFolder, recentFolderList, setWorkspace } from './workspace/workspaceWindows.ts';
import { chooseStartupFolder } from './workspace/startupFolder.ts';
import type { RecentFolderStore } from './recentFolders.ts';
import { createTerminalHost, type TerminalHost } from './terminal/terminalHost.ts';
import { startAgents, type AgentServices } from './agents/agentsRuntime.ts';
import { startAgentSessions, type AgentSessionsRuntime } from './agentSessions/agentSessionsRuntime.ts';
import { agentMcpSpecs } from './agents/mcp/agentMcpServers.ts';
import { capabilitiesOf } from './agents/mcp/acpMcpSpec.ts';
import { createLspHost, type LspHost } from './lsp/lspHost.ts';
import { stopAllDebugSessions } from './debug/debugHost.ts';
import { SHUTDOWN_GRACE_MS, settleWithin, type SettleOutcome } from './shutdown.ts';

/**
 * The IDE's boot sequence (#482), run by the Node sidecar
 * (src/sidecar/index.ts); the Rust core opens the windows and applies the
 * security baseline around it.
 */
export interface BootOptions {
    /** out/, where the bundles sit side by side (see scripts/build.mjs). */
    readonly outDir: string;
    readonly argv: readonly string[];
    readonly origins: ReadonlySet<string>;
    readonly isDevelopment: boolean;
    readonly isSmoke: boolean;
    readonly isBench: boolean;
    /** The extension host script, out of the asar archive when packaged. */
    readonly extensionHostPath: string;
    /** #485: channels the shell answers itself (the Tauri core); they get no handler here. */
    readonly nativeChannels?: ReadonlySet<string>;
    /** #485: the terminal host, when the shell owns the ptys (the Tauri core); node-pty otherwise. */
    readonly createTerminalHost?: (options: { readonly isSmoke: boolean }) => TerminalHost;
    /** #485: the recent folders, when the shell keeps them (the Tauri core); a file here otherwise. */
    readonly createRecentFolders?: (onChange: (list: readonly string[]) => void) => RecentFolderStore;
}

export interface BootedServices {
    readonly core: CoreServices;
    readonly terminals: TerminalHost;
    readonly languageServers: LspHost;
    readonly settings: SettingsService;
    /** The display language decided at start-up (CI13, #405). */
    readonly locale: Locale;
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

// #259: and the extension hosts.
let extensionHosts: ExtensionHostManager | null = null;

/**
 * Stops what the services started when the app quits. O3 (#505): resolves
 * once every service has stopped, or after `SHUTDOWN_GRACE_MS`, never
 * rejects; the sidecar waits for it before it asks the core to exit.
 */
export async function stopServices(): Promise<SettleOutcome> {
    const services: ReadonlyArray<readonly [string, () => unknown]> = [
        ['terminals', () => terminals?.killAll()],
        ['MCP servers', () => agentServices?.mcp.closeAll()],
        // AF1: their chats are written on the way out.
        ['agent chats', () => agentSessions?.service.stopAll()],
        ['language servers', () => languageServers?.stopAll()],
        ['extension hosts', () => extensionHosts?.stopAll()],
        // #180: debug sessions end their adapter and their program.
        ['debug sessions', () => stopAllDebugSessions()],
    ];
    const outcome = await settleWithin(services.map(([, stop]) => stop), SHUTDOWN_GRACE_MS);
    outcome.results.forEach((result, index) => {
        const name = services[index]?.[0] ?? 'a service';
        if (result.status === 'rejected') {
            log.warn(`Stopping the ${name} failed: ${String(result.reason)}`);
        } else if (result.status === 'pending') {
            log.warn(`The ${name} did not stop within ${SHUTDOWN_GRACE_MS} ms; the IDE exits anyway.`);
        }
    });
    return outcome;
}

/** Everything before the first window: services, IPC handlers, theme, language, menu. */
export async function startServices(options: BootOptions): Promise<BootedServices> {
    const { isSmoke, isBench, isDevelopment } = options;
    // #174: the Output panel collects from the first line on.
    const output = new OutputService();
    output.install();
    const terminalHost = (options.createTerminalHost ?? createTerminalHost)({ isSmoke });
    terminals = terminalHost;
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
    const agentMcp = agentServices;
    agentSessions = startAgentSessions({ isSmoke, terminal: terminalHost, profiles: agentServices.profiles, usage: agentServices.usage, analysisOutput: (contents) => core.analysis.outputDirectory(contents), analysis: core.analysis, functionMetrics: core.metrics,
        // #824: the MCP servers the person turned on for each coding agent, resolved here in the main process.
        personMcpServers: (agentRef, agentCapabilities, taken) => agentMcpSpecs(agentMcp.mcp, agentMcp.mcpSelection, agentRef, capabilitiesOf(agentCapabilities), taken, (line) => log.info(`[agent] ${line}`)),
        // #770: whether "always" answers are remembered (the user's setting).
        rememberDecisions: async () => (await settings.snapshot(null)).effective[REMEMBER_DECISIONS_SETTING] !== false,
        // #456: Claude Code chats on claude.ai, from the user's settings (the smoke run never asks).
        ...(isSmoke ? {} : {
            // #953: sync with the agents' own tools, from the user's settings (off by default).
            chatSyncSetting: {
                get: async (tool: ChatSyncToolId) => (await settings.snapshot(null)).effective[chatSyncSettingKey(tool)],
                set: async (tool: ChatSyncToolId, on: boolean) => {
                    await settings.update(null, 'user', chatSyncSettingKey(tool), on);
                },
            },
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
        disableExtensions: options.argv.includes('--disable-extensions'),
    });
    // #259: the extensions' code runs in a host process per window, never here or in the renderer.
    const hostManager = new ExtensionHostManager({ service: extensions, hostScript: options.extensionHostPath, isDevelopment });
    extensionHosts = hostManager;
    extensions.attachHost((handle) => hostManager.register(handle));
    registerIpcHandlers(options.origins, isDevelopment, core, terminalHost, settings, keybindings, output, agentServices, lsp, agentSessions, extensions, options.nativeChannels, isSmoke);
    const userSettings = (await settings.snapshot(null)).effective;
    // #171: the stored theme, before the first window paints.
    applyColorTheme(userSettings[COLOR_THEME_SETTING]);
    // #714: the Voice settings (#934: and Reduce motion), written into every scene the core serves.
    applyScenePreferences(userSettings);
    setExcludedFolders(userSettings[EXCLUDED_FOLDERS_SETTING]);
    // CI13 (#405): the display language, before the menu and the first window are built.
    const locale = decideDisplayLanguage(userSettings[LOCALE_SETTING], isSmoke);
    log.info(`Display language: ${locale}.`);
    installApplicationMenu(isDevelopment);
    if (!isSmoke && !isBench) {
        await initRecentFolders(path.join(app.getPath('userData'), 'recent-folders.json'), (list) => installApplicationMenu(isDevelopment, list), options.createRecentFolders)
            .catch((error: unknown) => log.warn(`Recent folders unavailable: ${String(error)}`));
    }
    return { core, terminals: terminalHost, languageServers: lsp, settings, locale };
}

/** Everything once the first window loaded: the update check, the start-up folder, the dependencies. */
export async function afterFirstWindow(win: BrowserWindow, services: BootedServices, options: BootOptions): Promise<void> {
    const { isSmoke, isBench } = options;
    // #20: an update check is a network call, so it runs unasked only once the person turned it on.
    if (!isSmoke && !isBench && (await services.settings.snapshot(null)).effective['update.checkOnStartup'] === true) {
        void checkForUpdates(win, { manual: false });
    }

    const startup = chooseStartupFolder(folderArgument(options.argv), recentFolderList(), isSmoke);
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
        void installDependencies(services.core);
    }
}

/**
 * #154/#160: the IDE installs what it needs with no question: the Python
 * environment, then cloudflared, one download at a time. Never throws.
 */
async function installDependencies(core: CoreServices): Promise<void> {
    await core.python.ensureReady().catch((error: unknown) => log.error('Could not set up the Python environment.', error));
    await core.cloudflared.ensureInstalled();
}
