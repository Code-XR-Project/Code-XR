// #499: first, so its first mark is the moment the entry chunk starts to run.
import { startupMark, startupMarkFrame } from './startup/startupMarks.ts';
// CI13 (#405): first, so every module below and everything drawn is in the window's display language.
import './locale.ts';
// #712: the cached appearance (accent, density, size, motion, font) on <html> before anything is drawn.
import './preferences/early.ts';
import { renderWorkbench } from './workbench.ts';
import { applyPreferences } from './preferences/applyPreferences.ts';
import { isSchemeId } from './editor/customEditorRegistry.ts';
import { createExplorer } from './explorer.ts';
import { createChatFootprintFeed } from './chatFootprintFeed.ts';
import { createPythonView, pythonStatusText } from './pythonView.ts';
import { createAnalysisRunView } from './analysisRunView.ts';
import { analysisMenuItems, paletteTarget } from './analysisMenu.ts';
import type { AnalysisSubject } from '../shared/analysisKinds.ts';
import { createStartupAnimation } from './startup/launchController.ts';
import { lazyGuidedTour } from './tour/lazyTour.ts';
import { shouldAutoStartTour, TOUR_DONE_KEY, TOUR_SETTING, TOUR_SETTLE_MS } from './tour/tourModel.ts';
import { createFirstRunGate } from './tour/firstRunGate.ts';
import codeXrLogoUrl from '../../../vscode-extension/resources/icon.svg?url';
import { createScenePanel } from './scenePanel.ts';
import { createSceneHighlightStore } from './sceneHighlightStore.ts';
import { createSceneNotesStore } from './sceneNotesStore.ts';
import { createSceneRefactorDelivery } from './sceneRefactorDelivery.ts';
import { createPreviewWiring } from './preview/previewWiring.ts';
import { createCodeXrView } from './codexr/codexrView.ts';
import type { CodeXrSectionId } from './codexr/codexrSections.ts';
import { createServersSection } from './codexr/serversSection.ts';
import { createSettingsSection } from './codexr/settingsSection.ts';
import { createSceneSection } from './codexr/sceneSection.ts';
import { createAnalysesSection } from './codexr/analysesSection.ts';
import { createNotificationCenter, type NotificationAction } from './notifications.ts';
import { createWorkspaceTrustView } from './trustView.ts';
import { createTaskRunner } from './taskRunner.ts';
import { createDebugController, registerDebugCommands } from './debug/debugController.ts';
import { explorerDecorations } from '../shared/gitGutter.ts';
import type { OutputChannelId } from '../shared/output.ts';
import { createTerminalPanel } from './terminal/terminalPanel.ts';
import { createOutputView } from './outputPanel/outputView.ts';
import { createPanelHost } from './panel/panelHost.ts';
import { createAgentsView } from './agents/agentsView.ts';
import { installAgentWorkbench } from './agentFirst/agentWorkbench.ts';
import { askAgentCommands, createAskAgent } from './agentFirst/askAgent.ts';
import { openRiskPick, type RiskPickDeps } from './riskLensPick.ts';
import { createBriefingInput } from './briefingView.ts';
import { askFileAiStore, askFileInput } from './askFileView.ts';
import { askFileLang, pathOfAskFileTab } from './askFileModel.ts';
import { getLocale } from '../shared/i18n/i18n.ts';
import { BRIEFING_TAB_ID } from '../shared/briefing.ts';
import { createConnectorsInput } from './connectors/connectorsView.ts';
import { CONNECTORS_TAB_ID } from './connectors/connectorsModel.ts';
import { displayPath } from './agentFirst/chatModel.ts';
import { createEditReviewer } from './agents/editReview.ts';
import { registerAgentCommands } from './agents/agentCommands.ts';
import { createProblemsView } from './problems/problemsView.ts';
import { formatProblems } from '@codexr/core/agent-prompts/contextMentions';
import { metricProblems, type FunctionMetricsSnapshot, type MetricThresholds, type Problem } from '../shared/problems.ts';
import type { EditorGroup } from './editor/editorGroup.ts';
import type { CustomEditorInput } from './editor/customEditor.ts';
import type { OutlineController } from './editor/outlineController.ts';
import { createOutlineView } from './outline/outlineView.ts';
import { createCommandRegistry } from './commands/commandRegistry.ts';
import { installKeybindings, type KeybindingService } from './commands/keybindingService.ts';
import { formatKeybinding } from './commands/keybindings.ts';
import { COMMAND_PREFIX, LINE_PREFIX, paletteView, WORKSPACE_SYMBOL_PREFIX } from './commands/paletteModel.ts';
import { createQuickOpenFiles } from './quickOpenFiles.ts';
import { createWorkspaceSymbolSearch } from './workspaceSymbols.ts';
import { toWorkspaceSymbolItems } from './lsp/lspConvert.ts';
import { clientUriPath } from './lsp/lspEdits.ts';
import { createSearchView } from './search/searchView.ts';
import { createScmView } from './git/scmView.ts';
import { registerGitCommands } from './git/gitCommands.ts';
import { createQuickInput } from './commands/quickInput.ts';
import { registerWorkbenchCommands } from './commands/workbenchCommands.ts';
import { pickListView, type PickItem } from './commands/paletteModel.ts';
import { createEditorStatus } from './editor/editorStatus.ts';
import { eolChoices, indentationChoices, languageChoices, type Choice } from './editor/editorStatusModel.ts';
import { parseSession, serializeSession, sessionKey } from './editor/tabsModel.ts';
import { showContextMenu, type ContextMenuItem } from './contextMenu.ts';
import { el, icon } from './dom.ts';
import { startBenchIfRequested } from './bench/benchDriver.ts';
import { afterIdle } from './startup/idle.ts';
import { startEditorWorkerEarly } from './editor/editorWorkerSlot.ts';
import { editorWarmUpWanted } from './startup/editorWarmUpPolicy.ts';
import { benchOptions } from './bench/benchOptions.ts';
import { createSettingsEditor, SETTINGS_TAB_ID } from './settings/settingsEditor.ts';
import { createKeybindingsEditor } from './settings/keybindingsEditor.ts';
import { KEYBINDINGS_JSON_TAB_ID, KEYBINDINGS_TAB_ID, menuAccelerators } from './settings/keybindingsModel.ts';
import {
    ACCESSIBILITY_SUPPORT_SETTING, accessibilityModes, AUTO_SAVE_SETTING, COLOR_THEME_SETTING, isColorTheme, isToggleOn, MINIMAP_SETTING, REMEMBER_DECISIONS_SETTING, settingOf, SYSTEM_NOTIFICATIONS_SETTING, toggledSetting, WORD_WRAP_SETTING,
    type ColorTheme, type ToggleSetting,
} from '../shared/settings.ts';
import { themeChoices } from './settings/settingsModel.ts';
import { createLanguageReloadTracker, displayLanguageChoices } from './settings/displayLanguageModel.ts';
import { isLocaleSetting, LOCALE_NATIVE_NAMES, LOCALE_SETTING, resolveLocale, t } from '../shared/i18n/i18n.ts';
import { FUTURES_SCENE_MODE } from '../shared/futures.ts';
import { isFeaturePaused } from '../shared/pausedFeatures.ts';
import { xrAction as futuresXrAction } from './futures/futuresBoardModel.ts';
import { isMarkdownPath } from './editor/markdownPath.ts';
import { installExtensions } from './extensions/extensionsWiring.ts';
import { platformContext } from './extensions/contextKeys.ts';
import { fileUriOf, guessLanguageId, resourceContext, splitActions, type MenuAction } from './extensions/menuModel.ts';
import { extensionIcon } from './extensions/extensionIcons.ts';
import { contextMenuItems } from './extensions/viewsController.ts';
import type { ContributedTheme } from '../shared/extensions.ts';
import { errorText } from '../shared/errorText.ts';
const EXTENSION_THEME_SETTING = 'workbench.colorThemeExtension';
/** #499: how long the window stays quiet after its first paint before the editor's and the terminal's chunks load. */
const WARM_UP_DELAY_MS = 200;
import type { IdeCommand, KeybindingsReport, PythonEnvStatus, SceneInfo, SettingsReport, WatchedEntry, WorkspaceInfo } from '../shared/api.ts';
import { askConfirm } from './confirmDialog.ts';
import { createExperimentPanel, type ExperimentPanel } from './experiment/experimentPanel.ts';

/** #1027: experiment mode's panel; created once the workbench exists (the editors report to it through this). */
let experimentPanel: ExperimentPanel | null = null;

startupMark('modules-evaluated');
const root = document.getElementById('app');
if (!root) {
    throw new Error('Missing #app root element.');
}

const api = window.codexr;
/** Whether this window has a folder open (#18: commands that need one are hidden without it). */
let folderIsOpen = false;
/** The open folder's absolute path, for the terminal's file links (#286). */
let workspaceRoot: string | null = null;
/** #261: something extensions' `when` clauses read changed (trust, folder, settings, active file). */
let workbenchContextChanged = (): void => undefined;
/** The active editor's file, for quick open's recent list (#164). */
let activeFile: string | null = null;
// #169: the layout is remembered in the renderer's storage (inside the IDE's user-data folder).
function layoutStorage(): Storage | null {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
}
const workbench = renderWorkbench(root, layoutStorage());
startupMark('shell-drawn');
// #153: VS Code-style notifications, kept clear of the scene view (a native view drawn over the page)
// and, #720, of the chat composer: over a chat they rise above it instead of covering it.
const notifications = createNotificationCenter(document.body, { avoid: '.af-composer, .agents-composer' });
new ResizeObserver(() => notifications.setRightInset(workbench.sceneArea.hidden ? 0 : workbench.sceneArea.getBoundingClientRect().width))
    .observe(workbench.sceneArea);
const appInfo = api.app.getInfo();
// #499: the window's folder and its root listing are the first calls the page makes, so their
// answers come back first and the explorer is drawn before the answers of every other view.
// The listing is asked for in the same round trip, ahead of knowing the folder (with none open
// it fails, quietly; the explorer asks again if it failed while a folder is open).
const startupWorkspace = api.workspace.current();
const startupRootListing = api.workspace.listDirectory('');
void startupRootListing.catch(() => undefined);
appInfo.then(
    (info) => workbench.showInfo(info),
    (error: unknown) => workbench.showError(t('error.mainProcess', { error: String(error) })),
);

// Monaco is loaded on the first file open, in its own chunk, so the window
// and the explorer come up without it.
let editors: EditorGroup | null = null;
let editorsLoading: Promise<EditorGroup> | null = null;
// CI14 (#406): set with the editor (they load Monaco): the keybindings.json tab and Monaco's keys.
let keybindingsJsonTab: { readonly input: CustomEditorInput; save(): void } | null = null;
let applyEditorKeys: (() => void) | null = null;
// #172: the Outline section; its symbols come with the editor (editor/outlineController.ts).
const outlineView = createOutlineView(workbench.outlineView, {
    storage: layoutStorage(),
    sort: 'position',
    reveal: (symbol, focus) => editors?.goToLine(symbol.line, 1, focus),
    onSortChange: (sort) => void api.settings.update('user', 'outline.sortBy', sort).catch((error: unknown) => workbench.setStatus(`Could not change the outline order: ${String(error)}`)),
});
let outline: OutlineController | null = null;
let outlineLanguage: string | null = null;
/**
 * The editor's modules (Monaco and what drives it), in their own chunks: loaded once, by the
 * first file opened or (#499) at idle after start-up. Loading creates no editor, model or
 * worker: those come with the editor group (`editorGroup`) and the first file.
 */
