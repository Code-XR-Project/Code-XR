import { t } from '../../shared/i18n/i18n.ts';
import type { CommandDefinition, CommandRegistry } from './commandRegistry.ts';
import type { CloseKind } from '../editor/tabsModel.ts';
import { menuKeybinding, MENU_KEYBINDINGS, MENU_SHOWN_KEYBINDINGS } from '../../shared/keybindings.ts';
import { ANALYSIS_KINDS, ANALYSIS_KIND_INFO, type AnalysisKind } from '../../shared/analysisKinds.ts';

export { MENU_KEYBINDINGS };

/**
 * The IDE's built-in commands (#18). Each feature hands in what it can do and
 * this module gives it a name, a category and a key. Keys marked `menu` come
 * from `MENU_KEYBINDINGS` (shared/keybindings.ts, `menuKeybinding` for the
 * platform), the same table `src/main/menu.ts` reads, so the two cannot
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
    showView(view: 'explorer' | 'search' | 'settings'): void;
    /** #396: the Code-XR view, with one of its sections opened. */
    showCodeXr(section?: 'analyse' | 'scene'): void;
    openSettings(): void;
    openFolderSettingsFile(): void;
    openKeybindings(): void;
    selectColorTheme(): void;
    /** CI13 (#405): the language picker; the window reloads in the chosen language. */
    configureDisplayLanguage(): void;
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
}

