import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, shellVersionList, type IpcMainInvokeEvent, type WebContents } from './host/desktop.ts';
import path from 'node:path';
import type { CoreServices } from './core/coreRuntime.ts';
import { isAnalysisKind } from '../shared/analysisKinds.ts';
import { BENCH_FLAG, BENCH_RESULT_PREFIX } from './bench.ts';
import { ALLOWED_IPC_CHANNELS, AUTO_START_MODES, IPC_CHANNELS, IPC_EVENTS, SCENE_ADDRESSES, type AppInfo, type AutoStartMode, type SceneAddress } from '../shared/api.ts';
import type { TerminalHost } from './terminal/terminalHost.ts';
import type { AgentServices } from './agents/agentsRuntime.ts';
import { registerAgentHandlers } from './agents/agentsIpc.ts';
import { registerAgentSessionHandlers } from './agentSessions/agentSessionsIpc.ts';
import type { AgentSessionsRuntime } from './agentSessions/agentSessionsRuntime.ts';
import { registerAutomationHandlers } from './automations/automationsIpc.ts';
import { registerFuturesHandlers } from './futures/futuresIpc.ts';
import { registerGitHandlers } from './git/gitIpc.ts';
import { PREVIEW_IPC_CHANNELS } from '../shared/preview.ts';
import { closePreview, navigatePreview, openPreview, openPreviewExternally, previewAction, setPreviewBounds, setPreviewPicking } from './preview/previewService.ts';
import type { LspHost } from './lsp/lspHost.ts';
import { registerLspHandlers } from './lsp/lspIpc.ts';
import { registerTaskHandlers } from './tasks/taskHost.ts';
import type { ExtensionsService } from './extensions/extensionsService.ts';
import { registerDebugHandlers } from './debug/debugHost.ts';
import { registerCodeXrHandlers } from './codexr/codexrIpc.ts';
import { registerDictationHandlers } from './dictation/dictationHost.ts';
import { registerExperimentHandlers, type ExperimentHost } from './experiment/experimentHost.ts';
import { AGENT_SESSION_CHANNELS } from '../shared/agentSession.ts';
import { t as translate } from '../shared/i18n/i18n.ts';
import { reportUnsaved } from './unsavedGuard.ts';
import { isOpenableExternalLink, isTrustedIpcCall } from './security.ts';
import { log } from './log.ts';
import { setSceneBounds, windowOfScene } from './analysis/sceneView.ts';
import { SCENE_NOTE_CHANNEL, SCENE_OPEN_IN_EDITOR_CHANNEL, SCENE_REFACTOR_CHANNEL, SCENE_SAVE_FILE_CHANNEL, toSceneEditorTarget, toSceneSaveFile } from '../shared/sceneBridge.ts';
import { saveSceneFile, writeSceneFile } from './analysis/sceneSaveFile.ts';
import { setExcludedFolders } from '@codexr/core/analysis/watchers/excludedFolders';
import { toSceneNoteInput } from '@codexr/core/agent-prompts/sceneNotes';
import { pendingSceneNotes } from '@codexr/core/server/analysis/sceneNotes';
import { pendingRefactors, showRefactorMarkers } from '@codexr/core/server/analysis/handsRefactor';
import { refactorLabel, refactorRefusalText, toRefactorProposalInput } from '@codexr/core/agent-prompts/handsRefactor';
import { toSceneHighlightRequest } from '../shared/sceneHighlight.ts';
import { toRevealOptions } from '../shared/riskLens.ts';
import { RiskLensService } from './analysis/riskLensService.ts';
import { askFile } from './analysis/askFileService.ts';
import { toAskFileRequest } from '../shared/askFile.ts';
import { getHost } from '@codexr/core/host/hostRegistry';
import { BriefingPages } from './analysis/briefingService.ts';
import { toBriefingTheme } from '../shared/briefing.ts';
import { sanitizeBounds } from './analysis/sceneUrl.ts';
import { closeWorkspace, currentWorkspaceInfo, openRecentFolder, pickAndOpenFolder, recentFolderList, saveWorkspaceFileAs, workspaceOf, workspaceOrNull } from './workspace/workspaceWindows.ts';
import type { SettingsService } from './settings/settingsService.ts';
import type { Workspace } from './workspace/workspace.ts';
import type { KeybindingsService } from './settings/keybindingsService.ts';
import type { OutputService } from './outputPanel/outputService.ts';
import { reinstallApplicationMenu, setMenuAccelerators, setMenuToggles } from './menu.ts';
import { decideDisplayLanguage, withLocale } from './displayLanguage.ts';
import { getLocale, LOCALE_SETTING, t } from '../shared/i18n/i18n.ts';
import { applyColorTheme, previewColorTheme } from './settings/theme.ts';
import { applyScenePreferences, isScenePreference } from './settings/scenePreferences.ts';
import { COLOR_THEME_SETTING, EXCLUDED_FOLDERS_SETTING, menuToggles } from '../shared/settings.ts';
import type { AnalysisStartResult, KeybindingsReport, SettingsReport } from '../shared/api.ts';
import { cancelSearch, replaceInFiles, startSearch } from './workspace/searchService.ts';
import { setWorkspaceTrust, trustInfoOf } from './trust/workspaceTrust.ts';

