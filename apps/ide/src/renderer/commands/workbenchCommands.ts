import type { CommandDefinition, CommandRegistry } from './commandRegistry.ts';
import type { CloseKind } from '../editor/tabsModel.ts';
import { EDITOR_COMMANDS, EDITOR_INDEX_COMMANDS } from '../../shared/defaultKeybindings.ts';
import { ANALYSIS_KINDS, ANALYSIS_KIND_INFO, type AnalysisKind } from '../../shared/analysisKinds.ts';

/**
 * The IDE's built-in commands (#18). Each feature hands in what it can do and
 * this module gives it a name and a category. Their keys live in one table,
 * shared/defaultKeybindings.ts (CI14, #406), which the registry, the
 * application menu (`src/main/menu.ts`) and the tests read, so they cannot
 * disagree.
 */

export interface WorkbenchCommandTargets {
    openCommandPalette(): void;
    goToLine(): void;
    quickOpen(): void;
    goToSymbol(): void;
    /** #287: quick open on "#", the workspace's symbols from the language servers. */
    showAllSymbols(): void;
    hasActiveEditor(): boolean;
    /** #256: any tab is active, a text editor or a custom one (a PDF, an image). */
    hasActiveTab(): boolean;
    changeIndentation(): void;
    changeEndOfLine(): void;
    changeLanguageMode(): void;
    openFolder(): void;
    hasFolder(): boolean;
    newFile(): void;
    newFolder(): void;
    save(): void;
    /** A text editor is active, or the keybindings.json tab (CI14). */
    canSave(): boolean;
    saveAll(): void;
    closeEditor(): void;
    toggleTerminal(): void;
    newTerminal(): void;
    closeTerminalPanel(): void;
    /** #286: the find widget over the focused terminal. */
    findInTerminal(): void;
    terminalHasFocus(): boolean;
    showOutput(): void;
    showProblems(): void;
    showView(view: 'explorer' | 'search' | 'scm' | 'settings'): void;
    /** #396: the Code-XR view, with one of its sections opened. */
    showCodeXr(section?: 'analyse' | 'scene'): void;
    openSettings(): void;
    openFolderSettingsFile(): void;
    openKeybindings(): void;
    selectColorTheme(): void;
    formatDocument(): void;
    showSearch(): void;
    /** #398: a kind of the catalogue on the project, the active editor's file or that file's folder. */
    analyse(kind: AnalysisKind): void;
    canAnalyse(kind: AnalysisKind): boolean;
    setUpPython(): void;
    closeScene(): void;
    hasScene(): boolean;
    toggleSideBar(): void;
    togglePanel(): void;
    toggleMaximizedPanel(): void;
    hasPanel(): boolean;
    toggleZenMode(): void;
    resetLayout(): void;
    closeEditors(kind: CloseKind): void;
    cycleEditor(delta: number): void;
    keepEditor(): void;
    copyActivePath(kind: 'absolute' | 'relative'): void;
    revealActiveFile(): void;
    revealActiveFileInScene(): void;
    analyzeActiveFileInScene(): void;
    hasEditors(): boolean;
    /** #168: opens the active file in the other editor group, creating it on first use. */
    splitEditor(): void;
    /** #168: focuses group 0 or 1; returns false when that group does not exist. */
    focusEditorGroup(index: number): boolean;
    /** #177: trust, or restrict, the open folder. */
    manageWorkspaceTrust(): void;
    /** #179: the Markdown preview beside the editor, on the active file. */
    openMarkdownPreview(): void;
    /** #253: the preview as a tab of its own. */
    openMarkdownPreviewTab(): void;
    /** #288: the active file against its text on disk. */
    compareWithSaved(): void;
    canPreviewMarkdown(): boolean;
    /** #176: the folder's tasks, the active file with its interpreter, and the user tasks file. */
    runTask(): void;
    runCurrentFile(): void;
    configureTasks(): void;
    /** #175: turns the cursor line's blame on or off (the user setting). */
    toggleInlineBlame(): void;
    /** CI9 (#401): auto save on (after a delay) or off. */
    toggleAutoSave(): void;
    /** CI12 (#404): the welcome card and the guided tour, again. */
    startTour(): void;
    /** CI10 (#402): the file and editor basics. */
    saveAs(): void;
    revertFile(): void;
    reopenClosedEditor(): void;
    closeFolder(): void;
    toggleWordWrap(): void;
    toggleMinimap(): void;
    /** Find in the focused terminal, else in the active editor. */
    find(): void;
    /** Runs a Monaco action on the active editor (`editor.action.startFindReplaceAction`, `editor.action.commentLine`...). */
    editorAction(actionId: string): void;
    /** CI14 (#406): activates the tab at `index` of the active group (-1: the last one). */
    openEditorAtIndex(index: number): void;
    /** CI14 (#406): keybindings.json in an editor tab. */
    openKeybindingsFile(): void;
}

