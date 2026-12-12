/**
 * The IDE's built-in keys (CI14, #406): one table for every built-in command,
 * read by the command registry (renderer), the application menu (main) and
 * the unit tests, so a key is written once. The keys follow VS Code's
 * defaults on each OS (docs/ide/keybindings.md has the audit); where an OS
 * differs, its own list replaces the common one.
 *
 * Keys are written as accelerators (`CmdOrCtrl+Shift+P`, a chord is
 * two strokes: `CmdOrCtrl+K CmdOrCtrl+S`). The first key is the primary one:
 * the one the palette and the menus show.
 *
 * Who listens for a key (`owner`):
 * - `menu`: the application menu owns the primary key, so it works while the
 *   scene view or the terminal has the focus; the workbench handles the rest.
 * - `workbench` (default): the workbench's own key handler.
 * - `editor`: a Monaco action; Monaco listens for its keys while an editor
 *   has the focus, and a change the user makes is handed to Monaco
 *   (editor/editorKeybindings.ts).
 *
 * `when` is the context the key is meant for, as in VS Code; it explains why
 * two commands may share a key (Ctrl/Cmd+F finds in the terminal while the
 * terminal has the focus, in the editor otherwise). The runtime gets the same
 * effect from each command's `enabled` and from the editor keeping its own
 * keys while it has the focus.
 *
 * `monacoAction`: the Monaco action that has the same key by default (Ctrl/Cmd+/
 * is both Toggle Line Comment and Monaco's `editor.action.commentLine`). When
 * the user changes the command's keys, Monaco's key for that action is
 * removed too, or it would keep answering the old key in the editor.
 *
 * Pure module, unit-tested in Node (test/keybindingDefaults.test.ts).
 */

export type KeyOwner = 'menu' | 'workbench' | 'editor';

export interface DefaultKeybinding {
    /** The keys on every OS, primary first. */
    readonly keys: readonly string[];
    /** The keys on macOS, Windows or Linux when they differ from `keys`. */
    readonly mac?: readonly string[];
    readonly win?: readonly string[];
    readonly linux?: readonly string[];
    readonly owner?: KeyOwner;
    readonly when?: string;
    readonly monacoAction?: string;
}

/** A Monaco action listed in the palette and the Keyboard Shortcuts editor (CI14). */
export interface EditorCommandInfo {
    readonly id: string;
    readonly title: string;
}

/**
 * The Monaco actions the IDE lists (and lets the user rebind), with VS Code's
 * keys. Monaco has more actions; these are the ones VS Code's keyboard
 * reference sheet names.
 */