function loadEditorModules() {
    // #499: each import marks when its module graph is evaluated (`loaded:<module>`): the first to
    // finish carries Monaco, whose own evaluation starts at `monaco-eval-start` (editor/monaco.ts).
    const loaded = <T>(name: string) => (module: T): T => {
        startupMark(`loaded:${name}`);
        return module;
    };
    const loading = Promise.all([
        import('./editor/editorGroup.ts').then(loaded('editorGroup')), import('./lsp/languageClient.ts').then(loaded('languageClient')),
        import('./editor/outlineController.ts').then(loaded('outlineController')), import('./viewers/fileViewers.ts').then(loaded('fileViewers')),
        import('./settings/keybindingsJsonTab.ts').then(loaded('keybindingsJsonTab')), import('./editor/editorKeybindings.ts').then(loaded('editorKeybindings')),
    ]);
    void loading.then(() => startupMark('editor-modules-loaded'), () => undefined);
    return loading;
}
let editorModulesLoading: ReturnType<typeof loadEditorModules> | null = null;
function editorModules(): ReturnType<typeof loadEditorModules> {
    editorModulesLoading ??= loadEditorModules();
    return editorModulesLoading;
}
// #949 (M9): the local preview tabs and their element picker; a picked element becomes a chip in the active chat.
const previewWiring = createPreviewWiring({
    api,
    terminalOutput: () => terminal.allRecentOutput(),
    attach: (item) => agentWorkbench.attachInChat(item, { reveal: false }),
    editorGroup: () => editorGroup(),
    activeTabId: () => editors?.activeTabId() ?? null,
});
/** O30 (#533): the start-up editor warm-up while it runs (editor/editorWarmUp.ts). */
let editorWarmUp: { cancel(): void } | null = null;
function editorGroup(): Promise<EditorGroup> {
    if (!editorsLoading) {
        startupMark('editor-requested');
        // Gone before the real editor exists: nothing can find the throwaway one instead.
        editorWarmUp?.cancel();
    }
    editorsLoading ??= editorModules().then(([{ createEditorGroup }, { installLanguageClient }, { createOutlineController }, { fileViewerResolver }, keybindingsJson, { applyEditorKeybindings }]) => {
        // O36 (#539): before the editor is built, not when Monaco first asks (after the model is set).
        startEditorWorkerEarly();
        // #259: extensions activate on the languages of the files that open.
        extensions.watchEditorLanguages();
        // #21: before any model exists (lsp/languageClient.ts); go to definition opens tabs here.
        installLanguageClient(api.lsp, {
            openAt: (path, line, column, length) => editorGroup().then((group) => group.openAt(path, line, column, length)),
            // #287: rename and code actions, applied by the editor group.
            applyEdit: (files) => editorGroup().then((group) => group.applyWorkspaceEdit(files)),
            setStatus: (message) => workbench.setStatus(message),
        });
        editors = createEditorGroup(workbench.editorArea, api.workspace, {
            onStatus: (message) => workbench.setStatus(message),
            git: { baseline: (path) => api.git.baseline(path), blame: (path, contents) => api.git.blame(path, contents) },
            debug: debug.decorations,
            onActiveChange: (tabId) => {
                // AF3: a chat (or another custom tab) is not a file of the folder.
                const path = tabId && !isSchemeId(tabId) ? tabId : null;
                document.title = path ? `${path.split('/').pop()} - Code-XR` : 'Code-XR';
                activeFile = path;
                scheduleSessionSave();
                if (path) {
                    quickOpenFiles.opened(path);
                    experimentPanel?.fileOpened(path);
                }
                outline?.activeChanged();
            },
            onUnsavedChange: (count) => void api.workspace.reportUnsaved(count),
            onOpenFilesChange: () => updateWatched(),
            onStatusState: (state) => {
                editorStatus.show(state);
                if (state && state.languageId !== outlineLanguage) {
                    outlineLanguage = state.languageId;
                    outline?.activeChanged();
                }
                if (state) { outline?.cursorMoved(state.line); }
            },
            onSessionChange: () => scheduleSessionSave(),
            copyPath: (path, kind) => copyPath(path, kind),
            revealInExplorer: (path) => void revealInExplorer(path),
            showTabMenu: (path, x, y) => showTabMenu(path, x, y),
            onMarkersChange: () => problemsView.setEditorProblems(editors?.editorProblems() ?? []),
            showFunctionProblems: (path, name) => problemsView.filterTo(`'${name}' ${path}`),
            onFileClean: (path) => outline?.fileClean(path),
            onDidSave: (path) => extensions.documentSaved(path),
            revealInScene: (path) => revealInScene(path),
            analyzeInScene: (path) => analyzeInScene(path),
            analysis: {
                state: () => ({ enabled: runView.canAnalyse(), lastKind: runView.lastKind() }),
                run: (kind, path) => { runView.analyse(kind, path); },
            },
            // #641: the risk lens (#637): read in main from the window's analysis, opened in the quick input.
            // #1119: paused to focus on Agent Flow (no lens at all).
            ...(isFeaturePaused('fileRisk') ? {} : {
                riskLens: {
                    riskOf: (path: string) => api.analysis.riskOf(path),
                    open: (path: string, risk: Parameters<typeof openRiskPick>[2]) => openRiskPick(riskPickDeps, path, risk),
                    onDidChange: (listener: () => void) => {
                        const offs = [api.analysis.onDidChangeRisk(listener), api.analysis.onDidOpenScene(listener), api.analysis.onDidUpdateScene(listener), api.codexr.onDidCloseScene(listener)];
                        return () => { for (const off of offs) { off(); } };
                    },
                },
            }),
            // #514: "Ask agent" from a function's lens and the editor's context menu.
            askAgent: {
                functionAt: (path, line) => askAgent.functionAt(path, line),
                ask: (path, fn, intent) => void askAgent.aboutFunction(path, fn, intent),
            },
            titleActions: (tabId) => editorTitleButtons(tabId),
        });
        editors.setSceneShown(!workbench.sceneArea.hidden);
        // #256: PDFs and images open in viewer tabs.
        editors.registerCustomEditor(fileViewerResolver(api.workspace));
        // Epic #265 (AF3): chats are editor tabs too.
        editors.registerCustomEditor((id) => agentWorkbench.resolveCustomEditor(id));
        // #646: a restored Project Briefing tab reads the window's analysis again (#1119: not while paused).
        editors.registerCustomEditor((id) => (id === BRIEFING_TAB_ID && !isFeaturePaused('briefing') ? briefingInput : null));
        // #1005: a restored "Ask" tab starts a new conversation with its file (#1119: not while paused).
        editors.registerCustomEditor((id) => {
            const askPath = isFeaturePaused('buildingTalk') ? null : pathOfAskFileTab(id);
            return askPath ? askFileInput(askPath, askFileDeps) : null;
        });
        // #708: a restored Connectors tab reads every connector again.
        editors.registerCustomEditor((id) => (id === CONNECTORS_TAB_ID ? connectorsInput : null));
        // #711: a restored Settings tab.
        editors.registerCustomEditor((id) => (id === SETTINGS_TAB_ID ? settingsEditor.input : null));
        // #765: a restored Keyboard Shortcuts tab.
        editors.registerCustomEditor((id) => (id === KEYBINDINGS_TAB_ID ? keybindingsEditor.input : null));
        // #949: a restored preview tab.
        editors.registerCustomEditor(previewWiring.resolver);
        // CI14 (#406): keybindings.json as text, and Monaco's own actions following the user's keys.
        const jsonInput = keybindingsJson.keybindingsJsonInput({
            api: api.keybindings,
            editorOptions: () => ({ fontSize: settingsReport ? settingOf<number>(settingsReport, 'editor.fontSize') : 13 }),
            commandIds: () => registry.list().map((command) => command.id),
        });
        editors.registerCustomEditor((id) => (id === KEYBINDINGS_JSON_TAB_ID ? jsonInput : null));
        keybindingsJsonTab = { input: jsonInput, save: keybindingsJson.saveKeybindingsJson };
        applyEditorKeys = () => applyEditorKeybindings(registry, platform);
        applyEditorKeys();
        outline = createOutlineController({
            editors,
            view: outlineView,
            api,
            openFile: (path) => void editors?.open(path),
            revealFolder: (path) => void revealInExplorer(path),
            rightInset: () => (workbench.sceneArea.hidden ? 0 : workbench.sceneArea.getBoundingClientRect().width),
        });
        outline.setSnapshot(metricSnapshot);
        outline.activeChanged();
        if (settingsReport) {
            editors.applySettings(settingsReport.effective);
            outline.setBreadcrumbsEnabled(settingOf<boolean>(settingsReport, 'breadcrumbs.enabled'));
        }
        editors.setMetricProblems(currentMetricProblems);
        if (metricThresholds) {
            editors.setFunctionMetrics(metricSnapshot?.files ?? [], metricThresholds, metricsInEditor, metricSnapshot?.turnDeltas);
        }
        startupMark('editor-created');
        startupMarkFrame('editor-created');
        return editors;
    });
    return editorsLoading;
}

/** True when nothing unsaved would be lost, or the person agreed to lose it. */
function confirmDiscard(action: string): Promise<boolean> {
    const dirty = editors?.dirtyPaths() ?? [];
    if (dirty.length === 0) {
        return Promise.resolve(true);
    }
    const list = dirty.slice(0, 5).join('\n') + (dirty.length > 5 ? `\n${t('confirm.discardMore', { count: dirty.length - 5 })}` : '');
    return askConfirm(t('confirm.discard', { action, list }));
}

// What the main process watches: the expanded folders (their listings) and
// the open files. Recomputed on a short debounce, since expanding a folder
// tree or restoring tabs changes it many times in a row.
let watchTimer: ReturnType<typeof setTimeout> | undefined;
function updateWatched(): void {
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
        if (!folderIsOpen) {
            return; // CI10 (#402): Close Folder emptied the editors; there is nothing to watch.
        }
        const entries: WatchedEntry[] = [
            ...explorer.expandedFolders().map((path) => ({ path, kind: 'directory' as const })),
            ...(editors?.openPaths() ?? []).map((path) => ({ path, kind: 'file' as const })),
        ];
        api.workspace.setWatched(entries).catch((error: unknown) => workbench.setStatus(`Could not watch the folder: ${String(error)}`));
    }, 100);
}

/** #499: the explorer's first listing of the window's folder is on screen (or failed): what waits for it may start. */
let explorerWasListed = (): void => undefined;
const explorerListed = new Promise<void>((resolve) => {
    explorerWasListed = () => {
        void afterNextPaint().then(resolve);
    };
});
/** After the next frame is painted, or 100 ms (a window that gets no frames, hidden, still goes on). */
function afterNextPaint(): Promise<void> {
    return new Promise((resolve) => {
        const fallback = setTimeout(resolve, 100);
        requestAnimationFrame(() => setTimeout(() => {
            clearTimeout(fallback);
            resolve();
        }, 0));
    });
}

// #167: the open tabs are a session of the folder, kept in the renderer's
// storage under the folder's path and restored when the folder opens again.
let sessionRoot: string | null = null;
let sessionTimer: ReturnType<typeof setTimeout> | undefined;
function saveSession(): void {
    clearTimeout(sessionTimer);
    if (sessionRoot === null || !editors) {
        return;
    }
    try {
        layoutStorage()?.setItem(sessionKey(sessionRoot), serializeSession(editors.session()));
    } catch {
        // Storage full or unavailable: the tabs are just not remembered.
    }
}
function scheduleSessionSave(): void {
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(saveSession, 300);
}
window.addEventListener('beforeunload', saveSession);
/** The tabs follow the folder: the old folder's session is saved, the new one's restored. */
function switchTabsFolder(root: string | null): void {
    workspaceRoot = root;
    // #180: the folder's breakpoints come back with it; a session of the old one ends.
    debug.setFolder(root);
    if (root === sessionRoot && root !== null) {
        return;
    }
    saveSession();
    sessionRoot = null;
    editors?.reset();
    // #18: the new folder brings its own settings.
    void Promise.resolve().then(loadSettings);
    if (root === null) {
        return;
    }
    let saved;
    try {
        saved = parseSession(layoutStorage()?.getItem(sessionKey(root)) ?? null);
    } catch {
        saved = parseSession(null);
    }
    if (saved.tabs.length === 0) {
        sessionRoot = root;
        return;
    }
    // #499: the tabs come back once the explorer has listed the folder and been drawn: Monaco's
    // chunks take hundreds of milliseconds to compile (more on JavaScriptCore), and run before the
    // explorer's listing they held it back. A file opened meanwhile loads Monaco at once, as before.
    void explorerListed.then(() => {
        if (workspaceRoot !== root) {
            return;
        }
        void editorGroup().then(async (group) => {
            if (workspaceRoot !== root) {
                return;
            }
            await group.restore(saved);
            if (workspaceRoot !== root) {
                return; // Another folder opened meanwhile: its tabs are not this one's.
            }
            sessionRoot = root;
            saveSession();
        });
    });
}
function copyPath(path: string, kind: 'absolute' | 'relative'): void {
    api.workspace.copyPath(path, kind).then(
        () => workbench.setStatus(`Copied the ${kind === 'absolute' ? 'path' : 'relative path'} of ${path}`),
        (error: unknown) => workbench.setStatus(`Could not copy the path: ${String(error)}`),
    );
}
/** #285: the main process checks the path inside the folder and opens the system's file manager on it. */
function revealInOs(path: string): void {
    api.workspace.revealInOs(path).catch((error: unknown) => workbench.setStatus(`Could not reveal ${path || 'the folder'}: ${String(error)}`));
}
async function revealInExplorer(path: string): Promise<void> {
    workbench.showView('explorer');
    if (!(await explorer.reveal(path))) {
        workbench.setStatus(`${path} is not in the explorer.`);
    }
}
/** #178: marks the file in this window's scene (the extension's "Reveal in XR Scene" runs the same core call). */
/** #179: the tab menu's "Open Preview to the Side" previews that tab's file. */
async function openPreviewOf(path: string): Promise<void> {
    const group = await editorGroup();
    await group.open(path);
    group.openMarkdownPreview();
}
function analyzeInScene(path: string): void {
    api.analysis.analyzeInScene(path).then(
        (started) => workbench.setStatus(started ? `Analyzing ${path} in the XR scene` : `The XR scene cannot analyse ${path}.`),
        (error: unknown) => workbench.setStatus(`Could not analyse in the XR scene: ${String(error)}`),
    );
}
function revealInScene(path: string): void {
    api.analysis.revealInScene(path).then(
        (shown) => workbench.setStatus(shown ? `Marked ${path} in the XR scene` : `The XR scene does not show ${path}.`),
        (error: unknown) => workbench.setStatus(`Could not reveal the file in the XR scene: ${String(error)}`),
    );
}
/** #1013: the team ghosts, their replay or the newcomer tour in this window's scene (the Code forecast opens itself). */
function showTeamInScene(action: 'show' | 'replay' | 'tour'): void {
    api.analysis.revealInScene('', { mode: 'forecast', team: action }).then(
        (asked) => { if (!asked) { workbench.setStatus(t('status.teamNoScene')); } },
        (error: unknown) => workbench.setStatus(`${t('status.teamFailed')} ${String(error)}`),
    );
}
/** #288: the file picked with "Select for Compare", until "Compare with Selected" uses it. */
let compareSelection: string | null = null;