export function workbenchCommands(targets: WorkbenchCommandTargets): CommandDefinition[] {
    return [
        { id: 'workbench.commandPalette', category: 'View', title: 'Command Palette…', recordRecent: false, run: targets.openCommandPalette },
        { id: 'workbench.quickOpen', category: 'Go', title: 'Go to File…', recordRecent: false, run: targets.quickOpen },
        { id: 'editor.goToSymbol', category: 'Go', title: 'Go to Symbol in Editor…', enabled: targets.hasActiveEditor, run: targets.goToSymbol },
        { id: 'workbench.action.showAllSymbols', category: 'Go', title: 'Go to Symbol in Workspace…', enabled: targets.hasFolder, recordRecent: false, run: targets.showAllSymbols },
        { id: 'editor.goToLine', category: 'Go', title: 'Go to Line/Column…', enabled: targets.hasActiveEditor, run: targets.goToLine },
        { id: 'editor.formatDocument', category: 'Editor', title: 'Format Document', enabled: targets.hasActiveEditor, run: targets.formatDocument },
        { id: 'editor.changeIndentation', category: 'Editor', title: 'Indent Using…', enabled: targets.hasActiveEditor, run: targets.changeIndentation },
        { id: 'editor.changeEndOfLine', category: 'Editor', title: 'Change End of Line Sequence', enabled: targets.hasActiveEditor, run: targets.changeEndOfLine },
        { id: 'editor.changeLanguageMode', category: 'Editor', title: 'Change Language Mode', enabled: targets.hasActiveEditor, run: targets.changeLanguageMode },
        { id: 'workspace.openFolder', category: 'File', title: 'Open Folder…', run: targets.openFolder },
        { id: 'file.newFile', category: 'File', title: 'New File…', enabled: targets.hasFolder, run: targets.newFile },
        { id: 'file.newFolder', category: 'File', title: 'New Folder…', enabled: targets.hasFolder, run: targets.newFolder },
        { id: 'file.save', category: 'File', title: 'Save', enabled: targets.canSave, run: targets.save },
        { id: 'file.saveAll', category: 'File', title: 'Save All', run: targets.saveAll },
        // CI10 (#402): the file and editor basics every IDE has.
        { id: 'file.saveAs', category: 'File', title: 'Save As...', enabled: targets.hasActiveEditor, run: targets.saveAs },
        { id: 'file.revert', category: 'File', title: 'Revert File', enabled: targets.hasActiveEditor, run: targets.revertFile },
        // CI9 (#401): File > Auto Save; the status bar shows it while it is on.
        { id: 'file.toggleAutoSave', category: 'File', title: 'Toggle Auto Save', run: targets.toggleAutoSave },
        { id: 'help.startTour', category: 'Help', title: 'Start the Guided Tour', run: targets.startTour },
        { id: 'editor.reopenClosed', category: 'View', title: 'Reopen Closed Editor', enabled: targets.hasFolder, run: targets.reopenClosedEditor },
        { id: 'workspace.closeFolder', category: 'File', title: 'Close Folder', enabled: targets.hasFolder, run: targets.closeFolder },
        { id: 'editor.toggleWordWrap', category: 'View', title: 'Toggle Word Wrap', run: targets.toggleWordWrap },
        { id: 'editor.toggleMinimap', category: 'View', title: 'Toggle Minimap', run: targets.toggleMinimap },
        { id: 'editor.find', category: 'Edit', title: 'Find', enabled: () => targets.hasActiveEditor() || targets.terminalHasFocus(), recordRecent: false, run: targets.find },
        { id: 'editor.replace', category: 'Edit', title: 'Replace', enabled: targets.hasActiveEditor, recordRecent: false, run: () => targets.editorAction('editor.action.startFindReplaceAction') },
        { id: 'editor.toggleLineComment', category: 'Edit', title: 'Toggle Line Comment', enabled: targets.hasActiveEditor, run: () => targets.editorAction('editor.action.commentLine') },
        { id: 'editor.toggleBlockComment', category: 'Edit', title: 'Toggle Block Comment', enabled: targets.hasActiveEditor, run: () => targets.editorAction('editor.action.blockComment') },
        { id: 'editor.close', category: 'View', title: 'Close Editor', enabled: targets.hasActiveTab, run: targets.closeEditor },
        { id: 'editor.closeOthers', category: 'View', title: 'Close Other Editors', enabled: targets.hasActiveTab, run: () => targets.closeEditors('others') },
        { id: 'editor.closeToTheRight', category: 'View', title: 'Close Editors to the Right', enabled: targets.hasActiveTab, run: () => targets.closeEditors('right') },
        { id: 'editor.closeSaved', category: 'View', title: 'Close Saved Editors', enabled: targets.hasEditors, run: () => targets.closeEditors('saved') },
        { id: 'editor.closeAll', category: 'View', title: 'Close All Editors', enabled: targets.hasEditors, run: () => targets.closeEditors('all') },
        { id: 'editor.next', category: 'View', title: 'Open Next Editor', enabled: targets.hasEditors, recordRecent: false, run: () => targets.cycleEditor(1) },
        { id: 'editor.previous', category: 'View', title: 'Open Previous Editor', enabled: targets.hasEditors, recordRecent: false, run: () => targets.cycleEditor(-1) },
        { id: 'editor.splitRight', category: 'View', title: 'Split Editor Right', enabled: targets.hasActiveTab, run: targets.splitEditor },
        { id: 'workbench.focusFirstEditorGroup', category: 'View', title: 'Focus First Editor Group', recordRecent: false, run: () => { targets.focusEditorGroup(0); } },
        { id: 'workbench.focusSecondEditorGroup', category: 'View', title: 'Focus Second Editor Group', recordRecent: false, run: () => { if (!targets.focusEditorGroup(1)) { targets.splitEditor(); } } },
        { id: 'workbench.trust.manage', category: 'Workspaces', title: 'Manage Workspace Trust', enabled: targets.hasFolder, run: targets.manageWorkspaceTrust },
        { id: 'markdown.showPreviewToSide', category: 'Markdown', title: 'Open Preview to the Side', enabled: targets.canPreviewMarkdown, run: targets.openMarkdownPreview },
        { id: 'workbench.files.action.compareWithSaved', category: 'File', title: 'Compare Active File with Saved', enabled: targets.hasActiveEditor, run: targets.compareWithSaved },
        { id: 'markdown.showPreview', category: 'Markdown', title: 'Open Preview', enabled: targets.canPreviewMarkdown, run: targets.openMarkdownPreviewTab },
        { id: 'editor.keep', category: 'View', title: 'Keep Editor', enabled: targets.hasActiveTab, run: targets.keepEditor },
        { id: 'file.copyPath', category: 'File', title: 'Copy Path of Active File', enabled: targets.hasActiveTab, run: () => targets.copyActivePath('absolute') },
        { id: 'file.copyRelativePath', category: 'File', title: 'Copy Relative Path of Active File', enabled: targets.hasActiveTab, run: () => targets.copyActivePath('relative') },
        { id: 'file.revealInExplorer', category: 'File', title: 'Reveal Active File in Explorer', enabled: targets.hasActiveTab, run: targets.revealActiveFile },
        { id: 'workbench.action.tasks.runTask', category: 'Tasks', title: 'Run Task', enabled: targets.hasFolder, run: targets.runTask },
        { id: 'workbench.action.tasks.configureTaskRunner', category: 'Tasks', title: 'Configure Tasks', enabled: targets.hasFolder, run: targets.configureTasks },
        { id: 'workbench.action.runCurrentFile', category: 'Run', title: 'Run Current File', enabled: targets.hasActiveEditor, run: targets.runCurrentFile },
        { id: 'git.blame.toggleInline', category: 'Git', title: 'Toggle Inline Blame', run: targets.toggleInlineBlame },
        { id: 'terminal.toggle', category: 'View', title: 'Toggle Terminal', run: targets.toggleTerminal },
        { id: 'terminal.new', category: 'Terminal', title: 'Create New Terminal', run: targets.newTerminal },
        // #286: Ctrl+F belongs to the terminal only while it has focus; elsewhere the key is left to Monaco's own find.
        { id: 'terminal.find', category: 'Terminal', title: 'Find in Terminal', enabled: targets.terminalHasFocus, recordRecent: false, run: targets.findInTerminal },
        { id: 'terminal.closePanel', category: 'Terminal', title: 'Close Terminal Panel', run: targets.closeTerminalPanel },
        { id: 'workbench.problems.show', category: 'View', title: 'Show Problems', run: targets.showProblems },
        { id: 'workbench.output.show', category: 'View', title: 'Show Output', run: targets.showOutput },
        { id: 'view.showExplorer', category: 'View', title: 'Show Explorer', run: () => targets.showView('explorer') },
        { id: 'search.show', category: 'View', title: 'Search in Files', enabled: targets.hasFolder, run: targets.showSearch },
        { id: 'view.toggleSideBar', category: 'View', title: 'Toggle Side Bar Visibility', run: targets.toggleSideBar },
        { id: 'view.togglePanel', category: 'View', title: 'Toggle Panel Visibility', run: targets.togglePanel },
        { id: 'view.toggleMaximizedPanel', category: 'View', title: 'Toggle Maximized Panel', enabled: targets.hasPanel, run: targets.toggleMaximizedPanel },
        { id: 'view.toggleZenMode', category: 'View', title: 'Toggle Zen Mode', run: targets.toggleZenMode },
        { id: 'view.resetLayout', category: 'View', title: 'Reset Layout', run: targets.resetLayout },
        { id: 'workbench.openSettings', category: 'Preferences', title: 'Open Settings', run: targets.openSettings },
        { id: 'workbench.selectTheme', category: 'Preferences', title: 'Color Theme', run: targets.selectColorTheme },
        { id: 'workbench.openKeybindings', category: 'Preferences', title: 'Open Keyboard Shortcuts', run: targets.openKeybindings },
        { id: 'workbench.openFolderSettingsFile', category: 'Preferences', title: 'Open Folder Settings (JSON)', enabled: targets.hasFolder, run: targets.openFolderSettingsFile },
        // #396: the Analysis and XR scene views became the Code-XR view; both commands land on its section.
        { id: 'view.showAnalysis', category: 'View', title: 'Show Code-XR', run: () => targets.showCodeXr('analyse') },
        { id: 'view.showXrScene', category: 'View', title: 'Show XR Scene', run: () => targets.showCodeXr('scene') },
        // #398: every analysis kind, from the one table the menus read too.
        ...ANALYSIS_KINDS.map((kind: AnalysisKind): CommandDefinition => ({
            id: ANALYSIS_KIND_INFO[kind].commandId,
            category: 'Code-XR',
            title: ANALYSIS_KIND_INFO[kind].label,
            enabled: () => targets.canAnalyse(kind),
            run: () => targets.analyse(kind),
        })),
        { id: 'codexr.setUpPython', category: 'Code-XR', title: 'Set Up or Repair the Python Environment', run: targets.setUpPython },
        { id: 'codexr.revealInScene', category: 'Code-XR', title: 'Reveal Active File in XR Scene', enabled: () => targets.hasScene() && targets.hasActiveEditor(), run: targets.revealActiveFileInScene },
        { id: 'codexr.analyzeInScene', category: 'Code-XR', title: 'Analyze Active File in XR Scene', enabled: () => targets.hasScene() && targets.hasActiveEditor(), run: targets.analyzeActiveFileInScene },
        { id: 'codexr.closeScene', category: 'Code-XR', title: 'Close the XR Scene', enabled: targets.hasScene, run: targets.closeScene },
        // CI14 (#406): VS Code's keys for the views and tabs, and keybindings.json as text.
        { id: 'view.showScm', category: 'View', title: 'Show Source Control', run: () => targets.showView('scm') },
        ...EDITOR_INDEX_COMMANDS.map((id, index): CommandDefinition => ({
            id,
            category: 'View',
            title: index === EDITOR_INDEX_COMMANDS.length - 1 ? 'Open Last Editor in Group' : `Open Editor at Index ${index + 1}`,
            enabled: targets.hasEditors,
            recordRecent: false,
            run: () => targets.openEditorAtIndex(index === EDITOR_INDEX_COMMANDS.length - 1 ? -1 : index),
        })),
        { id: 'workbench.openKeybindingsFile', category: 'Preferences', title: 'Open Keyboard Shortcuts (JSON)', run: targets.openKeybindingsFile },
        // Monaco's own actions, listed so they can be found and given other keys (Monaco listens for them).
        ...EDITOR_COMMANDS.map(({ id, title }): CommandDefinition => ({
            id,
            category: 'Editor',
            title,
            enabled: targets.hasActiveEditor,
            run: () => targets.editorAction(id),
        })),
    ];
}

/** Registers the built-in commands; throws on a duplicate ID like any registration. */
export function registerWorkbenchCommands(registry: CommandRegistry, targets: WorkbenchCommandTargets): void {
    for (const command of workbenchCommands(targets)) {
        registry.register(command);
    }
}