const EDITOR_ACTIONS: readonly (EditorCommandInfo & Omit<DefaultKeybinding, 'owner' | 'when'>)[] = [
    { id: 'editor.action.addSelectionToNextFindMatch', title: 'Add Selection to Next Find Match', keys: ['CmdOrCtrl+D'] },
    { id: 'editor.action.moveSelectionToNextFindMatch', title: 'Move Last Selection to Next Find Match', keys: ['CmdOrCtrl+K CmdOrCtrl+D'] },
    { id: 'editor.action.selectHighlights', title: 'Select All Occurrences of Find Match', keys: ['CmdOrCtrl+Shift+L'] },
    { id: 'editor.action.changeAll', title: 'Change All Occurrences', keys: ['CmdOrCtrl+F2'] },
    { id: 'editor.action.nextMatchFindAction', title: 'Find Next', keys: ['F3'], mac: ['Cmd+G', 'F3'] },
    { id: 'editor.action.previousMatchFindAction', title: 'Find Previous', keys: ['Shift+F3'], mac: ['Cmd+Shift+G', 'Shift+F3'] },
    { id: 'editor.action.moveLinesUpAction', title: 'Move Line Up', keys: ['Alt+Up'] },
    { id: 'editor.action.moveLinesDownAction', title: 'Move Line Down', keys: ['Alt+Down'] },
    { id: 'editor.action.copyLinesUpAction', title: 'Copy Line Up', keys: ['Shift+Alt+Up'], linux: ['Ctrl+Shift+Alt+Up'] },
    { id: 'editor.action.copyLinesDownAction', title: 'Copy Line Down', keys: ['Shift+Alt+Down'], linux: ['Ctrl+Shift+Alt+Down'] },
    { id: 'editor.action.deleteLines', title: 'Delete Line', keys: ['CmdOrCtrl+Shift+K'] },
    { id: 'editor.action.insertLineAfter', title: 'Insert Line Below', keys: ['CmdOrCtrl+Enter'] },
    { id: 'editor.action.insertLineBefore', title: 'Insert Line Above', keys: ['CmdOrCtrl+Shift+Enter'] },
    { id: 'editor.action.indentLines', title: 'Indent Line', keys: ['CmdOrCtrl+]'] },
    { id: 'editor.action.outdentLines', title: 'Outdent Line', keys: ['CmdOrCtrl+['] },
    { id: 'editor.action.jumpToBracket', title: 'Go to Bracket', keys: ['CmdOrCtrl+Shift+\\'] },
    { id: 'editor.action.insertCursorAbove', title: 'Add Cursor Above', keys: ['Ctrl+Alt+Up'], linux: ['Shift+Alt+Up'], mac: ['Cmd+Alt+Up'] },
    { id: 'editor.action.insertCursorBelow', title: 'Add Cursor Below', keys: ['Ctrl+Alt+Down'], linux: ['Shift+Alt+Down'], mac: ['Cmd+Alt+Down'] },
    { id: 'editor.action.insertCursorAtEndOfEachLineSelected', title: 'Add Cursors to Line Ends', keys: ['Shift+Alt+I'] },
    { id: 'editor.action.smartSelect.expand', title: 'Expand Selection', keys: ['Shift+Alt+Right'], mac: ['Ctrl+Shift+Cmd+Right'] },
    { id: 'editor.action.smartSelect.shrink', title: 'Shrink Selection', keys: ['Shift+Alt+Left'], mac: ['Ctrl+Shift+Cmd+Left'] },
    { id: 'editor.action.addCommentLine', title: 'Add Line Comment', keys: ['CmdOrCtrl+K CmdOrCtrl+C'] },
    { id: 'editor.action.removeCommentLine', title: 'Remove Line Comment', keys: ['CmdOrCtrl+K CmdOrCtrl+U'] },
    { id: 'editor.action.formatSelection', title: 'Format Selection', keys: ['CmdOrCtrl+K CmdOrCtrl+F'] },
    { id: 'editor.action.trimTrailingWhitespace', title: 'Trim Trailing Whitespace', keys: ['CmdOrCtrl+K CmdOrCtrl+X'] },
    { id: 'editor.action.triggerSuggest', title: 'Trigger Suggest', keys: ['Ctrl+Space'] },
    { id: 'editor.action.triggerParameterHints', title: 'Trigger Parameter Hints', keys: ['CmdOrCtrl+Shift+Space'] },
    { id: 'editor.action.quickFix', title: 'Quick Fix...', keys: ['CmdOrCtrl+.'] },
    { id: 'editor.action.showHover', title: 'Show or Focus Hover', keys: ['CmdOrCtrl+K CmdOrCtrl+I'] },
    { id: 'editor.action.revealDefinition', title: 'Go to Definition', keys: ['F12'] },
    { id: 'editor.action.peekDefinition', title: 'Peek Definition', keys: ['Alt+F12'], linux: ['Ctrl+Shift+F10'] },
    { id: 'editor.action.goToReferences', title: 'Go to References', keys: ['Shift+F12'] },
    { id: 'editor.action.rename', title: 'Rename Symbol', keys: ['F2'] },
    { id: 'editor.action.marker.next', title: 'Go to Next Problem', keys: ['Alt+F8'] },
    { id: 'editor.action.marker.prev', title: 'Go to Previous Problem', keys: ['Shift+Alt+F8'] },
    { id: 'editor.fold', title: 'Fold', keys: ['CmdOrCtrl+Shift+['], mac: ['Cmd+Alt+['] },
    { id: 'editor.unfold', title: 'Unfold', keys: ['CmdOrCtrl+Shift+]'], mac: ['Cmd+Alt+]'] },
    { id: 'editor.foldRecursively', title: 'Fold Recursively', keys: ['CmdOrCtrl+K CmdOrCtrl+['] },
    { id: 'editor.unfoldRecursively', title: 'Unfold Recursively', keys: ['CmdOrCtrl+K CmdOrCtrl+]'] },
    { id: 'editor.foldAll', title: 'Fold All', keys: ['CmdOrCtrl+K CmdOrCtrl+0'] },
    { id: 'editor.unfoldAll', title: 'Unfold All', keys: ['CmdOrCtrl+K CmdOrCtrl+J'] },
];