/** #487: the largest text a page may put on the clipboard (16 MiB of UTF-16 units). */
const MAX_CLIPBOARD_TEXT = 16 * 1024 * 1024;
const MAX_CONFIRM_TEXT = 8 * 1024;

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

/**
 * Registers the main-process side of `window.codexr`. Every handler goes
 * through `handle`, which refuses calls from frames outside the trusted
 * origins, so a handler never has to check its caller itself.
 */
export function registerIpcHandlers(origins: ReadonlySet<string>, isDevelopment: boolean, core: CoreServices, terminal: TerminalHost, settings: SettingsService, keybindings: KeybindingsService, output: OutputService, agents: AgentServices, lsp: LspHost, agentSessions: AgentSessionsRuntime, extensions: ExtensionsService, nativeChannels: ReadonlySet<string> = new Set(), isSmoke = false): void {
    const registered = new Set<string>();
    const handle = (channel: string, handler: Handler): void => {
        if (!ALLOWED_IPC_CHANNELS.has(channel)) {
            throw new Error(`IPC channel ${channel} is not in IPC_CHANNELS.`);
        }
        // #485: on Tauri the Rust core answers these itself (src/shared/nativeChannels.ts); no route here.
        if (nativeChannels.has(channel)) {
            registered.add(channel);
            return;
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
    /** A Code-XR view the person asked for, refused while the study's condition turns them off (logged as a violation). */
    const assertSceneAllowed = (): void => {
        if (!experiment.sceneAllowed()) {
            experiment.record('condition.violation', { feature: 'scene' });
            throw new Error(translate('experiment.sceneOff'));
        }
    };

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

    // #14: the folder open in the calling window. Paths are workspace-relative
    // and validated by Workspace; a window only ever reaches its own folder.
    handle(IPC_CHANNELS.workspaceOpenFolder, (event) => pickAndOpenFolder(event.sender));
    handle(IPC_CHANNELS.workspaceCurrent, (event) => currentWorkspaceInfo(event.sender));
    handle(IPC_CHANNELS.workspaceListDirectory, (event, path) => workspaceOf(event.sender).listDirectory(path));
    handle(IPC_CHANNELS.workspaceListFiles, (event) => workspaceOf(event.sender).listFiles());
    // #165: search runs in the background; its results arrive as events.
    handle(IPC_CHANNELS.workspaceSearch, (event, searchId, query) => {
        void startSearch(event.sender, workspaceOf(event.sender), searchId, query);
    });
    handle(IPC_CHANNELS.workspaceCancelSearch, (event, searchId) => cancelSearch(event.sender, searchId));
    handle(IPC_CHANNELS.workspaceReplaceInFiles, (event, query, replacement, paths) =>
        replaceInFiles(workspaceOf(event.sender), query, replacement, paths));
    handle(IPC_CHANNELS.workspaceReadFile, (event, path) => workspaceOf(event.sender).readFile(path));
    handle(IPC_CHANNELS.workspaceWriteFile, async (event, path, text, expectedMtimeMs) => {
        const workspace = workspaceOf(event.sender);
        const result = await workspace.writeFile(path, text, expectedMtimeMs);
        measureSavedFile(core, event.sender, workspace, path);
        return result;
    });
    handle(IPC_CHANNELS.workspaceSetWatched, (event, entries) => {
        const sender = event.sender;
        const workspace = workspaceOf(sender);
        workspace.setWatched(entries, (paths) => {
            if (!sender.isDestroyed()) {
                sender.send(IPC_EVENTS.workspaceFilesChanged, paths);
            }
            measureChangedFiles(core, sender, workspace, paths);
        });
    });
    handle(IPC_CHANNELS.workspaceReportUnsaved, (event, count) => reportUnsaved(event.sender, count));
    handle(IPC_CHANNELS.workspaceCreateEntry, (event, parent, name, kind) => workspaceOf(event.sender).createEntry(parent, name, kind));
    handle(IPC_CHANNELS.workspaceRename, (event, path, newName) => workspaceOf(event.sender).rename(path, newName));
    // CI9 (#401): the menu's checkboxes (Auto Save, Word Wrap, Minimap) show the settings of the
    // focused window: refreshed when that window reads or changes them, and when another window takes the focus.
    const followSettings = (contents: WebContents, report: SettingsReport): void => {
        const focused = BrowserWindow.getFocusedWindow();
        if (!focused || focused.webContents === contents) {
            setMenuToggles(menuToggles(report.effective));
        }
    };
    app.on('browser-window-focus', (_event, win) => {
        const contents = win.webContents;
        settings.snapshot(workspaceOrNull(contents)).then((report) => followSettings(contents, report), (error: unknown) => log.warn(`Menu toggles not updated: ${String(error)}`));
    });
    // #18: settings. A change to the user's settings reaches every window; a folder's, its own window.
    handle(IPC_CHANNELS.settingsGet, async (event) => {
        const report = await settings.snapshot(workspaceOrNull(event.sender));
        followSettings(event.sender, report);
        return report;
    });
    handle(IPC_CHANNELS.settingsUpdate, async (event, scope, key, value) => {
        const report = await settings.update(workspaceOrNull(event.sender), scope, key, value);
        followSettings(event.sender, report);
        if (key === COLOR_THEME_SETTING) {
            applyColorTheme(report.effective[COLOR_THEME_SETTING]);
        }
        if (key === EXCLUDED_FOLDERS_SETTING) {
            setExcludedFolders((await settings.snapshot(null)).effective[EXCLUDED_FOLDERS_SETTING]);
        }
        if (isScenePreference(key)) {
            // #714: user-only settings, so the user's snapshot is the one in force in every window.
            applyScenePreferences((await settings.snapshot(null)).effective, { live: true });
        }
        for (const win of BrowserWindow.getAllWindows()) {
            const contents = win.webContents;
            if (contents.isDestroyed()) { continue; }
            if (contents === event.sender) {
                contents.send(IPC_EVENTS.settingsChanged, report);
            } else if (scope === 'user') {
                const other = await settings.snapshot(workspaceOrNull(contents));
                followSettings(contents, other);
                contents.send(IPC_EVENTS.settingsChanged, other);
            }
        }
        return report;
    });
    // #171: the theme picker previews before the choice is stored.
    handle(IPC_CHANNELS.settingsPreviewTheme, (_event, theme) => previewColorTheme(theme));
    handle(IPC_CHANNELS.settingsFolderFile, (event) => settings.ensureFolderFile(workspaceOf(event.sender)));
    // #18, part 3: the user's keybindings are one file for every window, so every window hears a change.
    // #174: the Output panel.
    handle(IPC_CHANNELS.outputLines, (_event, channel) => output.lines(channel));
    handle(IPC_CHANNELS.outputClear, (_event, channel) => output.clear(channel));
    handle(IPC_CHANNELS.keybindingsGet, () => keybindings.snapshot());
    const keybindingsChanged = (report: KeybindingsReport): KeybindingsReport => {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.webContents.isDestroyed()) {
                win.webContents.send(IPC_EVENTS.keybindingsChanged, report);
            }
        }
        return report;
    };
    handle(IPC_CHANNELS.keybindingsUpdate, async (_event, entries) => keybindingsChanged(await keybindings.update(entries)));
    // CI14 (#406): keybindings.json as text, for its editor tab.
    handle(IPC_CHANNELS.keybindingsReadText, () => keybindings.text());
    handle(IPC_CHANNELS.keybindingsWriteText, async (_event, text) => keybindingsChanged(await keybindings.writeText(text)));
    handle(IPC_CHANNELS.keybindingsSetMenu, (_event, accelerators) => setMenuAccelerators(accelerators));
    // #167: the path is checked against the folder before anything reaches the clipboard.
    handle(IPC_CHANNELS.workspaceCopyPath, (event, path, kind) => {
        clipboard.writeText(workspaceOf(event.sender).displayPath(path, kind));
    });
    // #179: the Markdown preview's images and links; the path and the URL are checked here.
    // #177: the trust of the window's own folder; the choice is checked in workspaceTrust.ts.
    handle(IPC_CHANNELS.workspaceTrust, (event) => trustInfoOf(event.sender));
    handle(IPC_CHANNELS.workspaceSetTrust, (event, choice) => setWorkspaceTrust(event.sender, choice));
    handle(IPC_CHANNELS.workspaceReadImage, (event, path) => workspaceOf(event.sender).readImage(path));
    handle(IPC_CHANNELS.workspaceReadDocument, (event, path) => workspaceOf(event.sender).readDocument(path));
    handle(IPC_CHANNELS.workspaceOpenExternalLink, async (_event, url) => {
        if (!isOpenableExternalLink(url)) {
            throw new Error('Only http, https and mailto links open outside the IDE.');
        }
        await shell.openExternal(url);
    });
    handle(IPC_CHANNELS.workspaceTrash, (event, path) => workspaceOf(event.sender).trash(path, (absolute) => shell.trashItem(absolute)));
    // #285: copy and move check both ends inside the folder by real path; reveal shows the checked real path.
    // Like create, rename and trash, they work in Restricted Mode (#177): they edit files, they run nothing.
    handle(IPC_CHANNELS.workspaceCopyEntry, (event, path, toFolder) => workspaceOf(event.sender).copyEntry(path, toFolder));
    handle(IPC_CHANNELS.workspaceMoveEntry, (event, path, toFolder) => workspaceOf(event.sender).moveEntry(path, toFolder));
    handle(IPC_CHANNELS.workspaceRevealInOs, async (event, path) => {
        shell.showItemInFolder(await workspaceOf(event.sender).revealablePath(path));
    });
    handle(IPC_CHANNELS.workspaceRecentFolders, () => recentFolderList());
    handle(IPC_CHANNELS.workspaceOpenRecent, (event, folder) => openRecentFolder(event.sender, folder));
    // CI10 (#402): Save As goes through the save dialog and lands inside the folder; Close Folder empties the window.
    handle(IPC_CHANNELS.workspaceSaveAs, (event, path, text) => saveWorkspaceFileAs(event.sender, path, text));
    handle(IPC_CHANNELS.workspaceCloseFolder, (event) => closeWorkspace(event.sender));

    // #15: the Python environment. #154: set-up asks nothing; the IDE installs its own dependencies.
    handle(IPC_CHANNELS.problemsFunctionMetrics, (event) => core.metrics.snapshot(event.sender));
    // #172: the outline of a file no analysis measured asks the backend for that file alone.
    handle(IPC_CHANNELS.problemsFileFunctions, (event, path) => {
        const workspace = workspaceOf(event.sender);
        return core.metrics.fileFunctions(event.sender, workspace.root, String(path), workspace.displayPath(path, 'absolute'));
    });
    handle(IPC_CHANNELS.pythonStatus, () => core.python.status());
    handle(IPC_CHANNELS.pythonSetUp, () => core.python.setUp());
    handle(IPC_CHANNELS.pythonRemove, () => core.python.remove());

    // #16: analyses, and the scene view beside the code.
    handle(IPC_CHANNELS.analysisAnalyse, (event, kind, target, options) => {
        const win = ownerOf(event);
        if (!isAnalysisKind(kind)) {
            throw new Error(`Unknown analysis kind: ${String(kind)}`);
        }
        const auto = typeof options === 'object' && options !== null && (options as { auto?: unknown }).auto === true;
        // #1027: an automatic start is skipped quietly in a condition without the views; one asked for is refused.
        if (auto && !experiment.sceneAllowed()) {
            return { ok: false, reason: 'skipped', message: 'The study condition has the Code-XR views off.' } satisfies AnalysisStartResult;
        }
        if (!auto) {
            assertSceneAllowed();
            experiment.record('scene.opened', { analysis: kind });
        }
        return core.analysis.analyse(win, currentWorkspaceInfo(event.sender)?.root, kind, target, { auto });
    });
    handle(IPC_CHANNELS.analysisGetAutoStart, () => core.analysis.autoStart());
    handle(IPC_CHANNELS.analysisSetAutoStart, (_event, mode) => {
        if (!(AUTO_START_MODES as readonly unknown[]).includes(mode)) {
            throw new Error(`Unknown auto-start mode: ${String(mode)}`);
        }
        return core.analysis.setAutoStart(mode as AutoStartMode);
    });
    // #16: the one message an analysis page may send, from the scene view's
    // own bridge (src/sceneBridge). It is not a `window.codexr` channel: the sender must be a
    // scene view's main frame, and the main process resolves and checks the
    // path before the window's renderer opens anything.
    ipcMain.on(SCENE_OPEN_IN_EDITOR_CHANNEL, (event, value) => {
        const win = windowOfScene(event.sender);
        const target = toSceneEditorTarget(value);
        if (!win || win.isDestroyed() || !target || event.senderFrame !== event.sender.mainFrame) {
            return;
        }
        const request = core.analysis.openFromScene(win, currentWorkspaceInfo(win.webContents)?.root, target);
        if (request) {
            win.webContents.send(IPC_EVENTS.analysisOpenInEditor, request);
            win.focus();
            win.webContents.focus();
        }
    });
    // #591: a note on a scene node, placed inside the open folder, for the window's active chat.
    ipcMain.on(SCENE_NOTE_CHANNEL, (event, value) => {
        const win = windowOfScene(event.sender);
        const input = toSceneNoteInput(value);
        if (!win || win.isDestroyed() || !input || event.senderFrame !== event.sender.mainFrame) {
            return;
        }
        const note = core.analysis.placeSceneNote(win, currentWorkspaceInfo(win.webContents)?.root, input);
        if (note) {
            win.webContents.send(IPC_EVENTS.analysisSceneNote, note);
        }
    });
    routeRoomSceneNotes();
    // #1021: a function floor dropped on another building and sent: to the window's active chat.
    ipcMain.on(SCENE_REFACTOR_CHANNEL, (event, value) => {
        const win = windowOfScene(event.sender);
        if (!win || win.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
            return;
        }
        void core.analysis.checkSceneRefactor(win, currentWorkspaceInfo(win.webContents)?.root, value).then((checked) => {
            if (win.isDestroyed()) {
                return;
            }
            if (checked.ok) {
                win.webContents.send(IPC_EVENTS.analysisSceneRefactor, { proposal: checked.proposal, preview: checked.preview });
                return;
            }
            const asked = toRefactorProposalInput(value);
            win.webContents.send(IPC_EVENTS.analysisSceneRefactor, { refused: refactorRefusalText(checked.reason), label: asked ? refactorLabel(asked) : 'Move a function' });
        });
    });
    routeRoomRefactors();
    // #1128: an Agent Flow video or replay from the scene, saved where the person picks.
    ipcMain.on(SCENE_SAVE_FILE_CHANNEL, (event, value) => {
        const win = windowOfScene(event.sender);
        const file = toSceneSaveFile(value);
        if (!win || win.isDestroyed() || !file || event.senderFrame !== event.sender.mainFrame) {
            return;
        }
        void saveSceneFile(file, {
            showSaveDialog: (options) => dialog.showSaveDialog(win, options),
            writeFile: writeSceneFile,
            defaultFolder: () => app.getPath('home'),
        }).then((result) => {
            if (result.status === 'saved') {
                log.info(`Scene view: saved ${path.basename(result.filePath)}`);
            } else if (result.status === 'failed') {
                log.warn(`Scene view: could not save ${file.name}: ${result.message}`);
                void dialog.showMessageBox(win, { type: 'error', title: 'Code-XR', message: `${file.name} could not be saved.`, detail: result.message, buttons: [t('dialog.ok')] });
            }
        });
    });
    handle(IPC_CHANNELS.analysisSetSceneNoteMarkers, (event, paths) => core.analysis.setSceneNoteMarkers(ownerOf(event), currentWorkspaceInfo(event.sender)?.root, paths));
    handle(IPC_CHANNELS.analysisSetSceneBounds, (event, bounds) => setSceneBounds(ownerOf(event), sanitizeBounds(bounds)));
    handle(IPC_CHANNELS.analysisCloseScene, (event) => core.analysis.closeScene(ownerOf(event)));
    // #155: sharing acts on the calling window's scene only; no server id or URL comes from the page.
    handle(IPC_CHANNELS.analysisShareScene, (event) => core.analysis.shareScene(ownerOf(event)));
    handle(IPC_CHANNELS.analysisStopSharingScene, (event) => core.analysis.stopSharingScene(ownerOf(event)));
    handle(IPC_CHANNELS.analysisCopySceneAddress, (event, which) => {
        if (!(SCENE_ADDRESSES as readonly unknown[]).includes(which)) {
            throw new Error(`Unknown scene address: ${String(which)}`);
        }
        core.analysis.copySceneAddress(ownerOf(event), which as SceneAddress);
    });
    // #178: a workspace path only, resolved inside the calling window's folder.
    // #635: the IDE's scene pane is a desktop view, so every reveal from the IDE (the editor, the risk
    // lens, the Project Briefing) also flies its camera to the file; a headset keeps the mark alone.
    handle(IPC_CHANNELS.analysisRevealInScene, (event, path, options) => {
        const reveal = toRevealOptions(options);
        // #1013: a team action names no file (the window's scene is asked whatever it shows).
        const target = reveal.team ? '' : workspaceOf(event.sender).displayPath(path, 'absolute');
        return core.analysis.revealInScene(event.sender, target, { ...reveal, fly: true });
    });
    // #641: the risk lens (#637), read from the calling window's analysis; its folder watcher says when to ask again.
    const riskSenders = new Map<number, WebContents>();
    const riskLens = new RiskLensService({
        analysisDir: (id) => {
            const contents = riskSenders.get(id);
            return contents && !contents.isDestroyed() ? core.analysis.outputDirectory(contents) : null;
        },
        workspaceRoot: (id) => {
            const contents = riskSenders.get(id);
            return contents && !contents.isDestroyed() ? currentWorkspaceInfo(contents)?.root ?? null : null;
        },
        notify: (id) => {
            const contents = riskSenders.get(id);
            if (contents && !contents.isDestroyed()) {
                contents.send(IPC_EVENTS.analysisRiskChanged);
            }
        },
    });
    handle(IPC_CHANNELS.analysisRiskOf, (event, path) => {
        const contents = event.sender;
        if (!riskSenders.has(contents.id)) {
            riskSenders.set(contents.id, contents);
            contents.once('destroyed', () => {
                riskLens.forget(contents.id);
                riskSenders.delete(contents.id);
            });
        }
        return riskLens.riskOf(contents.id, workspaceOf(contents).displayPath(path, 'absolute'));
    });
    // #1005: "Ask This File" ("talk to the buildings", epic #994): the same analysis as the risk lens,
    // the shared core's answer, the IDE's AI only when the tab's "Use my AI" is on.
    handle(IPC_CHANNELS.analysisAskFile, async (event, path, request) => {
        const checked = toAskFileRequest(request);
        if (typeof path !== 'string' || !checked) {
            throw new Error('Ask This File needs a path and a question');
        }
        const contents = event.sender;
        if (!riskSenders.has(contents.id)) {
            riskSenders.set(contents.id, contents);
            contents.once('destroyed', () => {
                riskLens.forget(contents.id);
                riskSenders.delete(contents.id);
            });
        }
        const absolutePath = workspaceOf(contents).displayPath(path, 'absolute');
        const location = await riskLens.fileOf(contents.id, absolutePath);
        const host = getHost();
        // The window's per-function metrics when they cover the file, else one run of the backend on it.
        const functions = location
            ? async () => {
                const file = await core.metrics.fileFunctions(contents, location.folder, location.relativePath, absolutePath);
                return file ? { files: [file] } : null;
            }
            : undefined;
        return askFile(location, checked, host.interpretWithAi?.bind(host), functions);
    });
    // #646: the Project Briefing of the calling window's analysis.
    const briefingSenders = new Map<number, WebContents>();
    const briefingPages = new BriefingPages({
        analysisDir: (id) => {
            const contents = briefingSenders.get(id);
            return contents && !contents.isDestroyed() ? core.analysis.outputDirectory(contents) : null;
        },
        workspaceRoot: (id) => {
            const contents = briefingSenders.get(id);
            return contents && !contents.isDestroyed() ? currentWorkspaceInfo(contents)?.root ?? null : null;
        },
        // The page, its title and its messages follow the IDE's display language.
        locale: () => getLocale(),
    });
    handle(IPC_CHANNELS.analysisProjectBriefing, (event, theme) => {
        const contents = event.sender;
        if (!briefingSenders.has(contents.id)) {
            briefingSenders.set(contents.id, contents);
            contents.once('destroyed', () => {
                briefingPages.forget(contents.id);
                briefingSenders.delete(contents.id);
            });
        }
        return briefingPages.page(contents.id, toBriefingTheme(theme));
    });
    // The page's actions are checked here, against the briefing this window shows.
    handle(IPC_CHANNELS.analysisBriefingAction, (event, message) => briefingPages.action(event.sender.id, message));
    // #541: an agent turn's files, each a workspace path resolved inside the calling window's folder.
    handle(IPC_CHANNELS.analysisHighlightInScene, (event, request) => {
        const checked = toSceneHighlightRequest(request);
        if (!checked) {
            throw new Error('Nothing to show in the scene.');
        }
        const workspace = workspaceOf(event.sender);
        const files = checked.files.flatMap((file) => {
            try {
                return [{ absolutePath: workspace.displayPath(file.path, 'absolute'), ...(file.functions ? { functions: file.functions } : {}) }];
            } catch {
                return [];
            }
        });
        return core.analysis.highlightInScene(event.sender, files);
    });
    handle(IPC_CHANNELS.analysisClearSceneHighlight, (event) => core.analysis.clearSceneHighlight(event.sender));
    // #339: the same, for a file or a folder: the scene drills into it.
    handle(IPC_CHANNELS.analysisAnalyzeInScene, (event, path) => {
        assertSceneAllowed();
        return core.analysis.analyzeInScene(event.sender, workspaceOf(event.sender).displayPath(path, 'absolute'));
    });
    // #19: XR acts on the calling window's scene only, like sharing.
    handle(IPC_CHANNELS.analysisEnterXr, (event) => {
        assertSceneAllowed();
        experiment.record('xr.entered');
        return core.analysis.enterXr(ownerOf(event));
    });
    handle(IPC_CHANNELS.analysisOpenSceneInBrowser, (event) => core.analysis.openSceneInBrowser(ownerOf(event), (url) => shell.openExternal(url)));
    handle(IPC_CHANNELS.analysisHeadsetLink, (event) => core.analysis.headsetLink(ownerOf(event)));
    // O10 (#512): the scene placeholder's Reload and Run again act on the calling window's scene only.
    handle(IPC_CHANNELS.analysisReloadScene, (event) => core.analysis.reloadScene(ownerOf(event)));
    handle(IPC_CHANNELS.analysisRerunScene, (event) => core.analysis.rerunScene(ownerOf(event), currentWorkspaceInfo(event.sender)?.root));
    handle(IPC_CHANNELS.analysisSetFollowsChanges, (_event, enabled) => {
        if (typeof enabled !== 'boolean') {
            throw new Error('Following changes is on or off.');
        }
        return core.analysis.setFollowsChanges(enabled);
    });
    // #137: the terminal. Profiles are addressed by id only; a terminal only by
    // the window that created it (TerminalService checks the owner).
    handle(IPC_CHANNELS.terminalProfiles, () => terminal.profiles());
    handle(IPC_CHANNELS.terminalSetDefaultProfile, (_event, id) => terminal.setDefaultProfile(id));
    handle(IPC_CHANNELS.terminalAddCustomProfile, (event, args) => terminal.addCustomProfile(event.sender, args));
    handle(IPC_CHANNELS.terminalRemoveCustomProfile, (_event, id) => terminal.removeCustomProfile(id));
    // #285: "Open in Integrated Terminal" names a workspace path; the cwd is its real path, checked inside the folder.
    handle(IPC_CHANNELS.terminalCreate, async (event, profileId, cols, rows, folder) =>
        terminal.create(event.sender, profileId, cols, rows, folder === null || folder === undefined ? undefined : await workspaceOf(event.sender).terminalFolder(folder)));
    handle(IPC_CHANNELS.terminalInput, (event, id, data) => terminal.input(event.sender, id, data));
    handle(IPC_CHANNELS.terminalResize, (event, id, cols, rows) => terminal.resize(event.sender, id, cols, rows));
    handle(IPC_CHANNELS.terminalKill, (event, id) => terminal.kill(event.sender, id));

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
    // #949: the local preview acts on the calling window's previews only, named by their tab's id.
    handle(PREVIEW_IPC_CHANNELS.previewOpen, (event, id, url, bounds) => openPreview(ownerOf(event), id, url, bounds));
    handle(PREVIEW_IPC_CHANNELS.previewNavigate, (event, id, url) => navigatePreview(ownerOf(event), id, url));
    handle(PREVIEW_IPC_CHANNELS.previewAction, (event, id, action) => previewAction(ownerOf(event), id, action));
    handle(PREVIEW_IPC_CHANNELS.previewSetBounds, (event, id, bounds) => setPreviewBounds(ownerOf(event), id, bounds));
    handle(PREVIEW_IPC_CHANNELS.previewSetPicking, (event, id, picking) => setPreviewPicking(ownerOf(event), id, picking));
    handle(PREVIEW_IPC_CHANNELS.previewOpenExternal, (event, id) => openPreviewExternally(ownerOf(event), id));
    handle(PREVIEW_IPC_CHANNELS.previewClose, (event, id) => closePreview(ownerOf(event), id));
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

/**
 * #591: a scene page on this machine outside a window's own view (the scene
 * opened in a browser) adds its notes over the room, and the core keeps them
 * (core sceneNotes.ts, as VS Code does). In the IDE they belong in a chat: each
 * goes to the window whose folder holds the node, as if its own scene had sent it.
 */
function routeRoomSceneNotes(): void {
    const pending = pendingSceneNotes();
    // Each window marks the notes waiting in its own chats (sceneNotesStore.ts).
    pending.markersFollowNotes = false;
    pending.notes.onDidChange(() => {
        // After the core has recorded where the node is (it does so right after adding).
        setImmediate(() => {
            if (pending.notes.size === 0) {
                return;
            }
            for (const { note, absolutePath } of pending.takeWithPlaces()) {
                for (const win of BrowserWindow.getAllWindows()) {
                    const root = win.isDestroyed() ? undefined : currentWorkspaceInfo(win.webContents)?.root;
                    const relative = root ? path.relative(path.resolve(root), absolutePath) : '..';
                    if (root && !relative.startsWith('..') && !path.isAbsolute(relative)) {
                        win.webContents.send(IPC_EVENTS.analysisSceneNote, { kind: note.kind, path: relative === '' ? '.' : relative.split(path.sep).join('/'), metrics: note.metrics, text: note.text });
                        break;
                    }
                }
            }
        });
    });
}

/**
 * #1021: a scene page on this machine outside a window's own view (opened in
 * a browser) sends its refactor proposals over the room, and the core keeps
 * them (core handsRefactor.ts, as VS Code does). In the IDE they go to a chat:
 * each to the window whose folder holds the source file. The IDE delivers at
 * once, so the scene's "waiting" frames are cleared again.
 */
function routeRoomRefactors(): void {
    const pending = pendingRefactors();
    pending.markersFollowProposals = false;
    pending.proposals.onDidChange(() => {
        setImmediate(() => {
            if (pending.proposals.size === 0) {
                return;
            }
            for (const { proposal, source } of pending.takeWithPlaces()) {
                for (const win of BrowserWindow.getAllWindows()) {
                    const root = win.isDestroyed() ? undefined : currentWorkspaceInfo(win.webContents)?.root;
                    const relative = root ? path.relative(path.resolve(root), source) : '..';
                    if (root && relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative) && proposal.preview) {
                        const { id: _id, preview, ...input } = proposal;
                        win.webContents.send(IPC_EVENTS.analysisSceneRefactor, { proposal: input, preview });
                        break;
                    }
                }
            }
            showRefactorMarkers([]);
        });
    });
}

function ownerOf(event: IpcMainInvokeEvent): BrowserWindow {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) {
        throw new Error('The request came from no window.');
    }
    return win;
}
