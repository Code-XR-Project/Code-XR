import { app, BrowserWindow, clipboard, dialog, ipcMain, shellVersionList, type WebContents } from './host/desktop.ts';
import type { CoreServices } from './core/coreRuntime.ts';
import { BENCH_FLAG, BENCH_RESULT_PREFIX } from './bench.ts';
import { ALLOWED_IPC_CHANNELS, IPC_CHANNELS, type AppInfo } from '../shared/api.ts';
import type { TerminalHost } from './terminal/terminalHost.ts';
import type { AgentServices } from './agents/agentsRuntime.ts';
import { registerAgentHandlers } from './agents/agentsIpc.ts';
import { registerAgentSessionHandlers } from './agentSessions/agentSessionsIpc.ts';
import type { AgentSessionsRuntime } from './agentSessions/agentSessionsRuntime.ts';
import { registerAutomationHandlers } from './automations/automationsIpc.ts';
import { registerFuturesHandlers } from './futures/futuresIpc.ts';
import { registerGitHandlers } from './git/gitIpc.ts';
import type { LspHost } from './lsp/lspHost.ts';
import { registerLspHandlers } from './lsp/lspIpc.ts';
import { registerTaskHandlers } from './tasks/taskHost.ts';
import type { ExtensionsService } from './extensions/extensionsService.ts';
import { registerDebugHandlers } from './debug/debugHost.ts';
import { registerCodeXrHandlers } from './codexr/codexrIpc.ts';
import { registerDictationHandlers } from './dictation/dictationHost.ts';
import { registerExperimentHandlers, type ExperimentHost } from './experiment/experimentHost.ts';
import { AGENT_SESSION_CHANNELS } from '../shared/agentSession.ts';
import { NATIVE_IPC_CHANNELS } from '../shared/nativeChannels.ts';
import { isTrustedIpcCall } from './security.ts';
import { log } from './log.ts';
import { workspaceOf } from './workspace/workspaceWindows.ts';
import type { SettingsService } from './settings/settingsService.ts';
import type { Workspace } from './workspace/workspace.ts';
import type { KeybindingsService } from './settings/keybindingsService.ts';
import type { OutputService } from './outputPanel/outputService.ts';
import { reinstallApplicationMenu } from './menu.ts';
import { decideDisplayLanguage, withLocale } from './displayLanguage.ts';
import { getLocale, LOCALE_SETTING, t } from '../shared/i18n/i18n.ts';
import type { IpcHandle } from './ipcHandle.ts';
import { registerAnalysisHandlers } from './analysis/analysisIpc.ts';
import { registerPreviewHandlers } from './preview/previewIpc.ts';
import { registerSettingsHandlers } from './settings/settingsIpc.ts';
import { registerWorkspaceHandlers } from './workspace/workspaceIpc.ts';

/** #487: the largest text a page may put on the clipboard (16 MiB of UTF-16 units). */
const MAX_CLIPBOARD_TEXT = 16 * 1024 * 1024;
const MAX_CONFIRM_TEXT = 8 * 1024;

/** What the handlers answer with. */
export interface IpcServices {
    /** The origins whose pages may call. */
    readonly origins: ReadonlySet<string>;
    readonly isDevelopment: boolean;
    readonly isSmoke: boolean;
    readonly core: CoreServices;
    readonly terminal: TerminalHost;
    readonly settings: SettingsService;
    readonly keybindings: KeybindingsService;
    readonly output: OutputService;
    readonly agents: AgentServices;
    readonly lsp: LspHost;
    readonly agentSessions: AgentSessionsRuntime;
    readonly extensions: ExtensionsService;
}

/**
 * Registers the main-process side of `window.codexr`. Every handler goes
 * through `handle`, which refuses calls from frames outside the trusted
 * origins, so a handler never has to check its caller itself.
 */