function showTabMenu(path: string, x: number, y: number): void {
    const key = (id: string): string => {
        const binding = registry.keybindings(id)[0];
        return binding ? formatKeybinding(binding, platform) : '';
    };
    // #256: a tab that is not a workspace file (a comparison, a preview, a chat) gets the tab entries only.
    const isFile = !isSchemeId(path);
    const fileItems: ContextMenuItem[] = isFile ? [
        { separator: true },
        { label: t('contextMenu.copyPath'), run: () => copyPath(path, 'absolute'), testId: 'tab-menu-copy-path' },
        { label: t('contextMenu.copyRelativePath'), run: () => copyPath(path, 'relative'), testId: 'tab-menu-copy-relative-path' },
        { separator: true },
        { label: t('contextMenu.compareWithSaved'), keybinding: key('workbench.files.action.compareWithSaved'), run: () => editors?.compareWithSaved(path), testId: 'tab-menu-compare-saved' },
        { label: t('contextMenu.selectForCompare'), run: () => { compareSelection = path; workbench.setStatus(t('contextMenu.selectedForCompare', { path })); }, testId: 'tab-menu-select-compare' },
        ...(compareSelection !== null && compareSelection !== path
            ? [{ label: t('contextMenu.compareWith', { name: compareSelection.slice(compareSelection.lastIndexOf('/') + 1) }), run: () => { if (compareSelection) { editors?.compareFiles(compareSelection, path); } }, testId: 'tab-menu-compare-selected' }]
            : []),
    ] : [];
    if (!isFile) {
        showContextMenu([
            { label: t('contextMenu.close'), keybinding: key('editor.close'), run: () => editors?.closeActive(), testId: 'tab-menu-close' },
            { label: t('contextMenu.closeOthers'), run: () => editors?.closeGroup('others', path), testId: 'tab-menu-close-others' },
            { label: t('contextMenu.closeToTheRight'), run: () => editors?.closeGroup('right', path), testId: 'tab-menu-close-right' },
            { label: t('contextMenu.closeAll'), keybinding: key('editor.closeAll'), run: () => editors?.closeGroup('all', path), testId: 'tab-menu-close-all' },
            { separator: true },
            { label: t('contextMenu.splitRight'), keybinding: key('editor.splitRight'), run: () => editors?.split(path), testId: 'tab-menu-split-right' },
            { label: t('contextMenu.keepOpen'), keybinding: key('editor.keep'), run: () => editors?.keepActive(), testId: 'tab-menu-keep' },
        ], x, y, { label: t('contextMenu.tabActions'), rightInset: () => (workbench.sceneArea.hidden ? 0 : workbench.sceneArea.getBoundingClientRect().width) });
        return;
    }
    const items: ContextMenuItem[] = [
        { label: t('contextMenu.close'), keybinding: key('editor.close'), run: () => editors?.closeActive(), testId: 'tab-menu-close' },
        { label: t('contextMenu.closeOthers'), run: () => editors?.closeGroup('others', path), testId: 'tab-menu-close-others' },
        { label: t('contextMenu.closeToTheRight'), run: () => editors?.closeGroup('right', path), testId: 'tab-menu-close-right' },
        { label: t('contextMenu.closeSaved'), keybinding: key('editor.closeSaved'), run: () => editors?.closeGroup('saved', path), testId: 'tab-menu-close-saved' },
        { label: t('contextMenu.closeAll'), keybinding: key('editor.closeAll'), run: () => editors?.closeGroup('all', path), testId: 'tab-menu-close-all' },
        ...fileItems,
        { separator: true },
        ...(isMarkdownPath(path) ? [{ label: t('contextMenu.openPreviewToTheSide'), keybinding: key('markdown.showPreviewToSide'), run: () => void openPreviewOf(path), testId: 'tab-menu-markdown-preview' }] : []),
        { label: t('contextMenu.splitRight'), keybinding: key('editor.splitRight'), run: () => editors?.split(path), testId: 'tab-menu-split-right' },
        { label: t('contextMenu.keepOpen'), keybinding: key('editor.keep'), run: () => editors?.keepActive(), testId: 'tab-menu-keep' },
        ...extensionMenuItems('editor/title/context', path),
        { label: t('contextMenu.revealInExplorer'), run: () => void revealInExplorer(path), testId: 'tab-menu-reveal' },
        // #1119: Ask This File is paused to focus on Agent Flow.
        ...(isFeaturePaused('buildingTalk') ? [] : [{ label: t('contextMenu.askFile'), run: () => openAskFile(path), testId: 'tab-menu-ask-file' }]),
        ...(workbench.sceneArea.hidden ? [] : [
            { label: t('contextMenu.analyzeInXRScene'), run: () => analyzeInScene(path), testId: 'tab-menu-analyze-in-scene' },
            { label: t('contextMenu.revealInXRScene'), run: () => revealInScene(path), testId: 'tab-menu-reveal-in-scene' },
        ]),
        { separator: true },
        ...analysisItems({ type: 'file', path }, 'tab-menu'),
    ];
    showContextMenu(items, x, y, {
        label: t('contextMenu.actionsFor', { path }),
        rightInset: () => (workbench.sceneArea.hidden ? 0 : workbench.sceneArea.getBoundingClientRect().width),
    });
}

/** #261: a file's language id: its editor's when it is open, else a guess from its name. */
function languageOfFile(path: string): string | null {
    const open = editors?.activeModel();
    return open && open.path === path ? open.model.getLanguageId() : guessLanguageId(path);
}

/** #261: the entries extensions add to a file's menu (`explorer/context`, `editor/title/context`), with the file as argument. */
function extensionMenuItems(menu: string, path: string): ContextMenuItem[] {
    const groups = extensions.menu(menu, resourceContext(path, languageOfFile(path)));
    const items = contextMenuItems(groups, (action) => void api.workspace.current().then((workspace) => {
        // A `vscode.Uri` in the host's wire format.
        extensions.runCommand(action.command, workspace ? [{ $uri: fileUriOf(workspace.root, path) }] : []);
    }));
    return items.length > 0 ? [{ separator: true }, ...items] : [];
}

/** #261: the buttons extensions put in an editor's title (`editor/title`): `navigation` as icons, the rest under `...`. */
function editorTitleButtons(tabId: string | null): HTMLElement[] {
    if (tabId === null || isSchemeId(tabId)) {
        return [];
    }
    const { primary, secondary } = splitActions(extensions.menu('editor/title', { ...resourceContext(tabId, languageOfFile(tabId)), activeEditor: 'workbench.editors.files.textFileEditor' }), 'navigation');
    const run = (action: MenuAction): void => void api.workspace.current().then((workspace) => {
        extensions.runCommand(action.command, workspace ? [{ $uri: fileUriOf(workspace.root, tabId) }] : []);
    });
    const buttons: HTMLElement[] = primary.map((action) => {
        const button = el('button', { className: 'icon-button ext-action', attrs: { type: 'button', title: action.title, 'aria-label': action.title, 'data-testid': `editor-title-${action.command}` } });
        const glyph = extensionIcon(action.icon, { monochrome: true });
        if (glyph) {
            button.append(glyph);
        } else {
            button.textContent = action.title;
            button.classList.add('is-text');
        }
        button.disabled = !action.enabled;
        button.addEventListener('click', () => run(action));
        return button;
    });
    if (secondary.some((group) => group.actions.length > 0)) {
        const more = el('button', { className: 'icon-button ext-action', attrs: { type: 'button', title: 'More Actions...', 'aria-label': 'More Actions...', 'aria-haspopup': 'menu' } }, [icon('M5 12h.01M12 12h.01M19 12h.01')]);
        more.addEventListener('click', () => {
            const rect = more.getBoundingClientRect();
            showContextMenu(contextMenuItems(secondary, run), rect.left, rect.bottom, { label: 'Editor actions' });
        });
        buttons.push(more);
    }
    return buttons;
}

/** #16, #398: "Run Last" and the "Code-XR: Analysis" submenu, with the kinds that apply to what the menu was opened on. */
function analysisItems(subject: AnalysisSubject, testPrefix: string): ContextMenuItem[] {
    return analysisMenuItems(subject, {
        enabled: runView.canAnalyse(),
        lastKind: runView.lastKind(),
        run: (kind, path) => { runView.analyse(kind, path); },
        testPrefix,
    });
}

/** #285: the system file manager's name, as each OS's own menus say it. */
function revealInOsLabel(): string {
    return t(platform === 'win32' ? 'contextMenu.revealInFileExplorer' : platform === 'darwin' ? 'contextMenu.revealInFinder' : 'contextMenu.revealInFileManager');
}

/**
 * #16, #285: the explorer's context menu, on a file, a folder or the tree's
 * free space (`''`, the top folder, which cannot be cut, renamed or deleted).
 */
function showExplorerMenu(path: string, kind: 'file' | 'directory', x: number, y: number): void {
    const isFile = kind === 'file';
    const isRoot = path === '';
    const key = (binding: string): string => formatKeybinding(binding, platform);
    const entryItems: ContextMenuItem[] = isRoot ? [] : [
        { label: t('contextMenu.cut'), keybinding: key('cmdorctrl+x'), run: () => explorer.cut(path), testId: 'explorer-menu-cut' },
        { label: t('contextMenu.copy'), keybinding: key('cmdorctrl+c'), run: () => explorer.copy(path), testId: 'explorer-menu-copy' },
    ];
    const items: ContextMenuItem[] = [
        ...(isFile ? [{ label: t('contextMenu.open'), run: () => void editorGroup().then((group) => group.open(path)), testId: 'explorer-menu-open' }] : []),
        { label: revealInOsLabel(), run: () => revealInOs(path), testId: 'explorer-menu-reveal-in-os' },
        { label: t('contextMenu.openInIntegratedTerminal'), run: () => void terminal.newTerminal(null, path), testId: 'explorer-menu-open-in-terminal' },
        { separator: true },
        ...entryItems,
        { label: t('contextMenu.paste'), keybinding: key('cmdorctrl+v'), enabled: explorer.canPaste(), run: () => void explorer.paste(path), testId: 'explorer-menu-paste' },
        ...(isRoot ? [] : [{ label: t('contextMenu.duplicate'), run: () => void explorer.duplicate(path), testId: 'explorer-menu-duplicate' }]),
        { separator: true },
        { label: t('contextMenu.copyPath'), run: () => copyPath(path, 'absolute'), testId: 'explorer-menu-copy-path' },
        ...(isRoot ? [] : [{ label: t('contextMenu.copyRelativePath'), run: () => copyPath(path, 'relative'), testId: 'explorer-menu-copy-relative-path' }]),
        ...(isRoot ? [] : [
            { separator: true } as const,
            { label: t('contextMenu.rename'), keybinding: 'F2', run: () => explorer.rename(path), testId: 'explorer-menu-rename' },
            { label: t('contextMenu.delete'), keybinding: platform === 'darwin' ? 'Cmd+Backspace' : 'Delete', run: () => explorer.trash(path), testId: 'explorer-menu-delete' },
        ]),
        ...(workbench.sceneArea.hidden ? [] : [{ label: t('contextMenu.analyzeInXRScene'), run: () => analyzeInScene(path), testId: 'explorer-menu-analyze-in-scene' }]),
        ...(isFile && !workbench.sceneArea.hidden ? [{ label: t('contextMenu.revealInXRScene'), run: () => revealInScene(path), testId: 'explorer-menu-reveal-in-scene' }] : []),
        { separator: true },
        ...analysisItems(isRoot ? { type: 'project' } : { type: kind, path }, 'explorer-menu'),
        ...extensionMenuItems('explorer/context', path),
    ];
    showContextMenu(items, x, y, {
        label: t('contextMenu.actionsFor', { path: path || t('contextMenu.theFolder') }),
        rightInset: () => (workbench.sceneArea.hidden ? 0 : workbench.sceneArea.getBoundingClientRect().width),
    });
}

