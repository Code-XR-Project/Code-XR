import type { MenuItemConstructorOptions } from './host/desktop.ts';
import type { IdeCommand } from '../shared/api.ts';
import type { MenuToggles } from '../shared/settings.ts';
import { getLocale, t, type MessageKey } from '../shared/i18n/i18n.ts';

/**
 * The application menu's template, as plain data (only the host's types), so
 * it is unit-tested in Node. `src/main/menu.ts` gives it the items that act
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

type MenuRole = NonNullable<MenuItemConstructorOptions['role']>;

/**
 * CI13 (#405): an item the native menu draws for a role (Undo, Zoom In,
 * Quit...). In English it keeps the core's own label (menu.rs `role_label`);
 * in another language it carries the catalogue's, since the core names its
 * roles in English whatever the language.
 */
function role(name: MenuRole, label: MessageKey): MenuItemConstructorOptions {
    return getLocale() === 'en' ? { role: name } : { role: name, label: t(label) };
}

export function menuTemplate(options: MenuTemplateOptions): MenuItemConstructorOptions[] {
    const { command, toggles } = options;
    const isMac = options.platform === 'darwin';
    /** A checkbox item: a command whose state a setting holds. */
    const toggle = (label: string, id: IdeCommand, checked: boolean): MenuItemConstructorOptions => ({ ...command(label, id), type: 'checkbox', checked });
    return [
        ...(isMac ? [{ role: 'appMenu' } as MenuItemConstructorOptions] : []),
        {
            label: t('menu.file'),
            submenu: [
                // The renderer asks first if editors hold unsaved changes, then opens the picker.
                command(t('menu.openFolder'), 'workspace.openFolder'),
                { label: t('menu.openRecent'), submenu: options.recent },
                { type: 'separator' },
                command(t('menu.newFile'), 'file.newFile'),
                command(t('menu.newFolder'), 'file.newFolder'),
                { type: 'separator' },
                command(t('menu.save'), 'file.save'),
                command(t('menu.saveAs'), 'file.saveAs'),
                command(t('menu.saveAll'), 'file.saveAll'),
                { type: 'separator' },
                // CI9 (#401): on by default, so the live analysis follows the edits.
                toggle(t('menu.autoSave'), 'file.toggleAutoSave', toggles.autoSave),
                command(t('menu.revertFile'), 'file.revert'),
                { type: 'separator' },
                command(t('menu.closeEditor'), 'editor.close'),
                command(t('menu.reopenClosedEditor'), 'editor.reopenClosed'),
                command(t('menu.closeFolder'), 'workspace.closeFolder'),
                { type: 'separator' },
                // #18: the Settings view (the renderer owns it).
                { label: t('menu.preferences'), submenu: [command(t('menu.settings'), 'workbench.openSettings'), command(t('menu.keyboardShortcuts'), 'workbench.openKeybindings'), command(t('menu.colorTheme'), 'workbench.selectTheme'), command(t('menu.displayLanguage'), 'workbench.configureDisplayLanguage')] },
                { type: 'separator' },
                isMac ? { ...role('close', 'menu.closeWindow'), accelerator: 'CmdOrCtrl+Shift+W' } : role('quit', 'menu.quit'),
            ],
        },
        { label: t('menu.edit'), submenu: editMenu(isMac, command) },
        {
            label: t('menu.view'),
            submenu: [
                // #18: every action, by name. The accelerator lives here so it also works while the
                // terminal or the scene view has the focus; F1 is the workbench's own alias.
                command(t('menu.commandPalette'), 'workbench.commandPalette'),
                { type: 'separator' },
                {
                    // #169: the renderer owns the layout. Zen mode's Ctrl/Cmd+K Z is a chord, which a menu
                    // accelerator cannot express: the workbench listens for it.
                    label: t('menu.appearance'),
                    submenu: [
                        command(t('menu.sideBar'), 'view.toggleSideBar'),
                        command(t('menu.panel'), 'view.togglePanel'),
                        command(t('menu.maximizePanel'), 'view.toggleMaximizedPanel'),
                        command(t('menu.zenMode'), 'view.toggleZenMode'),
                        { type: 'separator' },
                        toggle(t('menu.minimap'), 'editor.toggleMinimap', toggles.minimap),
                        { type: 'separator' },
                        command(t('menu.resetLayout'), 'view.resetLayout'),
                    ],
                },
                { type: 'separator' },
                ...(options.isDevelopment
                    ? [role('reload', 'menu.reload'), role('toggleDevTools', 'menu.toggleDevTools'), { type: 'separator' } as MenuItemConstructorOptions]
                    : []),
                // #137: the renderer owns the panel; Ctrl+` on every OS, as in VS Code.
                command(t('menu.terminal'), 'terminal.toggle'),
                command(t('menu.newTerminal'), 'terminal.new'),
                command(t('menu.closeTerminalPanel'), 'terminal.closePanel'),
                { type: 'separator' },
                // CI10 (#402): Alt+Z on every OS, as in VS Code.
                toggle(t('menu.wordWrap'), 'editor.toggleWordWrap', toggles.wordWrap),
                { type: 'separator' },
                role('resetZoom', 'menu.resetZoom'),
                role('zoomIn', 'menu.zoomIn'),
                role('zoomOut', 'menu.zoomOut'),
                { type: 'separator' },
                role('togglefullscreen', 'menu.toggleFullScreen'),
            ],
        },
        {
            label: t('menu.go'),
            submenu: [
                command(t('menu.goToFile'), 'workbench.quickOpen'),
                command(t('menu.goToSymbol'), 'editor.goToSymbol'),
                command(t('menu.goToLine'), 'editor.goToLine'),
            ],
        },
        // The Window role's Close takes Ctrl+W on Windows and Linux, the key of File > Close Editor, and
        // won it: Ctrl+W closed the window. There it closes with Ctrl+Shift+W, as in VS Code.
        isMac ? role('windowMenu', 'menu.window') : { label: t('menu.window'), submenu: [role('minimize', 'menu.minimize'), { ...role('close', 'menu.closeWindow'), accelerator: 'CmdOrCtrl+Shift+W' }] },
        // CI12 (#404): the guided tour, then the main process's own items.
        { ...role('help', 'menu.help'), submenu: [command(t('menu.startTour'), 'help.startTour'), { type: 'separator' }, ...options.help] },
    ];
}