export const EDITOR_COMMANDS: readonly EditorCommandInfo[] = EDITOR_ACTIONS.map(({ id, title }) => ({ id, title }));

/** Alt+1..9 (Ctrl+1..9 on macOS): the nth editor of the group, 9 the last, as in VS Code. */
export const EDITOR_INDEX_COMMANDS: readonly string[] = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `workbench.action.openEditorAtIndex${n}`).concat('workbench.action.lastEditorInGroup');

const DEFAULTS: Readonly<Record<string, DefaultKeybinding>> = {
    // The palette and Go.
    'workbench.commandPalette': { keys: ['CmdOrCtrl+Shift+P', 'F1'], owner: 'menu' },
    'workbench.quickOpen': { keys: ['CmdOrCtrl+P', 'Ctrl+E'], mac: ['CmdOrCtrl+P'], owner: 'menu' },
    'editor.goToSymbol': { keys: ['CmdOrCtrl+Shift+O'], owner: 'menu', monacoAction: 'editor.action.quickOutline' },
    'workbench.action.showAllSymbols': { keys: ['CmdOrCtrl+T'] },
    'editor.goToLine': { keys: ['Ctrl+G'], owner: 'menu', monacoAction: 'editor.action.gotoLine' },
    // Files.
    'workspace.openFolder': { keys: ['CmdOrCtrl+O', 'CmdOrCtrl+K CmdOrCtrl+O'], mac: ['CmdOrCtrl+O'], owner: 'menu' },
    'workspace.closeFolder': { keys: ['CmdOrCtrl+K F'] },
    'file.newFile': { keys: ['CmdOrCtrl+N'], owner: 'menu' },
    'file.save': { keys: ['CmdOrCtrl+S'], owner: 'menu' },
    'file.saveAs': { keys: ['CmdOrCtrl+Shift+S'], owner: 'menu' },
    'file.saveAll': { keys: ['CmdOrCtrl+Alt+S', 'CmdOrCtrl+K S'], mac: ['CmdOrCtrl+Alt+S'], owner: 'menu' },
    'file.copyPath': { keys: ['CmdOrCtrl+K P'] },
    'file.copyRelativePath': { keys: ['CmdOrCtrl+K CmdOrCtrl+Shift+C'] },
    'workbench.files.action.compareWithSaved': { keys: ['CmdOrCtrl+K D'] },
    // Editors and tabs.
    'editor.close': { keys: ['CmdOrCtrl+W', 'Ctrl+F4'], mac: ['CmdOrCtrl+W'], owner: 'menu' },
    'editor.reopenClosed': { keys: ['CmdOrCtrl+Shift+T'], owner: 'menu' },
    'editor.closeSaved': { keys: ['CmdOrCtrl+K U'] },
    'editor.closeAll': { keys: ['CmdOrCtrl+K W', 'CmdOrCtrl+K CmdOrCtrl+W'] },
    'editor.keep': { keys: ['CmdOrCtrl+K Enter'] },
    'editor.next': { keys: ['Ctrl+PageDown', 'Ctrl+Tab'], mac: ['Cmd+Alt+Right', 'Cmd+Shift+]', 'Ctrl+Tab'] },
    'editor.previous': { keys: ['Ctrl+PageUp', 'Ctrl+Shift+Tab'], mac: ['Cmd+Alt+Left', 'Cmd+Shift+[', 'Ctrl+Shift+Tab'] },
    'editor.splitRight': { keys: ['CmdOrCtrl+\\'] },
    'workbench.focusFirstEditorGroup': { keys: ['CmdOrCtrl+1'] },
    'workbench.focusSecondEditorGroup': { keys: ['CmdOrCtrl+2'] },
    ...Object.fromEntries(EDITOR_INDEX_COMMANDS.map((id, index) => [id, { keys: [`Alt+${index + 1}`], mac: [`Ctrl+${index + 1}`] }])),
    // The editor's own commands that the workbench routes.
    'editor.find': { keys: ['CmdOrCtrl+F'], owner: 'menu', when: 'editorFocus', monacoAction: 'actions.find' },
    'editor.replace': { keys: ['Ctrl+H'], mac: ['Cmd+Alt+F'], owner: 'menu', monacoAction: 'editor.action.startFindReplaceAction' },
    'editor.toggleLineComment': { keys: ['CmdOrCtrl+/'], owner: 'menu', monacoAction: 'editor.action.commentLine' },
    'editor.toggleBlockComment': { keys: ['Shift+Alt+A'], linux: ['Ctrl+Shift+A'], owner: 'menu', monacoAction: 'editor.action.blockComment' },
    'editor.formatDocument': { keys: ['Shift+Alt+F'], linux: ['Ctrl+Shift+I'], monacoAction: 'editor.action.formatDocument' },
    'editor.changeLanguageMode': { keys: ['CmdOrCtrl+K M'] },
    'editor.toggleWordWrap': { keys: ['Alt+Z'] },
    'markdown.showPreview': { keys: ['CmdOrCtrl+Shift+V'] },
    'markdown.showPreviewToSide': { keys: ['CmdOrCtrl+K V'] },
    // Search, views and panels.
    'search.show': { keys: ['CmdOrCtrl+Shift+F'] },
    'view.showExplorer': { keys: ['CmdOrCtrl+Shift+E'] },
    'view.showScm': { keys: ['Ctrl+Shift+G'] },
    'workbench.view.debug': { keys: ['CmdOrCtrl+Shift+D'] },
    'extensions.showView': { keys: ['CmdOrCtrl+Shift+X'] },
    'workbench.problems.show': { keys: ['CmdOrCtrl+Shift+M'] },
    // Ctrl+Shift+U types Unicode on Linux (IBus), so VS Code shows the output with Ctrl+K Ctrl+H there.
    'workbench.output.show': { keys: ['CmdOrCtrl+Shift+U'], linux: ['Ctrl+K Ctrl+H', 'Ctrl+Shift+U'] },
    'workbench.debug.action.toggleRepl': { keys: ['CmdOrCtrl+Shift+Y'] },
    'view.toggleSideBar': { keys: ['CmdOrCtrl+B'], owner: 'menu' },
    'view.togglePanel': { keys: ['CmdOrCtrl+J'], owner: 'menu' },
    'view.toggleZenMode': { keys: ['CmdOrCtrl+K Z'] },
    // #535 (O32): a chord free on every OS, in Monaco and in VS Code's defaults (Ctrl/Cmd+K Ctrl/Cmd+N is the next chat needing attention).
    'notifications.focusLatest': { keys: ['CmdOrCtrl+K CmdOrCtrl+Shift+N'] },
    // The terminal.
    'terminal.toggle': { keys: ['Ctrl+`'], owner: 'menu' },
    'terminal.new': { keys: ['Ctrl+Shift+`'], owner: 'menu' },
    'terminal.find': { keys: ['CmdOrCtrl+F'], when: 'terminalFocus' },
    // Run and debug.
    'workbench.action.debug.start': { keys: ['F5'] },
    'workbench.action.debug.pause': { keys: ['F6'] },
    'workbench.action.debug.stepOver': { keys: ['F10'] },
    'workbench.action.debug.stepInto': { keys: ['F11'] },
    'workbench.action.debug.stepOut': { keys: ['Shift+F11'] },
    'workbench.action.debug.stop': { keys: ['Shift+F5'] },
    'workbench.action.debug.restart': { keys: ['CmdOrCtrl+Shift+F5'] },
    'editor.debug.action.toggleBreakpoint': { keys: ['F9'] },
    'workbench.action.runCurrentFile': { keys: ['Ctrl+F5'] },
    // Preferences.
    'workbench.openSettings': { keys: ['CmdOrCtrl+,'], owner: 'menu' },
    'workbench.openKeybindings': { keys: ['CmdOrCtrl+K CmdOrCtrl+S'] },
    'workbench.selectTheme': { keys: ['CmdOrCtrl+K CmdOrCtrl+T'] },
    // The AI agents (VS Code's chat keys).
    'agents.newChat': { keys: ['Ctrl+Alt+I'], mac: ['Ctrl+Cmd+I'] },
    // The editor keeps Ctrl/Cmd+Shift+L (Select All Occurrences) while it has the focus.
    'chat.new': { keys: ['CmdOrCtrl+Shift+L'], when: '!editorTextFocus' },
    'layout.toggleAgentMode': { keys: ['CmdOrCtrl+Alt+M'] },
    // #942: Claude Desktop's key for the next session needing input (VS Code gives it only to the search view's details);
    // #508's chord stays as a second key. The terminal keeps both (the command is off there).
    'chat.nextNeedingAttention': { keys: ['CmdOrCtrl+Shift+J', 'CmdOrCtrl+K CmdOrCtrl+N'] },
    // #942: Grok Build's keys between sessions. Plain Ctrl on every OS: on Windows and Linux the editor keeps
    // them for Outdent / Indent Line while it has the focus (Cmd+[ / Cmd+] on macOS, so no clash there).
    'chat.previousChat': { keys: ['Ctrl+['], when: '!editorTextFocus' },
    'chat.nextChat': { keys: ['Ctrl+]'], when: '!editorTextFocus' },
    // #592: a read-only side question about the chat on screen ("by the way"); a chord free on every OS and in Monaco.
    'chat.askSide': { keys: ['CmdOrCtrl+K CmdOrCtrl+B'] },
    // #532: VS Code's Toggle Secondary Side Bar key (the live analysis column is the agent layout's right-hand bar); free on every OS and in Monaco.
    // #951: dictation in the chat composer (JetBrains Air's and Antigravity's key). The editor keeps
    // Ctrl/Cmd+Shift+Space (Trigger Parameter Hints) while it has the focus.
    'chat.dictate': { keys: ['CmdOrCtrl+Shift+Space'], when: '!editorTextFocus' },
    'layout.toggleLiveAnalysis': { keys: ['CmdOrCtrl+Alt+B'] },
    // #949: the local preview; free on every OS and in Monaco. Pick Element runs only while a preview tab is active.
    'preview.open': { keys: ['CmdOrCtrl+K CmdOrCtrl+P'] },
    'preview.pickElement': { keys: ['CmdOrCtrl+Alt+P'] },
    // #950: a chord free on every OS and in Monaco (VS Code leaves Ctrl/Cmd+K Ctrl/Cmd+A unbound too).
    'chat.openAutomations': { keys: ['CmdOrCtrl+K CmdOrCtrl+A'] },
    ...Object.fromEntries(EDITOR_ACTIONS.map((action) => [action.id, {
        keys: action.keys,
        ...(action.mac ? { mac: action.mac } : {}),
        ...(action.win ? { win: action.win } : {}),
        ...(action.linux ? { linux: action.linux } : {}),
        owner: 'editor' as const,
        when: 'editorTextFocus',
    }])),
};

/** Every command that has a built-in key (some, like the AI agents', register later). */
export const DEFAULT_KEYBINDING_IDS: readonly string[] = Object.keys(DEFAULTS);

export function defaultKeybindingEntry(id: string): DefaultKeybinding | undefined {
    return Object.hasOwn(DEFAULTS, id) ? DEFAULTS[id] : undefined;
}

/** A command's built-in keys on `platform` (`process.platform`), primary first; empty without any. */
export function defaultKeybindings(id: string, platform: string): readonly string[] {
    const entry = defaultKeybindingEntry(id);
    if (!entry) {
        return [];
    }
    const own = platform === 'darwin' ? entry.mac : platform === 'win32' ? entry.win : entry.linux;
    return own ?? entry.keys;
}

export function keyOwner(id: string): KeyOwner {
    return defaultKeybindingEntry(id)?.owner ?? 'workbench';
}

/** True for a command whose primary key the application menu listens for. */
export function isMenuOwned(id: string): boolean {
    return keyOwner(id) === 'menu';
}

/** The commands the menu owns a key of. */
export const MENU_OWNED_COMMANDS: readonly string[] = DEFAULT_KEYBINDING_IDS.filter(isMenuOwned);