const explorer = createExplorer(workbench.sideBar, api.workspace, {
    // #285: a single click (a preview) keeps the focus in the explorer, so its Ctrl+C / X / V and arrows keep working.
    onOpenFile: (path, preview) => void editorGroup().then((group) => group.open(path, { preview, focus: !preview })),
    onError: (message) => workbench.setStatus(message),
    confirmOpenFolder: () => confirmDiscard(t('confirm.openingFolder')),
    onOpened: (workspace) => {
        switchTabsFolder(workspace.root);
        folderOpened(workspace.root);
    },
    onExpandedChange: () => updateWatched(),
    onCreated: (path, kind) => { if (kind === 'file') { void editorGroup().then((group) => group.open(path)); } },
    onRenamed: (from, to) => void editors?.entryMoved(from, to),
    onTrashed: (path) => void editors?.entryMoved(path, null),
    onContextMenu: showExplorerMenu,
});

api.workspace.onDidChangeFiles((paths) => {
    // #18: the folder's settings file saved in the editor (or changed on disk) takes effect.
    if (paths.includes('.codexr/settings.json')) {
        void loadSettings();
    }
    if (paths.includes('.codexr/launch.json')) {
        debug.reloadConfigurations();
    }
    void explorer.refresh(paths);
    void editors?.onDiskChanged(paths);
});

function showWorkspace(workspace: Parameters<typeof explorer.show>[0]): void {
    switchTabsFolder(workspace?.root ?? null);
    void explorer.show(workspace);
}

// #177: workspace trust. The main process gates Git, the Python language server and tasks; this asks and shows.
const workspaceTrust = createWorkspaceTrustView({
    api: api.workspace,
    notifications,
    statusItem: workbench.trustStatus,
    pick: (label, items, apply) => pick(label, items.map((item) => ({ ...item, value: item.id })), apply),
    onError: (message) => notifications.notify('error', message),
    onChange: () => {
        workbenchContextChanged();
        debug.reloadConfigurations();
        // The main process restarted this window's language servers; send the open documents again.
        if (editorsLoading) {
            void import('./lsp/languageClient.ts').then(({ reopenLanguageDocuments }) => reopenLanguageDocuments());
        }
    },
});

/** #139: the main process stops the old folder's scene; the panel follows, and the new folder may be analysed. */
function folderOpened(root: string): void {
    folderIsOpen = true;
    compareSelection = null;
    workbenchContextChanged();
    void workspaceTrust.refresh();
    quickOpenFiles.reset();
    workspaceSymbols.reset();
    searchView.reset();
    scmView.reset();
    scenePanel.close();
    runView.setHasFolder(true);
    runView.folderOpened(root);
}

function workspaceChanged(workspace: WorkspaceInfo | null): void {
    // CI3: the folder state first, then the agent workbench, whose Get started reads it
    // (it said "Open a project folder: Next" with a folder open).
    folderIsOpen = workspace !== null;
    agentFolderChanged(workspace?.root ?? null);
    if (workspace) {
        folderOpened(workspace.root);
    } else {
        workbenchContextChanged();
        quickOpenFiles.reset();
        workspaceSymbols.reset();
        searchView.reset();
        scmView.reset();
        scenePanel.close();
        runView.setHasFolder(false);
        void workspaceTrust.refresh();
    }
    showWorkspace(workspace);
}
// #499: the page now subscribes before the sidecar sets the start-up folder, so that folder's own
// change event can arrive while the first `workspace:current` is still out. It says nothing that
// answer does not (the answer waits for the folder, native.rs IpcGate), so it is dropped instead of
// reloading every view a second time (Quick Open's file list, Git, trust: twice the work at start-up).
let startupWorkspaceRead = false;
api.workspace.onDidChange((workspace) => {
    if (startupWorkspaceRead) {
        workspaceChanged(workspace);
        return;
    }
    void startupWorkspace.then(
        (current) => {
            if ((current?.root ?? null) !== (workspace?.root ?? null)) {
                workspaceChanged(workspace);
            }
        },
        () => workspaceChanged(workspace),
    );
});
startupWorkspace.then(
    (workspace) => {
        runView.setHasFolder(workspace !== null);
        folderIsOpen = workspace !== null;
        agentFolderChanged(workspace?.root ?? null);
        if (workspace) {
            runView.folderOpened(workspace.root);
        }
        void workspaceTrust.refresh();
        switchTabsFolder(workspace?.root ?? null);
        return explorer.show(workspace, startupRootListing).then(() => startupMark('explorer-shown'));
    },
    (error: unknown) => workbench.showError(`Could not read the open folder: ${String(error)}`),
).finally(() => {
    startupWorkspaceRead = true;
    explorerWasListed();
});

// #165: search across the workspace, in its own side-bar view.
const searchView = createSearchView(workbench.searchView, api.workspace, {
    openMatch: (path, match) => void editorGroup().then((group) => group.openAt(path, match.line, match.column, match.length)),
    replaceInOpenFiles: (paths, replace) => editors?.replaceInOpenFiles(paths, replace) ?? { handled: [], replacements: 0 },
    confirm: (message) => askConfirm(message),
    onStatus: (message) => {
        workbench.setStatus(message);
        notifications.notify('info', message);
    },
});

// #17: Source Control, in its own side-bar view, and the branch in the status bar.
const scmView = createScmView(workbench.scmView, api.git, {
    branchStatus: workbench.branchStatus,
    activityItem: document.querySelector<HTMLElement>('.activity-item[data-view="scm"]'),
    editorArea: workbench.editorArea,
    openFile: (path) => void editorGroup().then((group) => group.open(path)),
    readFile: async (path) => {
        const content = await api.workspace.readFile(path).catch(() => null);
        return content?.kind === 'text' ? content.text : null;
    },
    openQuickInput: (provider) => quickInput.open('', provider),
    isVisible: () => workbench.isViewVisible('scm'),
    showView: () => workbench.showView('scm'),
    notify: (severity, message, showOutput) => notifications.notify(severity, message, showOutput ? { actions: [showOutputAction('git')] } : {}),
    // #284: a push, pull or fetch runs under a progress notification whose Cancel stops it.
    showProgress: (title, cancel) => notifications.progress('git-remote', { title, onCancel: cancel }),
    hideProgress: () => notifications.endProgress('git-remote'),
    confirm: (message) => askConfirm(message),
    onDidChangeFiles: (listener) => void api.workspace.onDidChangeFiles(listener),
    // #175: the explorer's colours and letters follow each status.
    onStatus: (status) => explorer.setGitDecorations(explorerDecorations(status)),
});
void scmView.refresh();
// #175: a commit, checkout or stage moves HEAD or the index: the editor's markers and blame are read again.
api.git.onDidChange(() => editors?.gitChanged());

// #18: settings, user and folder. The main process stores and validates
// them; the renderer shows them and applies the ones in force.
let settingsReport: SettingsReport | null = null;
function applySettings(report: SettingsReport): void {
    settingsReport = report;
    // #712/#713: appearance on <html>, the chat's text size, send key, tool cards, default agent and sound.
    applyPreferences(report.effective);
    workbenchContextChanged();
    settingsEditor.show(report);
    editors?.applySettings(report.effective);
    showAutoSave(report);
    offerLanguageReload(report);
    offerClearDecisions(report);
    terminal.setFontSize(settingOf<number>(report, 'terminal.integrated.fontSize'));
    terminal.setScreenReaderMode(accessibilityModes(settingOf<string>(report, ACCESSIBILITY_SUPPORT_SETTING)).terminalScreenReader);
    metricThresholds = {
        complexity: settingOf<number>(report, 'problems.metrics.maxComplexity'),
        lines: settingOf<number>(report, 'problems.metrics.maxFunctionLines'),
        parameters: settingOf<number>(report, 'problems.metrics.maxParameters'),
    };
    metricsInEditor = settingOf<boolean>(report, 'problems.metrics.showInEditor');
    outlineView.setSort(settingOf<string>(report, 'outline.sortBy') === 'name' ? 'name' : 'position');
    outline?.setBreadcrumbsEnabled(settingOf<boolean>(report, 'breadcrumbs.enabled'));
    refreshMetricProblems();
    // #257: a colour theme of an extension, over the light/dark base the Color Theme setting picks.
    const extensionTheme = settingOf<string>(report, EXTENSION_THEME_SETTING);
    if (extensionTheme !== appliedExtensionTheme) {
        appliedExtensionTheme = extensionTheme;
        void extensions.contributions.setTheme(extensionTheme);
    }
}
let appliedExtensionTheme = '';

/**
 * CI9 (#401), CI10 (#402): File > Auto Save, View > Word Wrap and Minimap
 * flip their setting where its value comes from (the folder's, else the
 * user's); the main process redraws the menu's checkboxes from the result.
 */
function flipSetting(key: ToggleSetting): void {
    const { scope, value } = toggledSetting(settingsReport ?? { folder: null, effective: {} }, key);
    api.settings.update(scope, key, value).then(applySettings, (error: unknown) => notifications.notify('error', t('error.changeSetting', { error: String(error) })));
}

/** CI9 (#401): the status bar says while auto save is on, and how; a click turns it off. */
const AUTO_SAVE_ICON = 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6';
workbench.autoSaveStatus.replaceChildren(icon(AUTO_SAVE_ICON, 'status-autosave-icon'), document.createTextNode(t('status.autoSave')));
workbench.autoSaveStatus.addEventListener('click', () => registry.execute('file.toggleAutoSave'));
function showAutoSave(report: SettingsReport): void {
    const item = workbench.autoSaveStatus;
    item.hidden = !isToggleOn(report.effective, AUTO_SAVE_SETTING);
    item.title = settingOf<string>(report, AUTO_SAVE_SETTING) === 'onFocusChange'
        ? t('status.autoSaveFocus')
        : t('status.autoSaveDelay', { delay: settingOf<number>(report, 'files.autoSaveDelay') });
    item.setAttribute('aria-label', item.title);
}

function loadSettings(): Promise<void> {
    return api.settings.get().then(applySettings, (error: unknown) => workbench.setStatus(t('error.readSettings', { error: String(error) })));
}
function openFolderSettingsFile(): void {
    api.settings.folderFile().then(
        (path) => void editorGroup().then((group) => group.open(path)),
        (error: unknown) => workbench.setStatus(`Could not open the folder settings: ${String(error)}`),
    );
}
// #711: Settings in an editor tab (Preferences: Open Settings, Ctrl/Cmd+, and the gear of the activity bar).
const settingsEditor = createSettingsEditor({
    api: api.settings,
    onError: (message) => notifications.notify('error', message),
    openFolderFile: openFolderSettingsFile,
    openKeybindings: () => registry.execute('workbench.openKeybindings'),
    // #713: the Default Agent list offers the agents a chat can start.
    listAgents: () => api.agentSessions.listAgents().then((list) => list.filter((agent) => agent.kind === 'acp' && agent.availability !== 'missing')),
    // #708: the Connectors tab, when this build has it (agents.openConnectors).
    openConnectors: () => registry.execute('agents.openConnectors'),
    canOpenConnectors: () => registry.get('agents.openConnectors') !== undefined,
});
function openSettingsEditor(): void {
    void editorGroup().then((group) => {
        group.openCustom(settingsEditor.input, { preview: false });
        settingsEditor.focusSearch();
    });
}
workbench.onSettingsActivity(openSettingsEditor);
api.settings.onDidChange(applySettings);

