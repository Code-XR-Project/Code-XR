import type { MenuItemConstructorOptions } from 'electron';
import type { IdeCommand } from '../shared/api.ts';
import type { MenuToggles } from '../shared/settings.ts';

/**
 * The application menu's template, without Electron (only its types), so it
 * is unit-tested in Node. `src/main/menu.ts` gives it the items that act
 * (`command` runs a renderer command with its accelerator; `recent` and
 * `help` act in the main process) and installs the result.
 */
export interface MenuTemplateOptions {
    readonly platform: string;
    readonly isDevelopment: boolean;
    /** CI9, CI10: the checked state of File > Auto Save, View > Word Wrap and View > Appearance > Minimap. */
    readonly toggles: MenuToggles;
    /** A menu item that runs a renderer command, with the command's accelerator. */
    command(label: string, id: IdeCommand): MenuItemConstructorOptions;
    readonly recent: MenuItemConstructorOptions[];
    readonly help: MenuItemConstructorOptions[];
}

export function menuTemplate(options: MenuTemplateOptions): MenuItemConstructorOptions[] {
    const { command, toggles } = options;
    const isMac = options.platform === 'darwin';
    /** A checkbox item: a command whose state a setting holds. */
    const toggle = (label: string, id: IdeCommand, checked: boolean): MenuItemConstructorOptions => ({ ...command(label, id), type: 'checkbox', checked });
    return [
        ...(isMac ? [{ role: 'appMenu' } as MenuItemConstructorOptions] : []),
        {
            label: 'File',
            submenu: [
                // The renderer asks first if editors hold unsaved changes, then opens the picker.
                command('Open Folder...', 'workspace.openFolder'),
                { label: 'Open Recent', submenu: options.recent },
                { type: 'separator' },
                command('New File...', 'file.newFile'),
                command('New Folder...', 'file.newFolder'),
                { type: 'separator' },
                command('Save', 'file.save'),
                command('Save As...', 'file.saveAs'),
                command('Save All', 'file.saveAll'),
                { type: 'separator' },
                // CI9 (#401): on by default, so the live analysis follows the edits.
                toggle('Auto Save', 'file.toggleAutoSave', toggles.autoSave),
                command('Revert File', 'file.revert'),
                { type: 'separator' },
                command('Close Editor', 'editor.close'),
                command('Reopen Closed Editor', 'editor.reopenClosed'),
                command('Close Folder', 'workspace.closeFolder'),
                { type: 'separator' },
                // #18: the Settings view (the renderer owns it).
                { label: 'Preferences', submenu: [command('Settings', 'workbench.openSettings'), command('Keyboard Shortcuts', 'workbench.openKeybindings'), command('Color Theme', 'workbench.selectTheme')] },
                { type: 'separator' },
                isMac ? { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' } : { role: 'quit' },
            ],
        },
        { label: 'Edit', submenu: editMenu(isMac, command) },
        {
            label: 'View',
            submenu: [
                // #18: every action, by name. The accelerator lives here so it also works while the
                // terminal or the scene view has the focus; F1 is the workbench's own alias.
                command('Command Palette...', 'workbench.commandPalette'),
                { type: 'separator' },
                {
                    // #169: the renderer owns the layout. Zen mode's Ctrl/Cmd+K Z is a chord, which a menu
                    // accelerator cannot express: the workbench listens for it.
                    label: 'Appearance',
                    submenu: [
                        command('Side Bar', 'view.toggleSideBar'),
                        command('Panel', 'view.togglePanel'),
                        command('Maximize Panel', 'view.toggleMaximizedPanel'),
                        command('Zen Mode', 'view.toggleZenMode'),
                        { type: 'separator' },
                        toggle('Minimap', 'editor.toggleMinimap', toggles.minimap),
                        { type: 'separator' },
                        command('Reset Layout', 'view.resetLayout'),
                    ],
                },
                { type: 'separator' },
                ...(options.isDevelopment
                    ? ([{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }] as MenuItemConstructorOptions[])
                    : []),
                // #137: the renderer owns the panel; Ctrl+` on every OS, as in VS Code.
                command('Terminal', 'terminal.toggle'),
                command('New Terminal', 'terminal.new'),
                command('Close Terminal Panel', 'terminal.closePanel'),
                { type: 'separator' },
                // CI10 (#402): Alt+Z on every OS, as in VS Code.
                toggle('Word Wrap', 'editor.toggleWordWrap', toggles.wordWrap),
                { type: 'separator' },
                { role: 'resetZoom' },
                { role: 'zoomIn' },
                { role: 'zoomOut' },
                { type: 'separator' },
                { role: 'togglefullscreen' },
            ],
        },
        {
            label: 'Go',
            submenu: [
                command('Go to File...', 'workbench.quickOpen'),
                command('Go to Symbol in Editor...', 'editor.goToSymbol'),
                command('Go to Line/Column...', 'editor.goToLine'),
            ],
        },
        // The Window role's Close takes Ctrl+W on Windows and Linux, the key of File > Close Editor, and
        // won it: Ctrl+W closed the window. There it closes with Ctrl+Shift+W, as in VS Code.
        isMac ? { role: 'windowMenu' } : { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' }] },
        // CI12 (#404): the guided tour, then the main process's own items.
        { role: 'help', submenu: [command('Start the Guided Tour', 'help.startTour'), { type: 'separator' }, ...options.help] },
    ];
}

/**
 * CI10 (#402): the Edit menu. The clipboard and undo items keep Electron's
 * roles (what `{ role: 'editMenu' }` gave, on macOS too: Paste and Match
 * Style and Speech), then Find, Replace, Find in Files and the comment
 * toggles, which the renderer routes to the editor (or the terminal's find).
 */
function editMenu(isMac: boolean, command: MenuTemplateOptions['command']): MenuItemConstructorOptions[] {
    const standard: MenuItemConstructorOptions[] = isMac
        ? [
            { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
            { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' },
            { type: 'separator' },
            { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
        ]
        : [
            { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
            { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'delete' }, { type: 'separator' },
            { role: 'selectAll' },
        ];
    return [
        ...standard,
        { type: 'separator' },
        command('Find', 'editor.find'),
        command('Replace', 'editor.replace'),
        { type: 'separator' },
        command('Find in Files', 'search.show'),
        { type: 'separator' },
        command('Toggle Line Comment', 'editor.toggleLineComment'),
        command('Toggle Block Comment', 'editor.toggleBlockComment'),
    ];
}