export function workbenchCommands(targets: WorkbenchCommandTargets, platform = 'linux'): CommandDefinition[] {
    const menu = (id: string): Pick<CommandDefinition, 'keybinding' | 'keybindingSource'> => {
        const keybinding = menuKeybinding(id, platform);
        return keybinding ? { keybinding, keybindingSource: 'menu' } : {};
    };
    /** A key the menu only shows: the workbench's handler listens for it. */
    const shownInMenu = (id: string): Pick<CommandDefinition, 'keybinding'> => {
        const keybinding = MENU_SHOWN_KEYBINDINGS[id];
        return keybinding ? { keybinding } : {};
    };
    return [
        { id: 'workbench.commandPalette', category: t('category.view'), title: t('command.workbench.commandPalette'), ...menu('workbench.commandPalette'), secondaryKeybindings: ['F1'], recordRecent: false, run: targets.openCommandPalette },
        { id: 'workbench.quickOpen', category: t('category.go'), title: t('command.workbench.quickOpen'), ...menu('workbench.quickOpen'), recordRecent: false, run: targets.quickOpen },
        { id: 'editor.goToSymbol', category: t('category.go'), title: t('command.editor.goToSymbol'), ...menu('editor.goToSymbol'), enabled: targets.hasActiveEditor, run: targets.goToSymbol },
        { id: 'workbench.action.showAllSymbols', category: t('category.go'), title: t('command.workbench.action.showAllSymbols'), keybinding: 'CmdOrCtrl+T', enabled: targets.hasFolder, recordRecent: false, run: targets.showAllSymbols },
        { id: 'editor.goToLine', category: t('category.go'), title: t('command.editor.goToLine'), ...menu('editor.goToLine'), enabled: targets.hasActiveEditor, run: targets.goToLine },
        { id: 'editor.formatDocument', category: t('category.editor'), title: t('command.editor.formatDocument'), keybinding: 'Shift+Alt+F', enabled: targets.hasActiveEditor, run: targets.formatDocument },
        { id: 'editor.changeIndentation', category: t('category.editor'), title: t('command.editor.changeIndentation'), enabled: targets.hasActiveEditor, run: targets.changeIndentation },
        { id: 'editor.changeEndOfLine', category: t('category.editor'), title: t('command.editor.changeEndOfLine'), enabled: targets.hasActiveEditor, run: targets.changeEndOfLine },
        { id: 'editor.changeLanguageMode', category: t('category.editor'), title: t('command.editor.changeLanguageMode'), enabled: targets.hasActiveEditor, run: targets.changeLanguageMode },
        { id: 'workspace.openFolder', category: t('category.file'), title: t('command.workspace.openFolder'), ...menu('workspace.openFolder'), run: targets.openFolder },
        { id: 'file.newFile', category: t('category.file'), title: t('command.file.newFile'), ...menu('file.newFile'), enabled: targets.hasFolder, run: targets.newFile },
        { id: 'file.newFolder', category: t('category.file'), title: t('command.file.newFolder'), enabled: targets.hasFolder, run: targets.newFolder },
        { id: 'file.save', category: t('category.file'), title: t('command.file.save'), ...menu('file.save'), enabled: targets.hasActiveEditor, run: targets.save },
        { id: 'file.saveAll', category: t('category.file'), title: t('command.file.saveAll'), ...menu('file.saveAll'), run: targets.saveAll },
        // CI10 (#402): the file and editor basics every IDE has.
        { id: 'file.saveAs', category: t('category.file'), title: t('command.file.saveAs'), ...menu('file.saveAs'), enabled: targets.hasActiveEditor, run: targets.saveAs },
        { id: 'file.revert', category: t('category.file'), title: t('command.file.revert'), enabled: targets.hasActiveEditor, run: targets.revertFile },
        // CI9 (#401): File > Auto Save; the status bar shows it while it is on.
        { id: 'file.toggleAutoSave', category: t('category.file'), title: t('command.file.toggleAutoSave'), run: targets.toggleAutoSave },
        { id: 'help.startTour', category: t('category.help'), title: t('command.help.startTour'), run: targets.startTour },
        { id: 'editor.reopenClosed', category: t('category.view'), title: t('command.editor.reopenClosed'), ...menu('editor.reopenClosed'), enabled: targets.hasFolder, run: targets.reopenClosedEditor },
        { id: 'workspace.closeFolder', category: t('category.file'), title: t('command.workspace.closeFolder'), keybinding: 'CmdOrCtrl+K F', enabled: targets.hasFolder, run: targets.closeFolder },
        { id: 'editor.toggleWordWrap', category: t('category.view'), title: t('command.editor.toggleWordWrap'), ...shownInMenu('editor.toggleWordWrap'), run: targets.toggleWordWrap },
        { id: 'editor.toggleMinimap', category: t('category.view'), title: t('command.editor.toggleMinimap'), run: targets.toggleMinimap },
        { id: 'editor.find', category: t('category.edit'), title: t('command.editor.find'), ...menu('editor.find'), enabled: () => targets.hasActiveEditor() || targets.terminalHasFocus(), recordRecent: false, run: targets.find },
        { id: 'editor.replace', category: t('category.edit'), title: t('command.editor.replace'), ...menu('editor.replace'), enabled: targets.hasActiveEditor, recordRecent: false, run: () => targets.editorAction('editor.action.startFindReplaceAction') },
        { id: 'editor.toggleLineComment', category: t('category.edit'), title: t('command.editor.toggleLineComment'), ...menu('editor.toggleLineComment'), enabled: targets.hasActiveEditor, run: () => targets.editorAction('editor.action.commentLine') },
        { id: 'editor.toggleBlockComment', category: t('category.edit'), title: t('command.editor.toggleBlockComment'), ...menu('editor.toggleBlockComment'), enabled: targets.hasActiveEditor, run: () => targets.editorAction('editor.action.blockComment') },
        { id: 'editor.close', category: t('category.view'), title: t('command.editor.close'), ...menu('editor.close'), enabled: targets.hasActiveTab, run: targets.closeEditor },
        { id: 'editor.closeOthers', category: t('category.view'), title: t('command.editor.closeOthers'), enabled: targets.hasActiveTab, run: () => targets.closeEditors('others') },
        { id: 'editor.closeToTheRight', category: t('category.view'), title: t('command.editor.closeToTheRight'), enabled: targets.hasActiveTab, run: () => targets.closeEditors('right') },
        { id: 'editor.closeSaved', category: t('category.view'), title: t('command.editor.closeSaved'), keybinding: 'CmdOrCtrl+K U', enabled: targets.hasEditors, run: () => targets.closeEditors('saved') },
        { id: 'editor.closeAll', category: t('category.view'), title: t('command.editor.closeAll'), keybinding: 'CmdOrCtrl+K W', enabled: targets.hasEditors, run: () => targets.closeEditors('all') },
        { id: 'editor.next', category: t('category.view'), title: t('command.editor.next'), keybinding: 'Ctrl+PageDown', secondaryKeybindings: ['Ctrl+Tab'], enabled: targets.hasEditors, recordRecent: false, run: () => targets.cycleEditor(1) },
        { id: 'editor.previous', category: t('category.view'), title: t('command.editor.previous'), keybinding: 'Ctrl+PageUp', secondaryKeybindings: ['Ctrl+Shift+Tab'], enabled: targets.hasEditors, recordRecent: false, run: () => targets.cycleEditor(-1) },
        { id: 'editor.splitRight', category: t('category.view'), title: t('command.editor.splitRight'), keybinding: 'CmdOrCtrl+\\', enabled: targets.hasActiveTab, run: targets.splitEditor },
        { id: 'workbench.focusFirstEditorGroup', category: t('category.view'), title: t('command.workbench.focusFirstEditorGroup'), keybinding: 'CmdOrCtrl+1', recordRecent: false, run: () => { targets.focusEditorGroup(0); } },
        { id: 'workbench.focusSecondEditorGroup', category: t('category.view'), title: t('command.workbench.focusSecondEditorGroup'), keybinding: 'CmdOrCtrl+2', recordRecent: false, run: () => { if (!targets.focusEditorGroup(1)) { targets.splitEditor(); } } },
        { id: 'workbench.trust.manage', category: t('category.workspaces'), title: t('command.workbench.trust.manage'), enabled: targets.hasFolder, run: targets.manageWorkspaceTrust },
        { id: 'markdown.showPreviewToSide', category: t('category.markdown'), title: t('command.markdown.showPreviewToSide'), keybinding: 'CmdOrCtrl+K V', enabled: targets.canPreviewMarkdown, run: targets.openMarkdownPreview },
        { id: 'workbench.files.action.compareWithSaved', category: t('category.file'), title: t('command.workbench.files.action.compareWithSaved'), keybinding: 'CmdOrCtrl+K D', enabled: targets.hasActiveEditor, run: targets.compareWithSaved },
        { id: 'markdown.showPreview', category: t('category.markdown'), title: t('command.markdown.showPreview'), keybinding: 'CmdOrCtrl+Shift+V', enabled: targets.canPreviewMarkdown, run: targets.openMarkdownPreviewTab },
        { id: 'editor.keep', category: t('category.view'), title: t('command.editor.keep'), keybinding: 'CmdOrCtrl+K Enter', enabled: targets.hasActiveTab, run: targets.keepEditor },
        { id: 'file.copyPath', category: t('category.file'), title: t('command.file.copyPath'), enabled: targets.hasActiveTab, run: () => targets.copyActivePath('absolute') },
        { id: 'file.copyRelativePath', category: t('category.file'), title: t('command.file.copyRelativePath'), enabled: targets.hasActiveTab, run: () => targets.copyActivePath('relative') },
        { id: 'file.revealInExplorer', category: t('category.file'), title: t('command.file.revealInExplorer'), enabled: targets.hasActiveTab, run: targets.revealActiveFile },
        { id: 'workbench.action.tasks.runTask', category: t('category.tasks'), title: t('command.workbench.action.tasks.runTask'), enabled: targets.hasFolder, run: targets.runTask },
        { id: 'workbench.action.tasks.configureTaskRunner', category: t('category.tasks'), title: t('command.workbench.action.tasks.configureTaskRunner'), enabled: targets.hasFolder, run: targets.configureTasks },
        { id: 'workbench.action.runCurrentFile', category: t('category.run'), title: t('command.workbench.action.runCurrentFile'), keybinding: 'CmdOrCtrl+F5', enabled: targets.hasActiveEditor, run: targets.runCurrentFile },
        { id: 'git.blame.toggleInline', category: t('category.git'), title: t('command.git.blame.toggleInline'), run: targets.toggleInlineBlame },
        { id: 'terminal.toggle', category: t('category.view'), title: t('command.terminal.toggle'), ...menu('terminal.toggle'), run: targets.toggleTerminal },
        { id: 'terminal.new', category: t('category.terminal'), title: t('command.terminal.new'), ...menu('terminal.new'), run: targets.newTerminal },
        // #286: Ctrl+F belongs to the terminal only while it has focus; elsewhere the key is left to Monaco's own find.
        { id: 'terminal.find', category: t('category.terminal'), title: t('command.terminal.find'), keybinding: 'CmdOrCtrl+F', enabled: targets.terminalHasFocus, recordRecent: false, run: targets.findInTerminal },
        { id: 'terminal.closePanel', category: t('category.terminal'), title: t('command.terminal.closePanel'), run: targets.closeTerminalPanel },
        { id: 'workbench.problems.show', category: t('category.view'), title: t('command.workbench.problems.show'), keybinding: 'CmdOrCtrl+Shift+M', run: targets.showProblems },
        { id: 'workbench.output.show', category: t('category.view'), title: t('command.workbench.output.show'), keybinding: 'CmdOrCtrl+Shift+U', run: targets.showOutput },
        { id: 'view.showExplorer', category: t('category.view'), title: t('command.view.showExplorer'), keybinding: 'CmdOrCtrl+Shift+E', run: () => targets.showView('explorer') },
        { id: 'search.show', category: t('category.view'), title: t('command.search.show'), ...shownInMenu('search.show'), enabled: targets.hasFolder, run: targets.showSearch },
        { id: 'view.toggleSideBar', category: t('category.view'), title: t('command.view.toggleSideBar'), ...menu('view.toggleSideBar'), run: targets.toggleSideBar },
        { id: 'view.togglePanel', category: t('category.view'), title: t('command.view.togglePanel'), ...menu('view.togglePanel'), run: targets.togglePanel },
        { id: 'view.toggleMaximizedPanel', category: t('category.view'), title: t('command.view.toggleMaximizedPanel'), enabled: targets.hasPanel, run: targets.toggleMaximizedPanel },
        { id: 'view.toggleZenMode', category: t('category.view'), title: t('command.view.toggleZenMode'), keybinding: 'CmdOrCtrl+K Z', run: targets.toggleZenMode },
        { id: 'view.resetLayout', category: t('category.view'), title: t('command.view.resetLayout'), run: targets.resetLayout },
        { id: 'workbench.openSettings', category: t('category.preferences'), title: t('command.workbench.openSettings'), ...menu('workbench.openSettings'), run: targets.openSettings },
        { id: 'workbench.selectTheme', category: t('category.preferences'), title: t('command.workbench.selectTheme'), keybinding: 'CmdOrCtrl+K CmdOrCtrl+T', run: targets.selectColorTheme },
        { id: 'workbench.configureDisplayLanguage', category: t('category.preferences'), title: t('command.workbench.configureDisplayLanguage'), run: targets.configureDisplayLanguage },
        { id: 'workbench.openKeybindings', category: t('category.preferences'), title: t('command.workbench.openKeybindings'), keybinding: 'CmdOrCtrl+K S', run: targets.openKeybindings },
        { id: 'workbench.openFolderSettingsFile', category: t('category.preferences'), title: t('command.workbench.openFolderSettingsFile'), enabled: targets.hasFolder, run: targets.openFolderSettingsFile },
        // #396: the Analysis and XR scene views became the Code-XR view; both commands land on its section.
        { id: 'view.showAnalysis', category: t('category.view'), title: t('command.view.showAnalysis'), run: () => targets.showCodeXr('analyse') },
        { id: 'view.showXrScene', category: t('category.view'), title: t('command.view.showXrScene'), run: () => targets.showCodeXr('scene') },
        // #398: every analysis kind, from the one table the menus read too.
        ...ANALYSIS_KINDS.map((kind: AnalysisKind): CommandDefinition => ({
            id: ANALYSIS_KIND_INFO[kind].commandId,
            category: t('category.codeXr'),
            title: ANALYSIS_KIND_INFO[kind].label,
            enabled: () => targets.canAnalyse(kind),
            run: () => targets.analyse(kind),
        })),
        { id: 'codexr.setUpPython', category: t('category.codeXr'), title: t('command.codexr.setUpPython'), run: targets.setUpPython },
        { id: 'codexr.revealInScene', category: t('category.codeXr'), title: t('command.codexr.revealInScene'), enabled: () => targets.hasScene() && targets.hasActiveEditor(), run: targets.revealActiveFileInScene },
        { id: 'codexr.analyzeInScene', category: t('category.codeXr'), title: t('command.codexr.analyzeInScene'), enabled: () => targets.hasScene() && targets.hasActiveEditor(), run: targets.analyzeActiveFileInScene },
        { id: 'codexr.closeScene', category: t('category.codeXr'), title: t('command.codexr.closeScene'), enabled: targets.hasScene, run: targets.closeScene },
    ];
}

/** Registers the built-in commands; throws on a duplicate ID like any registration. */
export function registerWorkbenchCommands(registry: CommandRegistry, targets: WorkbenchCommandTargets, platform?: string): void {
    for (const command of workbenchCommands(targets, platform)) {
        registry.register(command);
    }
}