/**
 * CI10 (#402): the Edit menu. The clipboard and undo items keep the native
 * roles (what `{ role: 'editMenu' }` gave, on macOS too: Paste and Match
 * Style and Speech), then Find, Replace, Find in Files and the comment
 * toggles, which the renderer routes to the editor (or the terminal's find).
 */
function editMenu(isMac: boolean, command: MenuTemplateOptions['command']): MenuItemConstructorOptions[] {
    const standard: MenuItemConstructorOptions[] = isMac
        ? [
            role('undo', 'menu.undo'), role('redo', 'menu.redo'), { type: 'separator' },
            role('cut', 'menu.cut'), role('copy', 'menu.copy'), role('paste', 'menu.paste'), role('pasteAndMatchStyle', 'menu.pasteAndMatchStyle'), role('delete', 'menu.delete'), role('selectAll', 'menu.selectAll'),
            { type: 'separator' },
            { label: t('menu.speech'), submenu: [role('startSpeaking', 'menu.startSpeaking'), role('stopSpeaking', 'menu.stopSpeaking')] },
        ]
        : [
            role('undo', 'menu.undo'), role('redo', 'menu.redo'), { type: 'separator' },
            role('cut', 'menu.cut'), role('copy', 'menu.copy'), role('paste', 'menu.paste'), role('delete', 'menu.delete'), { type: 'separator' },
            role('selectAll', 'menu.selectAll'),
        ];
    return [
        ...standard,
        { type: 'separator' },
        command(t('menu.find'), 'editor.find'),
        command(t('menu.replace'), 'editor.replace'),
        { type: 'separator' },
        command(t('menu.findInFiles'), 'search.show'),
        { type: 'separator' },
        command(t('menu.toggleLineComment'), 'editor.toggleLineComment'),
        command(t('menu.toggleBlockComment'), 'editor.toggleBlockComment'),
    ];
}