// #174: the bottom panel and its views. #137: the terminal; xterm.js loads with the first terminal.
const panelHost = createPanelHost(workbench.panel, { toggleMaximized: () => workbench.layout.togglePanelMaximized() });
workbench.layout.onDidChange(() => panelHost.setMaximized(workbench.layout.panelMaximized));
// #173: the Problems view: the languages' markers and the Code-XR metric checks of the last analysis.
const problemsView = createProblemsView(panelHost, {
    open: (problem) => void editorGroup().then((group) => group.openAt(problem.path, problem.startLine, problem.startColumn, 0)),
    // #287: the problem's range selected, then Monaco's quick fix menu there.
    quickFix: (problem) => void editorGroup().then(async (group) => {
        const length = problem.endLine === problem.startLine ? Math.max(0, problem.endColumn - problem.startColumn) : 0;
        await group.openAt(problem.path, problem.startLine, problem.startColumn, length);
        group.quickFix();
    }),
    rightInset: () => (workbench.sceneArea.hidden ? 0 : workbench.sceneArea.getBoundingClientRect().width),
    // #514: a metric row's "Ask Agent about This Function".
    askAgent: (problem, intent) => void askAgent.aboutProblem(problem, intent),
    onCounts: (counts) => workbench.setProblemCounts(counts.error, counts.warning),
});
workbench.onProblemsClick(() => (panelHost.isShowing('problems') ? panelHost.hide() : problemsView.show()));
let metricSnapshot: FunctionMetricsSnapshot | null = null;
let metricThresholds: MetricThresholds | null = null;
let currentMetricProblems: Problem[] = [];
let metricsInEditor = true;
/** The thresholds or the measured functions changed: the list and the squiggles follow, with no new run. */
function refreshMetricProblems(): void {
    currentMetricProblems = metricSnapshot && metricThresholds ? metricProblems(metricSnapshot.files, metricThresholds) : [];
    problemsView.setMetricProblems(currentMetricProblems, metricSnapshot !== null);
    editors?.setMetricProblems(currentMetricProblems);
    if (metricThresholds) {
        editors?.setFunctionMetrics(metricSnapshot?.files ?? [], metricThresholds, metricsInEditor, metricSnapshot?.turnDeltas);
    }
}
function receiveMetrics(snapshot: FunctionMetricsSnapshot | null): void {
    metricSnapshot = snapshot;
    refreshMetricProblems();
    outline?.setSnapshot(snapshot);
}
api.problems.onMetricsChanged(receiveMetrics);
api.problems.functionMetrics().then((snapshot) => { if (snapshot) { receiveMetrics(snapshot); } }, () => undefined);
// The tabs follow VS Code's order: Problems, Output, Terminal.
const output = createOutputView(panelHost, api.output, { onError: (message) => workbench.setStatus(message) });
const terminal = createTerminalPanel(panelHost, api.terminal, appInfo.then((info) => info.platform, () => 'linux'), {
    onError: (message) => workbench.setStatus(message),
    // #286: Ctrl/Cmd+click on a URL or a file of the folder in the output.
    links: {
        workspaceRoot: () => workspaceRoot,
        listDirectory: (path) => api.workspace.listDirectory(path),
        openFile: (path, line, column) => void editorGroup().then((group) => (line === undefined ? group.open(path) : group.openAt(path, line, column ?? 1, 0))),
        openUrl: (url) => {
            api.workspace.openExternalLink(url).catch((error: unknown) => workbench.setStatus(`Could not open the link: ${String(error)}`));
        },
    },
});
// #180: the debugger: its view in the side bar, the Debug Console in the panel, breakpoints in the editors.
const debug = createDebugController({
    api: api.debug,
    notifications,
    view: workbench.debugView,
    panel: panelHost,
    editorArea: workbench.editorArea,
    storage: layoutStorage,
    activeFile: () => activeFile,
    activeLine: () => editors?.statusState()?.line ?? null,
    saveAll: async () => {
        if (editors && editors.dirtyPaths().length > 0) {
            await editors.saveAll();
        }
    },
    openFile: (path) => void editorGroup().then((group) => group.open(path)),
    revealLine: (path, line, column) => void editorGroup().then((group) => group.openAt(path, line, column, 0)),
    breakpointsChanged: (path) => editors?.breakpointsChanged(path),
    setExecutionPoint: (point) => editors?.setExecutionPoint(point),
    showView: () => workbench.showView('debug'),
    manageTrust: () => workspaceTrust.manage(),
    hasFolder: () => folderIsOpen,
    setStatus: (message) => workbench.setStatus(message),
});
/** A notification's "Show Output" button, on the channel that explains it. */
const showOutputAction = (channel: OutputChannelId): NotificationAction => ({ label: t('action.showOutput'), run: () => output.show(channel) });
void loadSettings();

// #18: every action is a command in one registry: the palette lists them,
// the menu's accelerators and the workbench's own keys run them.
// The registry's built-in keys depend on the OS (shared/defaultKeybindings.ts); the user agent names it before the main process answers.
let platform: string = navigator.userAgent.includes('Macintosh') ? 'darwin' : navigator.userAgent.includes('Windows') ? 'win32' : 'linux';
const registry = createCommandRegistry((id, error) => notifications.notify('error', t('error.command', { id, error: String(error) })), platform);
// #164: the workspace's files, listed by the main process each time quick
// open opens (a stale list is shown meanwhile), and the recently opened ones.
const quickOpenFiles = createQuickOpenFiles(() => api.workspace.listFiles(), () => quickInput.refresh());
// #287: "#" asks the language servers for the workspace's symbols.
const workspaceSymbols = createWorkspaceSymbolSearch(
    (query) => api.lsp.request('workspace/symbol', { query }).then((result) => toWorkspaceSymbolItems(result, clientUriPath)),
    () => quickInput.refresh(),
);
const quickInput = createQuickInput(document.body, {
    label: t('palette.label'),
    view: (value) => {
        if (folderIsOpen && quickOpenFiles.files() === null) {
            // Typing a file name after opening the box as the palette: list the files now.
            quickOpenFiles.reload();
        }
        return paletteView(value, {
        commands: registry.list(),
        isEnabled: (id) => registry.isEnabled(id),
        recent: registry.recent(),
        formatKey: (binding) => formatKeybinding(binding, platform),
        keybindingOf: (id) => registry.keybindings(id)[0],
        lineCount: editors?.activeLineCount() ?? null,
        hasFolder: folderIsOpen,
        files: quickOpenFiles.files(),
        filesTruncated: quickOpenFiles.truncated(),
        recentFiles: quickOpenFiles.recent(),
        activeFile,
        ...(value.startsWith(WORKSPACE_SYMBOL_PREFIX) && folderIsOpen ? { workspaceSymbols: workspaceSymbols.state(value.slice(WORKSPACE_SYMBOL_PREFIX.length).trim()) } : {}),
        });
    },
    accept: (action) => {
        if (action.kind === 'command') {
            registry.execute(action.id);
        } else if (action.kind === 'line') {
            editors?.goToLine(action.line, action.column);
        } else if (action.kind === 'file') {
            void editorGroup().then((group) => group.open(action.path));
        } else if (action.kind === 'symbols') {
            editors?.showSymbols();
        } else if (action.kind === 'symbol') {
            void editorGroup().then((group) => group.openAt(action.path, action.line, action.column, action.length));
        }
    },
    rightInset: () => (workbench.sceneArea.hidden ? 0 : workbench.sceneArea.getBoundingClientRect().width),
});
/** Opens a picker (#166) over `choices`; Enter applies the chosen value. */
function pick<T>(label: string, choices: readonly Choice<T>[], apply: (value: T) => void): void {
    const items: PickItem[] = choices.map(({ id, label: text, description }) => ({ id, label: text, ...(description ? { description } : {}) }));
    quickInput.open('', {
        label,
        view: (value) => pickListView(items, value),
        accept: (action) => {
            const choice = action.kind === 'pick' ? choices.find((candidate) => candidate.id === action.id) : undefined;
            if (choice) {
                apply(choice.value);
            }
        },
    });
}
/**
 * CI13 (#405): Preferences: Configure Display Language, as in VS Code: Auto
 * (the operating system's language) or a language by its own name. The
 * choice goes to the user's settings; the window reloads to show it.
 */
function configureDisplayLanguage(): void {
    const value = settingsReport ? settingOf<string>(settingsReport, LOCALE_SETTING) : 'auto';
    const current = isLocaleSetting(value) ? value : 'auto';
    const items: PickItem[] = displayLanguageChoices(current, navigator.languages).map(({ id, label, description }) => ({ id, label, ...(description ? { description } : {}) }));
    quickInput.open('', {
        label: t('language.pick'),
        initialId: current,
        view: (text) => pickListView(items, text),
        accept: (action) => {
            if (action.kind !== 'pick' || !isLocaleSetting(action.id)) {
                return;
            }
            api.settings.update('user', LOCALE_SETTING, action.id === 'auto' ? null : action.id)
                .then(applySettings, (error: unknown) => notifications.notify('error', t('error.changeSetting', { error: String(error) })));
        },
    });
}

/** CI13 (#405): a changed display language shows once the window reloads, which asks about unsaved editors first. */
const languageChanged = createLanguageReloadTracker();
/**
 * #770: turning "Remember 'Always' answers" off stops new ones being stored;
 * the ones given before still apply, so the person is offered to revoke them.
 */
let rememberDecisionsWas: boolean | null = null;
function offerClearDecisions(report: SettingsReport): void {
    const on = settingOf<boolean>(report, REMEMBER_DECISIONS_SETTING) !== false;
    const was = rememberDecisionsWas;
    rememberDecisionsWas = on;
    if (was !== true || on) {
        return;
    }
    api.agentSessions.listDecisions().then((list) => {
        if (list.length === 0) {
            return;
        }
        notifications.notify('info', t('permissions.offerClear', { count: list.length }), {
            actions: [{
                label: t('permissions.offerClearAction'),
                run: async () => {
                    try {
                        const count = await api.agentSessions.clearDecisions();
                        workbench.setStatus(t('permissions.revokedAll', { count }));
                    } catch (error) {
                        notifications.notify('error', String(error));
                    }
                },
            }],
        });
    }, () => undefined);
}

function offerLanguageReload(report: SettingsReport): void {
    const value = settingOf<string>(report, LOCALE_SETTING);
    if (!languageChanged(value)) {
        return;
    }
    const language = LOCALE_NATIVE_NAMES[resolveLocale(value, navigator.languages)];
    notifications.notify('info', t('language.reloadMessage', { language }), {
        actions: [{
            label: t('language.reload'),
            run: async () => {
                if (await confirmDiscard(t('confirm.reloading'))) {
                    api.app.reloadWindow().catch((error: unknown) => notifications.notify('error', t('error.reload', { error: String(error) })));
                }
            },
        }],
    });
}

/**
 * #171: the colour theme picker. Moving through the list previews each theme
 * (the main process switches what every page sees as prefers-color-scheme);
 * Enter stores it in the user's settings, Escape goes back to the stored one.
 */