export function registerIpcHandlers(services: IpcServices): void {
    const { origins, isDevelopment, core, terminal, settings, keybindings, output, agents, lsp, agentSessions, extensions, isSmoke } = services;
    // #485: the Rust core answers the native channels itself, so they count as served.
    const registered = new Set<string>(NATIVE_IPC_CHANNELS);
    const handle: IpcHandle = (channel, handler) => {
        if (!ALLOWED_IPC_CHANNELS.has(channel)) {
            throw new Error(`IPC channel ${channel} is not in IPC_CHANNELS.`);
        }
        if (NATIVE_IPC_CHANNELS.has(channel)) {
            throw new Error(`IPC channel ${channel} is answered by the Rust core.`);
        }
        ipcMain.handle(channel, (event, ...args) => {
            if (!isTrustedIpcCall(channel, event.senderFrame?.url, ALLOWED_IPC_CHANNELS, origins)) {
                log.warn(`Refused IPC ${channel} from ${event.senderFrame?.url ?? 'an unknown frame'}`);
                throw new Error('Refused.');
            }
            return handler(event, ...args);
        });
        registered.add(channel);
    };

    // #1027: experiment mode first, so the analyses and the chats below can report to it and ask its feature gate.
    const experiment: ExperimentHost = registerExperimentHandlers(handle, isSmoke);

    handle(IPC_CHANNELS.appGetInfo, async (): Promise<AppInfo> => ({
        name: 'Code-XR IDE',
        version: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        versions: {
            node: process.versions.node,
        },
        runtime: await shellVersionList(),
        isDevelopment,
    }));

    // #487: the renderer's clipboard writes (copy buttons), the same on every engine.
    handle(IPC_CHANNELS.appWriteClipboard, (_event, text: unknown) => {
        if (typeof text !== 'string' || text.length > MAX_CLIPBOARD_TEXT) {
            throw new Error('Clipboard text must be a string of at most 16 MiB.');
        }
        clipboard.writeText(text);
    });

    // #554: the renderer's yes/no questions (delete a chat, move to the trash...), asked natively and awaited.
    handle(IPC_CHANNELS.appConfirm, async (event, message: unknown) => {
        if (typeof message !== 'string' || message.length > MAX_CONFIRM_TEXT) {
            throw new Error('A question must be a string of at most 8 KiB.');
        }
        const win = BrowserWindow.fromWebContents(event.sender);
        const options = { type: 'question', buttons: [t('dialog.ok'), t('dialog.cancel')], defaultId: 0, cancelId: 1, title: 'Code-XR', message };
        const result = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
        return result.response === 0;
    });

    // scripts/bench.mjs: one line on stdout, only in a benchmark run (a normal window has nothing to report).
    handle(IPC_CHANNELS.appBenchReport, (_event, report: unknown) => {
        if (process.argv.includes(BENCH_FLAG)) {
            process.stdout.write(`${BENCH_RESULT_PREFIX}${JSON.stringify(report)}\n`);
        }
    });

    // CI13 (#405): Configure Display Language. The language is decided again (the setting changed) and the
    // window loads again in it, as VS Code restarts; the menu is drawn again in it too. The renderer asked
    // about unsaved editors first. The answer goes out before the page goes away.
    handle(IPC_CHANNELS.appReloadWindow, async (event) => {
        const contents = event.sender;
        decideDisplayLanguage((await settings.snapshot(null)).effective[LOCALE_SETTING], false);
        reinstallApplicationMenu();
        setImmediate(() => {
            if (!contents.isDestroyed()) {
                contents.loadURL(withLocale(contents.getURL(), getLocale())).catch((error: unknown) => log.error('Reloading the window failed.', error));
            }
        });
    });

    // #14, #177: the window's folder and its trust (workspace/workspaceIpc.ts).
    registerWorkspaceHandlers(handle);
    // #18: settings and keybindings (settings/settingsIpc.ts).
    registerSettingsHandlers(handle, settings, keybindings);
    // #174: the Output panel.
    handle(IPC_CHANNELS.outputLines, (_event, channel) => output.lines(channel));
    handle(IPC_CHANNELS.outputClear, (_event, channel) => output.clear(channel));

    // The Problems panel.
    handle(IPC_CHANNELS.problemsFunctionMetrics, (event) => core.metrics.snapshot(event.sender));
    // #172: the outline of a file no analysis measured asks the backend for that file alone.
    handle(IPC_CHANNELS.problemsFileFunctions, (event, path) => {
        const workspace = workspaceOf(event.sender);
        return core.metrics.fileFunctions(event.sender, workspace.root, String(path), workspace.displayPath(path, 'absolute'));
    });
    // #15: the Python environment. #154: set-up asks nothing; the IDE installs its own dependencies.
    handle(IPC_CHANNELS.pythonStatus, () => core.python.status());
    handle(IPC_CHANNELS.pythonSetUp, () => core.python.setUp());
    handle(IPC_CHANNELS.pythonRemove, () => core.python.remove());

    // #16: analyses, and the scene view beside the code (analysis/analysisIpc.ts).
    registerAnalysisHandlers(handle, core, experiment);
    // The AI agent hub (agents/agentsIpc.ts).
    registerAgentHandlers(handle, agents, (contents) => core.analysis.outputDirectory(contents), (contents) => core.metrics.snapshot(contents));
    // Epic #265 (AF1): agent-first chats with ACP agents (agentSessions/agentSessionsIpc.ts).
    // #1027: a prompt (or steering message) counts for the experiment by its length only; the turn's end when it resolves.
    registerAgentSessionHandlers((channel, handler) => handle(channel, channel === AGENT_SESSION_CHANNELS.prompt || channel === AGENT_SESSION_CHANNELS.steer
        ? async (event, ...args) => {
            experiment.record('agent.prompt', { chars: typeof args[1] === 'string' ? args[1].length : 0 });
            try {
                const result = await handler(event, ...args);
                if (channel === AGENT_SESSION_CHANNELS.prompt) {
                    experiment.record('agent.turnEnd', { failed: false });
                }
                return result;
            } catch (error) {
                experiment.record('agent.turnEnd', { failed: true });
                throw error;
            }
        }
        : handler), agentSessions);
    // #950: automations join each window's project as its folder opens; runs go through the agent chats.
    registerAutomationHandlers(handle, agentSessions, () => core.python, isSmoke);
    // #1004: alternative futures: one Claude Code chat per future, each in its own worktree; the folder is the calling window's.
    registerFuturesHandlers(handle, agentSessions, isSmoke);
    // #17: Source Control (git/gitIpc.ts).
    registerGitHandlers(handle);
    // #949: the local preview (preview/previewIpc.ts).
    registerPreviewHandlers(handle);
    // #21: language servers (lsp/lspIpc.ts).
    registerLspHandlers(handle, lsp);
    // #176: tasks and Run Current File (tasks/taskHost.ts), in trusted folders only.
    registerTaskHandlers(handle, terminal, settings);
    // #251: VS Code extensions (extensions/extensionsService.ts).
    extensions.register(handle);
    // #180: the debugger (debug/debugHost.ts), in trusted folders only.
    registerDebugHandlers(handle, settings, () => core.python);
    // #392: the Code-XR view (codexr/codexrIpc.ts).
    registerCodeXrHandlers(handle, core);
    // #951: dictation in the chat composer with the local speech model (dictation/dictationHost.ts).
    registerDictationHandlers(handle, origins);

    // Every channel in the contract must have a handler: a missing one would
    // only surface as a rejected promise in the renderer.
    for (const channel of ALLOWED_IPC_CHANNELS) {
        if (!registered.has(channel)) {
            throw new Error(`IPC channel ${channel} has no handler.`);
        }
    }
}

/** #173: a saved file is measured again for the Problems panel (when an analysis measured its folder). */
export function measureSavedFile(core: CoreServices, contents: WebContents, workspace: Workspace, path: unknown): void {
    core.metrics.fileSaved(contents, workspace.root, String(path), workspace.displayPath(path, 'absolute'));
}

/** #178: a measured file changed on disk (another program, a git checkout): its lenses are measured again. */
export function measureChangedFiles(core: CoreServices, contents: WebContents, workspace: Workspace, paths: readonly string[]): void {
    for (const path of paths) {
        if (core.metrics.knows(contents, workspace.root, path)) {
            core.metrics.fileSaved(contents, workspace.root, path, workspace.displayPath(path, 'absolute'));
        }
    }
}