function selectColorTheme(): void {
    const base = settingsReport ? settingOf<ColorTheme>(settingsReport, COLOR_THEME_SETTING) : 'system';
    const extensionTheme = settingsReport ? settingOf<string>(settingsReport, EXTENSION_THEME_SETTING) : '';
    const contributed = extensions.themes();
    const current = extensionTheme !== '' && contributed.some((theme) => theme.id === extensionTheme) ? extensionTheme : (isColorTheme(base) ? base : 'system');
    const choices = themeChoices(isColorTheme(base) && extensionTheme === '' ? base : 'system').map((choice) => (extensionTheme !== '' && choice.description ? { id: choice.id, label: choice.label } : choice));
    // #257: the themes of the enabled extensions, after the built-in ones.
    const items: PickItem[] = [
        ...choices.map(({ id, label, description }) => ({ id, label, ...(description ? { description } : {}) })),
        ...contributed.map((theme) => ({ id: theme.id, label: theme.label, description: theme.id === current ? `current · ${theme.extensionId}` : theme.extensionId })),
    ];
    const baseOf = (theme: ContributedTheme): ColorTheme => (theme.uiTheme === 'vs' || theme.uiTheme === 'hc-light' ? 'light' : 'dark');
    let previewed: string | undefined = current;
    const preview = (id: string | null): void => {
        const theme = id === null ? undefined : contributed.find((candidate) => candidate.id === id);
        const os: ColorTheme | null = id === null ? null : theme ? baseOf(theme) : isColorTheme(id) ? id : null;
        api.settings.previewTheme(os).catch((error: unknown) => workbench.setStatus(`Could not preview the theme: ${String(error)}`));
        void extensions.contributions.previewTheme(id === null ? null : theme ? theme.id : '');
    };
    quickInput.open('', {
        label: t('picker.colorTheme'),
        initialId: current,
        view: (value) => pickListView(items, value),
        onActive: (id) => {
            if (id !== undefined && id !== previewed && (isColorTheme(id) || contributed.some((theme) => theme.id === id))) {
                previewed = id;
                preview(id);
            }
        },
        onClose: (accepted) => {
            if (!accepted && previewed !== current) {
                preview(null);
            }
        },
        accept: (action) => {
            if (action.kind !== 'pick') {
                return;
            }
            const theme = contributed.find((candidate) => candidate.id === action.id);
            if (!theme && !isColorTheme(action.id)) {
                return;
            }
            const baseValue = theme ? baseOf(theme) : action.id;
            api.settings.update('user', COLOR_THEME_SETTING, baseValue === 'system' ? null : baseValue)
                .then(() => api.settings.update('user', EXTENSION_THEME_SETTING, theme ? theme.id : null))
                .then(applySettings, (error: unknown) => {
                    preview(null);
                    notifications.notify('error', t('error.changeTheme', { error: String(error) }));
                });
        },
    });
}
const pickIndentation = (): void => {
    const state = editors?.statusState();
    if (state) { pick(t('picker.indentation'), indentationChoices(state), (value) => editors?.setIndentation(value)); }
};
const pickEndOfLine = (): void => {
    const state = editors?.statusState();
    if (state) { pick(t('picker.endOfLine'), eolChoices(state.eol), (value) => editors?.setEndOfLine(value)); }
};
const pickLanguage = (): void => {
    const state = editors?.statusState();
    if (state && editors) { pick(t('picker.languageMode'), languageChoices(editors.languages(), state.languageId), (value) => editors?.setLanguage(value)); }
};
// #166: the active editor's items in the status bar.
const editorStatus = createEditorStatus(workbench.editorStatus, {
    goToLine: () => { registry.execute('editor.goToLine'); },
    pickIndentation,
    pickEndOfLine,
    pickLanguage,
});
// #176: tasks and Run Current File, each run in a terminal of its own; the main process gates them on trust.
const tasks = createTaskRunner({
    api: api.tasks,
    notifications,
    pick: (label, items, apply) => pick(label, items.map((item) => ({ ...item, value: item.id })), apply),
    runInTerminal: (label, start) => terminal.runTask(label, start),
    activeFile: () => activeFile,
    saveActiveIfDirty: async () => {
        if (editors && activeFile && editors.dirtyPaths().includes(activeFile)) {
            await editors.save();
        }
    },
    openFile: (path) => void editorGroup().then((group) => group.open(path)),
    manageTrust: () => workspaceTrust.manage(),
    showProblems: (task, problems) => problemsView.setTaskProblems(task, problems),
    setStatus: (message) => workbench.setStatus(message),
});
// #251: VS Code extensions: the Extensions view, their themes, languages and snippets.
const extensions = installExtensions({
    api,
    registry,
    viewContainer: workbench.extensionsView,
    detailsHost: workbench.editorArea.parentElement ?? document.body,
    showView: () => workbench.showView('extensions'),
    onStatus: (message) => workbench.setStatus(message),
    notify: (kind, message) => notifications.notify(kind, message),
    selectColorTheme: () => selectColorTheme(),
    notifications,
    statusLeft: workbench.extensionStatusLeft,
    statusRight: workbench.extensionStatusRight,
    openQuickInput: (value, provider) => quickInput.open(value, provider),
    openFile: (path, line, column) => editorGroup().then((group) => (line === undefined ? group.open(path) : group.openAt(path, line, column ?? 1, 0))),
    saveFile: async (path) => {
        const group = await editorGroup();
        await group.open(path);
        await group.save();
        return !group.dirtyPaths().includes(path);
    },
    views: workbench,
    storage: layoutStorage(),
    // #261: a webview panel opens in the active group (`ViewColumn.Beside` is not honoured yet).
    openCustom: (input, options) => void editorGroup().then((group) => group.openCustom(input, { preview: options.preview, focus: !options.preserveFocus })),
});
// #284: Source Control's remote, stash and branch commands, under VS Code's ids.
registerGitCommands(registry, scmView);
// #261: the workbench's context keys for extensions' `when` clauses.
extensions.contextKeys.addProvider((key) => platformContext(platform)(key));
extensions.contextKeys.addProvider((key) => {
    switch (key) {
        case 'isWorkspaceTrusted': return workspaceTrust.current()?.state === 'trusted';
        case 'workspaceFolderCount': return folderIsOpen ? 1 : 0;
        case 'workbenchState': return folderIsOpen ? 'folder' : 'empty';
        case 'virtualWorkspace': return false;
        case 'remoteName': return '';
        case 'activeEditor': return activeFile === null ? undefined : 'workbench.editors.files.textFileEditor';
        case 'editorLangId': return activeFile === null ? undefined : languageOfFile(activeFile);
        default:
            return key.startsWith('config.') && settingsReport ? settingsReport.effective[key.slice('config.'.length)] : undefined;
    }
});
workbenchContextChanged = () => extensions.contextKeys.changed();
extensions.contextKeys.onDidChange(() => editors?.refreshTitleActions());
registerDebugCommands(registry, debug, () => folderIsOpen, () => (editors?.activeLineCount() ?? null) !== null, () => workbench.showView('debug'));
registerAgentCommands(registry, { showAgents: () => workbench.showView('agents'), addProvider: () => agentsView.addProvider(), newChat: () => void agentsView.newChat(), openConnectors: () => openConnectors() });
registerWorkbenchCommands(registry, {
    openCommandPalette: () => quickInput.open(COMMAND_PREFIX),
    goToLine: () => quickInput.open(LINE_PREFIX),
    quickOpen: () => {
        quickOpenFiles.reload();
        quickInput.open('');
    },
    goToSymbol: () => editors?.showSymbols(),
    showAllSymbols: () => quickInput.open(WORKSPACE_SYMBOL_PREFIX),
    hasActiveEditor: () => (editors?.activeLineCount() ?? null) !== null,
    hasActiveTab: () => (editors?.activeTabId() ?? null) !== null,
    changeIndentation: pickIndentation,
    changeEndOfLine: pickEndOfLine,
    changeLanguageMode: pickLanguage,
    openFolder: () => explorer.openFolder(),
    hasFolder: () => folderIsOpen,
    newFile: () => void explorer.newFile(),
    newFolder: () => void explorer.newFolder(),
    save: () => {
        if (keybindingsJsonActive()) {
            keybindingsJsonTab?.save();
        } else {
            void editors?.save();
        }
    },
    canSave: () => (editors?.activeLineCount() ?? null) !== null || keybindingsJsonActive(),
    saveAll: () => void editors?.saveAll(),
    closeEditor: () => editors?.closeActive(),
    manageWorkspaceTrust: () => workspaceTrust.manage(),
    splitEditor: () => editors?.split(),
    focusEditorGroup: (index) => editors?.focusGroup(index) ?? false,
    openMarkdownPreview: () => { editors?.openMarkdownPreview(); },
    openMarkdownPreviewTab: () => { editors?.openMarkdownPreviewTab(); },
    compareWithSaved: () => { editors?.compareWithSaved(); },
    runTask: () => tasks.runTask(),
    toggleInlineBlame: () => {
        const on = settingsReport ? settingOf<boolean>(settingsReport, 'git.blame.inline') : true;
        api.settings.update('user', 'git.blame.inline', on ? false : null).then(applySettings, (error: unknown) => notifications.notify('error', t('error.changeSetting', { error: String(error) })));
    },
    runCurrentFile: () => tasks.runCurrentFile(),
    configureTasks: () => tasks.configure(),
    toggleAutoSave: () => flipSetting(AUTO_SAVE_SETTING),
    startTour: () => guidedTour.start(),
    saveAs: () => void editors?.saveAs(),
    revertFile: () => void editors?.revert(),
    reopenClosedEditor: () => void editorGroup().then((group) => group.reopenClosed()),
    closeFolder: async () => {
        if (await confirmDiscard(t('confirm.closingFolder'))) {
            api.workspace.closeFolder().catch((error: unknown) => notifications.notify('error', t('error.closeFolder', { error: String(error) })));
        }
    },
    toggleWordWrap: () => flipSetting(WORD_WRAP_SETTING),
    toggleMinimap: () => flipSetting(MINIMAP_SETTING),
    find: () => {
        // #538: in the Chats view, Ctrl/Cmd+F searches the chats.
        if (agentWorkbench.findInChats()) {
            return;
        }
        if (terminal.hasFocus()) {
            terminal.find();
        } else {
            editors?.runEditorAction('actions.find');
        }
    },
    editorAction: (actionId) => { editors?.runEditorAction(actionId); },
    canPreviewMarkdown: () => editors?.canPreviewMarkdown() ?? false,
    toggleTerminal: () => terminal.toggle(),
    newTerminal: () => void terminal.newTerminal(),
    closeTerminalPanel: () => terminal.hide(),
    findInTerminal: () => terminal.find(),
    terminalHasFocus: () => terminal.hasFocus(),
    chatsHaveFocus: () => agentWorkbench.sessions.hasFocus(),
    showOutput: () => output.show(),
    showProblems: () => problemsView.focusFilter(),
    showView: (view) => workbench.showView(view),
    showCodeXr,
    showSearch: () => {
        workbench.showView('search');
        searchView.focus(editors?.selectedText());
    },
    analyse: (kind) => {
        const target = paletteTarget(kind, activeFile);
        if (target !== null) {
            runView.analyse(kind, target);
        }
    },
    canAnalyse: (kind) => runView.canAnalyse() && paletteTarget(kind, activeFile) !== null,
    setUpPython: () => void api.python.setUp(),
    showProjectBriefing: () => openProjectBriefing(),
    askActiveFile: () => { if (activeFile) { openAskFile(activeFile); } else { workbench.setStatus(t('askFile.noFile')); } },
    showTeamInScene: (action) => showTeamInScene(action),
    closeScene: () => {
        scenePanel.close();
        api.analysis.closeScene().catch((reason: unknown) => workbench.setStatus(String(reason)));
    },
    hasScene: () => !workbench.sceneArea.hidden,
    toggleSideBar: () => workbench.layout.toggleSideBar(),
    togglePanel: () => {
        if (panelHost.visible) {
            panelHost.hide();
        } else if (panelHost.activeView === 'terminal') {
            terminal.show();
        } else {
            panelHost.show();
        }
    },
    toggleMaximizedPanel: () => workbench.layout.togglePanelMaximized(),
    hasPanel: () => panelHost.visible,
    toggleZenMode: () => workbench.layout.toggleZen(),
    resetLayout: () => workbench.layout.reset(),
    focusLatestNotification: () => { notifications.focusLatest(); },
    openSettings: openSettingsEditor,
    openFolderSettingsFile: () => openFolderSettingsFile(),
    selectColorTheme,
    configureDisplayLanguage,
    formatDocument: () => {
        void editors?.formatDocument().then((formatted) => {
            if (!formatted) {
                workbench.setStatus(`No formatter for ${editors?.statusState()?.languageName ?? 'this file'}.`);
            }
        });
    },
    openKeybindings: openKeybindingsEditor,
    openKeybindingsFile: () => {
        void editorGroup().then((group) => {
            if (keybindingsJsonTab) {
                group.openCustom(keybindingsJsonTab.input, { preview: false });
            }
        });
    },
    closeEditors: (kind) => editors?.closeGroup(kind),
    cycleEditor: (delta) => editors?.cycle(delta),
    openEditorAtIndex: (index) => editors?.openAtIndex(index),
    keepEditor: () => editors?.keepActive(),
    copyActivePath: (kind) => { if (activeFile) { copyPath(activeFile, kind); } },
    revealActiveFile: () => { if (activeFile) { void revealInExplorer(activeFile); } },
    revealActiveFileInScene: () => { if (activeFile) { revealInScene(activeFile); } },
    analyzeActiveFileInScene: () => { if (activeFile) { analyzeInScene(activeFile); } },
    hasEditors: () => (editors?.openPaths().length ?? 0) > 0,
});
function keybindingsJsonActive(): boolean {
    return editors?.activeTabId() === KEYBINDINGS_JSON_TAB_ID;
}
// #807: a menu command may be the second stroke of a chord the menu's accelerator took first.
let keybindingService: KeybindingService | null = null;
api.commands.onCommand((command: IdeCommand) => {
    const routed = keybindingService ? keybindingService.routeMenuCommand(command) : command;
    if (routed !== null) {
        registry.execute(routed);
    }
});
void appInfo.then((info) => { platform = info.platform; }, () => undefined).finally(() => { keybindingService = installKeybindings(registry, platform); });

// #18, part 3: the user's keybindings. The main process stores the rules;
// the registry applies them, and the menu is told which keys it now owns.
function pushMenuAccelerators(suspended = false): void {
    api.keybindings.setMenuAccelerators(menuAccelerators(registry, suspended)).catch((error: unknown) => workbench.setStatus(`Could not update the menu keys: ${String(error)}`));
}
// Each report applied counts one; a read answers with the rules as they were when the
// main process read them, so a read overtaken by a change (opening the view reads the file,
// and a key recorded at once is saved before that read is answered) must not put the old
// rules back: in the view and, worse, in the registry, where the new key stopped working (#489).
let keybindingsApplied = 0;
function applyKeybindings(report: KeybindingsReport): void {
    keybindingsApplied += 1;
    registry.setUserKeybindings(report.entries);
    pushMenuAccelerators();
    applyEditorKeys?.();
    keybindingsEditor.show(report);
}
function loadKeybindings(): Promise<void> {
    const asked = keybindingsApplied;
    return api.keybindings.get().then((report) => {
        if (keybindingsApplied === asked) {
            applyKeybindings(report);
        }
    }, (error: unknown) => workbench.setStatus(`Could not read the keybindings: ${String(error)}`));
}
// #765: Keyboard Shortcuts is an editor tab (it was a side-bar pane under Settings).
const keybindingsEditor = createKeybindingsEditor({
    api: api.keybindings,
    source: registry,
    platform: () => platform,
    formatKey: (key) => formatKeybinding(key, platform),
    onError: (message) => notifications.notify('error', message),
    openSettings: openSettingsEditor,
    onRecording: (recording) => pushMenuAccelerators(recording),
    openJson: () => registry.execute('workbench.openKeybindingsFile'),
});
function openKeybindingsEditor(): void {
    void editorGroup().then((group) => {
        group.openCustom(keybindingsEditor.input, { preview: false });
        keybindingsEditor.focusSearch();
    });
    // A hand edit of keybindings.json shows up when the tab opens.
    void loadKeybindings();
}
api.keybindings.onDidChange(applyKeybindings);
void loadKeybindings();

// #15: the Python environment, in the Code-XR view and the status bar.
// The AI agent hub: providers configured with the person's own keys.
const reviewEdit = createEditReviewer(workbench.editorArea.parentElement ?? document.body, {
    applyInEditor: async (path, expected, text) => {
        if (!editors?.openPaths().includes(path)) {
            return 'not-open';
        }
        return editors.applyAgentEdit(path, expected, text);
    },
    writeFile: (path, text, expectedMtimeMs) => api.workspace.writeFile(path, text, expectedMtimeMs),
    createFile: (parent, name) => api.workspace.createEntry(parent, name, 'file'),
    onStatus: (message) => workbench.setStatus(message),
});
const agentsView = createAgentsView(workbench.agentsView, api.agents, {
    onStatus: (message) => workbench.setStatus(message),
    writeClipboard: (text) => api.app.writeClipboard(text),
    reviewEdit,
    showScene: () => showCodeXr('scene'),
    openConnectors: () => openConnectors(),
    listFiles: async () => (await api.workspace.listFiles()).files,
    activeSelection: () => {
        const selection = editors?.activeSelection();
        return selection ? { kind: 'selection', ...selection } : null;
    },
});
agentsView.refresh().catch((error: unknown) => workbench.setStatus(`Agents unavailable: ${String(error)}`));

// Epic #265: the agent-first workbench (Chats view, chat tabs, live analysis column).
let agentRoot: string | null = null;
/** A path from an agent (absolute) as the workspace path the editor opens. */
function workspacePathOf(path: string): string {
    return displayPath(path, agentRoot);
}
// #525: the explorer marks the files the chat last shown read and edited.
const chatFootprints = createChatFootprintFeed(api.agentSessions, (footprint) => explorer.setChatFootprint(footprint));
// #540: the explorer's "Files touched by this chat" filter, from the palette too (it shows the explorer first).
registry.register({ id: 'explorer.toggleChatFilter', category: t('category.view'), title: t('command.explorer.toggleChatFilter'), run: () => {
    workbench.showView('explorer');
    explorer.toggleChatFilter();
} });
// #532: the guided tour waits for the first-run guide; "Don't show again" there skips the tour too.
const firstRunGate = createFirstRunGate({
    onDismissed: () => {
        try {
            localStorage.setItem(TOUR_DONE_KEY, 'skipped');
        } catch {
            // Without storage the welcome may show again; nothing else depends on it.
        }
    },
});
// #541 (O38): an agent turn's files outlined in this window's scene.
const sceneHighlight = createSceneHighlightStore(api, (message) => workbench.setStatus(message));
const agentWorkbench = installAgentWorkbench({
    platform: () => platform,
    keyLabel: (id) => {
        const binding = registry.keybindings(id)[0];
        return binding ? formatKeybinding(binding, platform) : '';
    },
    onFirstRunGuide: (phase) => firstRunGate.guide(phase),
    workbench,
    api: api.agentSessions,
    automations: api.automations,
    // #1004: alternative futures; "Open in XR" switches the window's scene to its futures mode, or starts the project's XR analysis.
    // #1113: paused to focus on Agent Flow: without `futures` there is no board, button or command.
    ...(isFeaturePaused('futures') ? {} : { futures: api.futures }),
    openFuturesInXr: () => {
        api.codexr.sceneModes().then((modes) => {
            const action = futuresXrAction(modes);
            if (action === 'analyse') {
                if (!runView.analyse('project-xr-deep')) {
                    showCodeXr('analyse');
                }
                workbench.setStatus(t('futures.xr.started'));
                return;
            }
            showCodeXr('scene');
            if (action === 'unavailable') {
                workbench.setStatus(t('futures.xr.noMode'));
                return;
            }
            api.codexr.switchSceneMode(FUTURES_SCENE_MODE).then((result) => {
                workbench.setStatus(result.ok ? t('futures.xr.switched') : result.message);
            }, (error: unknown) => workbench.setStatus(errorText(error)));
        }, (error: unknown) => workbench.setStatus(errorText(error)));
    },
    registry,
    notifications,
    // #523: operating-system notifications while the window is in the background.
    systemNotifications: () => settingsReport === null || settingOf<boolean>(settingsReport, SYSTEM_NOTIFICATIONS_SETTING),
    attachments: {
        listFiles: async () => (await api.workspace.listFiles()).files,
        activeSelection: () => {
            const selection = editors?.activeSelection();
            return selection ? { kind: 'selection', ...selection } : null;
        },
        onStatus: (message) => workbench.setStatus(message),
        // #522/#528: what @problems, @terminal and the prompt library's {{file}} / {{problems}} send.
        activeFile: () => editors?.activeModel()?.path ?? null,
        problems: () => formatProblems(problemsView.all()),
        terminalOutput: () => terminal.recentOutput(),
        // #591: a scene note's chip left the composer: its marker leaves the scene.
        releaseSceneNotes: (ids) => sceneNotes.release(ids),
    },
    instructions: {
        listDirectory: (path) => api.workspace.listDirectory(path),
        createEntry: (parent, name, kind) => api.workspace.createEntry(parent, name, kind),
        writeFile: (path, text) => api.workspace.writeFile(path, text),
    },
    editorGroup,
    openFile: (path, line) => {
        const target = workspacePathOf(path);
        void editorGroup().then((group) => (line === undefined ? group.open(target) : group.openAt(target, line, 1, 0)));
    },
    copy: (text) => {
        api.app.writeClipboard(text).then(() => workbench.setStatus('Copied to the clipboard.'), () => workbench.setStatus('Could not copy.'));
    },
    onStatus: (message) => workbench.setStatus(message),
    // The chat view words a failure itself (#984), so the promise goes back to it.
    openLink: (url) => api.workspace.openExternalLink(url),
    openProject: async (folder) => {
        await api.workspace.openRecent(folder);
    },
    runInTerminal: (label, start) => terminal.runTask(label, start),
    openConnectors: () => openConnectors(),
    // #527: the regression chip under a turn quotes the Problems limits in force.
    metricThresholds: () => metricThresholds,
    analyseProject: () => {
        if (!runView.analyse('project-xr-deep')) {
            showCodeXr('analyse');
        }
    },
    hasFolder: () => folderIsOpen,
    openFolder: () => {
        registry.execute('workspace.openFolder');
    },
    onChatShown: (sessionId) => chatFootprints.chatShown(sessionId),
    onChatClosed: (sessionId) => chatFootprints.chatClosed(sessionId),
    sceneHighlight,
});
// #591 (D7): notes the scene adds on buildings and districts become chips in the active chat.
const sceneNotes = createSceneNotesStore({
    api,
    attach: (item) => agentWorkbench.attachInChat(item),
    onStatus: (message) => workbench.setStatus(message),
});
// #1021: a function floor dragged to another building and sent from the scene goes to the active chat.
createSceneRefactorDelivery({
    api,
    sendInChat: (text) => agentWorkbench.sendInChat(text),
    onStatus: (message) => workbench.setStatus(message),
});
// #641: the risk lens' quick pick: Show in XR (the Code forecast) and Ask agent (drafted, never sent).
const riskPickDeps: RiskPickDeps = {
    openQuickInput: (provider) => quickInput.open('', provider),
    revealInForecast: (path) => api.analysis.revealInScene(path, { mode: 'forecast' }),
    draft: (text) => agentWorkbench.draftInChat(text),
    onStatus: (message) => workbench.setStatus(message),
};
// #646: the Project Briefing tab; its page's actions land on the editor, the scene and the chat.
const briefingInput = createBriefingInput({
    load: (theme) => api.analysis.projectBriefing(theme),
    action: (message) => api.analysis.briefingAction(message),
    open: (path) => void editorGroup().then((group) => group.open(path)),
    reveal: (path, options) => api.analysis.revealInScene(path, options),
    draft: (text) => agentWorkbench.draftInChat(text),
    copy: (text) => api.app.writeClipboard(text),
    onStatus: (message) => workbench.setStatus(message),
    onDidChangeScene: (listener) => {
        const offs = [api.analysis.onDidOpenScene(listener), api.analysis.onDidUpdateScene(listener)];
        return () => offs.forEach((off) => off());
    },
});
// #708: the Connectors tab: agents, model providers and MCP servers in one place.
const connectorsInput = createConnectorsInput({
    agentSessions: api.agentSessions,
    agents: api.agents,
    onStatus: (message) => workbench.setStatus(message),
    runInTerminal: (label, start) => terminal.runTask(label, start),
    refreshChatsAgents: (probe) => agentWorkbench.sessions.refreshAgents(probe),
    onAgentsChanged: () => void agentsView.refresh().catch(() => undefined),
    showExtensions: () => workbench.showView('extensions'),
    showAgentsView: () => workbench.showView('agents'),
    rememberDecisionsEnabled: () => settingsReport === null || settingOf<boolean>(settingsReport, REMEMBER_DECISIONS_SETTING) !== false,
});
function openConnectors(): void {
    void editorGroup().then((group) => group.openCustom(connectorsInput, { preview: false }));
}
// #1005: "Ask This File" (talk to the buildings): one "Ask" tab per file, answered by main from the window's analysis.
const askFileDeps = {
    ask: (path: string, request: Parameters<typeof api.analysis.askFile>[1]) => api.analysis.askFile(path, request),
    lang: () => askFileLang(getLocale()),
    aiAllowed: askFileAiStore.get,
    setAiAllowed: askFileAiStore.set,
    onStatus: (message: string) => workbench.setStatus(message),
};
function openAskFile(path: string): void {
    void editorGroup().then((group) => group.openCustom(askFileInput(path, askFileDeps), { preview: false }));
}
function openProjectBriefing(): void {
    void editorGroup().then((group) => group.openCustom(briefingInput, { preview: false }));
}
// #514 (O12): drafts about the measured functions in the active chat, never sent.
const askAgent = createAskAgent({
    snapshot: () => metricSnapshot,
    thresholds: () => metricThresholds,
    draft: (text) => agentWorkbench.draftInChat(text),
    onStatus: (message) => workbench.setStatus(message),
});
for (const command of askAgentCommands(askAgent)) {
    registry.register(command);
}
for (const command of previewWiring.commands) {
    registry.register(command);
}
function agentFolderChanged(root: string | null): void {
    agentRoot = root;
    agentWorkbench.folderChanged();
}

// #396 (CI4): the Code-XR view: Analyse, Scene, Servers, Active analyses, Settings, Python environment.
const codexrView = createCodeXrView(workbench.codexrView, layoutStorage());
/** Shows the Code-XR view, opening one of its sections. */
function showCodeXr(section?: CodeXrSectionId): void {
    workbench.showView('codexr');
    if (section) {
        codexrView.section(section).reveal();
    }
}
workbench.onPythonStatusClick(() => showCodeXr('python'));
// #397 (CI5): the running servers and who is connected to each.
const serversSection = createServersSection(codexrView.section('servers'), api.codexr, {
    onStatus: (message) => workbench.setStatus(message),
    onError: (message) => notifications.notify('error', message),
    confirm: (message) => askConfirm(message),
    rightInset: () => (workbench.sceneArea.hidden ? 0 : workbench.sceneArea.getBoundingClientRect().width),
});
// #399 (CI7): the scene this window shows, its analysis and controls; and every running analysis.
const sceneSection = createSceneSection(codexrView.section('scene'), api, {
    onStatus: (message) => workbench.setStatus(message),
    onError: (message) => notifications.notify('error', message),
    revealActiveFile: () => {
        if (activeFile) {
            revealInScene(activeFile);
        } else {
            workbench.setStatus('Open a file to reveal it in the XR scene.');
        }
    },
    closeScene: () => {
        scenePanel.close();
        api.analysis.closeScene().catch((reason: unknown) => workbench.setStatus(String(reason)));
    },
    sharingAllowed: () => serversSection.sharingAllowed,
});
createAnalysesSection(codexrView.section('analyses'), api.codexr, {
    onStatus: (message) => workbench.setStatus(message),
    onError: (message) => notifications.notify('error', message),
    confirm: (message) => askConfirm(message),
});
// #400 (CI8): display name, avatar, default port, cross-network connections.
createSettingsSection(codexrView.section('settings'), api.codexr, {
    onStatus: (message) => workbench.setStatus(message),
    onError: (message) => notifications.notify('error', message),
    confirm: (message) => askConfirm(message),
});

const pythonView = createPythonView(codexrView.section('python').body, api.python, {
    onStatus: (status) => {
        workbench.setPythonStatus(pythonStatusText(status), status.message, status.state);
        runView.setPython(status);
    },
    onError: (message) => workbench.setStatus(message),
});

// #403: the launch animation over the first automatic analysis of the window.
const startupAnimation = createStartupAnimation({
    app: api.app,
    workspace: api.workspace,
    enabled: () => settingsReport === null || settingOf<boolean>(settingsReport, 'workbench.startupAnimation'),
});
// CI12 (#404): the welcome card and the guided tour. On the first launch it
// opens once the window has settled, after the launch animation if one plays;
// an animation that starts while it is open puts it aside until it ends.
const guidedTour = lazyGuidedTour({
    platform: () => platform,
    logoUrl: codeXrLogoUrl,
    currentView: () => workbench.currentView,
    showView: (id) => workbench.showView(id),
    setSideBarVisible: (visible) => workbench.layout.setSideBarVisible(visible),
    isZen: () => workbench.layout.zen,
    suspendScene: (suspended) => scenePanel.setSuspended(suspended),
    markDone: (how) => {
        try {
            localStorage.setItem(TOUR_DONE_KEY, how);
        } catch {
            // Without storage the welcome may show again; nothing else depends on it.
        }
    },
}, () => import('./tour/tourView.ts')); // #518: loaded when it first opens
startupAnimation.onDidStart(() => {
    guidedTour.hold();
    startupAnimation.afterAnimation(() => guidedTour.release());
});
function readTourDone(): string | null {
    try {
        return localStorage.getItem(TOUR_DONE_KEY);
    } catch {
        return 'unavailable';
    }
}
api.settings.get().then((report) => {
    if (!shouldAutoStartTour({ enabled: settingOf<boolean>(report, TOUR_SETTING), done: readTourDone() })) {
        return;
    }
    // The folder opened at launch starts its analysis (and the animation) in the first moments.
    // #532: then the first-run guide, if it opened, has to close first; the animation is waited for again
    // in case it started meanwhile.
    setTimeout(() => firstRunGate.whenTourMayStart(() => startupAnimation.afterAnimation(() => {
        if (!guidedTour.isOpen && readTourDone() === null) {
            guidedTour.start();
        }
    })), TOUR_SETTLE_MS);
}, () => undefined);
// #16: analyses of the open folder, and their scene beside the code.
/** CI2/CI3: the title of the analysis this window runs, while it runs; the core's own progress joins its toast. */
let runningAnalysis: string | null = null;
const runView = createAnalysisRunView(codexrView.section('analyse').body, api.analysis, {
    onStatus: (message) => workbench.setStatus(message),
    onStarted: (title, automatic) => {
        runningAnalysis = title;
        startupAnimation.analysisStarted(automatic);
        notifications.progress('analysis', { title });
        agentWorkbench.analysisProgress({ title });
    },
    onFinished: (ok, message, quiet) => {
        runningAnalysis = null;
        startupAnimation.analysisFinished(ok);
        notifications.endProgress('analysis');
        agentWorkbench.analysisProgress(null);
        // A launched scene is announced by the core itself ("... Server running on port N").
        if (!ok && !quiet) {
            notifications.notify('error', message, { actions: [showOutputAction('core')] });
        }
    },
    autoAllowed: () => experimentPanel?.sceneAllowed() ?? true,
});
// #398: the editor's context menu offers "Run Last" and enables its analyses as this view allows.
runView.onDidChange(() => editors?.refreshAnalysisMenu());
/** The scene this window shows, until it closes. */
let openScene: SceneInfo | null = null;
const scenePanel = createScenePanel(workbench.sceneArea, api.analysis, {
    setVisible: (visible) => {
        if (!visible) {
            // Closed from its header, the Scene section, a stopped server or a new folder: the section follows.
            openScene = null;
            sceneSection.close();
            sceneHighlight.sceneClosed();
        }
        workbench.setSceneVisible(visible);
        editors?.setSceneShown(visible);
        notifications.setRightInset(visible ? workbench.sceneArea.getBoundingClientRect().width : 0);
        experimentPanel?.sceneVisible(visible);
    },
    onError: (message) => workbench.setStatus(message),
});
// #1027: experiment mode. While the study's condition turns the Code-XR views off, the scene closes (and main refuses new ones).
experimentPanel = createExperimentPanel({
    api: api.experiment,
    statusSlot: workbench.trustStatus.parentElement ?? workbench.extensionStatusLeft,
    onSceneAllowed: (allowed) => {
        if (!allowed && openScene) {
            scenePanel.close();
            notifications.notify('info', t('experiment.sceneOff'));
        }
    },
    onError: (message) => workbench.setStatus(message),
});
registry.register({ id: 'experiment.open', category: t('category.view'), title: t('experiment.open'), run: () => experimentPanel?.open() });
api.analysis.onDidOpenScene((scene) => {
    openScene = scene;
    startupAnimation.afterAnimation(() => scenePanel.show(scene));
    sceneSection.show(scene);
    sceneHighlight.sceneOpened(scene);
    sceneNotes.sceneOpened();
});
// #397: the server behind the scene was stopped (Servers section, Stop all...): its scene closes.
api.codexr.onDidCloseScene((event) => {
    if (openScene?.url === event.url) {
        openScene = null;
        scenePanel.close();
    }
});
// #16: "Open in editor" on a dependency-graph node, a LivePanel row. The
// path was resolved and checked against the open folder by the main process.
api.analysis.onDidRequestOpenInEditor(({ path, line }) => {
    void editorGroup().then((group) => line === undefined ? group.open(path) : group.openAt(path, line, 1, 0));
});
api.python.onDidChangeStatus((status) => {
    pythonView.show(status);
    notifyPython(status);
});
api.python.status().then((status) => {
    pythonView.show(status);
    notifyPython(status);
}, (error: unknown) => workbench.setStatus(`Could not check Python: ${String(error)}`));
api.app.onNotification((notification) => {
    workbench.setStatus(notification.message);
    // Epic #265: the scene re-analyses on every change an agent makes; a toast
    // per save would bury the chat, and the scene itself shows the update.
    if (notification.severity === 'info' && /Code-XR re-analysis updated/.test(notification.message)) {
        return;
    }
    notifications.notify(notification.severity, notification.message, notification.severity === 'error' ? { actions: [showOutputAction('core')] } : {});
});
// #153: the core's long tasks (the Python set-up steps, the language parsers...) as progress notifications.
api.app.onProgress((progress) => {
    const key = `core-${progress.id}`;
    if (lastPythonState === 'installing') {
        // The Python set-up's own steps already move its single notification.
        return;
    }
    if (runningAnalysis !== null && /analysis/i.test(progress.title)) {
        // CI2: one toast per analysis. The core reports its files ("242/399 (60%) - file.ts")
        // under its own title; they move the bar of the analysis this window started.
        if (!progress.done) {
            const update = { title: runningAnalysis, message: progress.message, percent: progress.percent };
            notifications.progress('analysis', update);
            agentWorkbench.analysisProgress(update);
        }
        return;
    }
    if (progress.done) {
        notifications.endProgress(key);
    } else {
        notifications.progress(key, { title: progress.title, message: progress.message, percent: progress.percent });
    }
});

/**
 * #154: the Python environment installs itself at start-up; its progress
 * shows as a notification while it runs, then one notification says how it
 * ended (with Retry on a failure). A missing Python is said once.
 */
let lastPythonState: PythonEnvStatus['state'] | null = null;
function notifyPython(status: PythonEnvStatus): void {
    const previous = lastPythonState;
    lastPythonState = status.state;
    if (status.state === 'installing') {
        notifications.progress('python', { title: t('python.installing'), message: status.message, percent: status.progress });
        return;
    }
    notifications.endProgress('python');
    if (previous === 'installing') {
        if (status.state === 'ready') {
            notifications.notify('info', t('python.installed'));
        } else {
            notifications.notify('error', t('python.installFailed'), {
                detail: status.detail ?? status.message,
                actions: [{ label: t('action.retry'), run: () => void api.python.setUp() }, showOutputAction('python')],
            });
        }
    } else if (status.state === 'missing-python' && previous !== 'missing-python') {
        notifications.notify('warning', status.message, { detail: status.detail });
    }
}

// #499: what the first file and the first terminal need is loaded once the explorer is on screen and
// the page is idle, so neither waits for its chunks to be compiled (hundreds of milliseconds on
// JavaScriptCore, which keeps no code cache across launches). Nothing is created: no editor, model,
// language client or terminal starts before it is asked for. O36 (#539): except Monaco's editor
// worker, started once Monaco is loaded, so it has loaded too when the first file opens
// (editor/editorWorkerSlot.ts; started before Monaco's chunks it competed with them on WebKit).
// O30 (#533): then a throwaway editor is drawn once, offscreen, so the first file does not wait for
// JavaScriptCore to compile the editor's widget and first render (startup/editorWarmUpPolicy.ts).
void explorerListed
    .then(() => afterIdle(WARM_UP_DELAY_MS))
    .then(() => editorModules())
    .then(() => startEditorWorkerEarly())
    .then(() => afterIdle(WARM_UP_DELAY_MS))
    .then(() => warmUpEditorIfWanted())
    .then(() => afterIdle(WARM_UP_DELAY_MS))
    .then(() => terminal.preload())
    .catch((error: unknown) => console.warn(`[code-xr-ide] Loading the editor and the terminal ahead failed: ${String(error)}`));

async function warmUpEditorIfWanted(): Promise<void> {
    if (!editorWarmUpWanted(benchOptions(window.location.search), editorsLoading !== null)) {
        return;
    }
    const { warmUpEditor } = await import('./editor/editorWarmUp.ts');
    // Checked again: a file may have been opened while the module loaded.
    if (editorsLoading !== null) {
        return;
    }
    try {
        const warmUp = warmUpEditor();
        editorWarmUp = warmUp;
        await warmUp.done;
    } catch (error: unknown) {
        // Only an optimisation: the terminal is still loaded ahead after it.
        console.warn(`[code-xr-ide] Warming the editor up failed: ${String(error)}`);
    } finally {
        editorWarmUp = null;
    }
}

// scripts/bench.mjs: a benchmark run (`--codexr-bench`) times a session start from here; a normal window does nothing.
startBenchIfRequested({ api, toggleTerminal: () => terminal.toggle() });
startupMark('main-done');
