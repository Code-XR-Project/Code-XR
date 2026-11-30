import { app, BrowserWindow, dialog, Menu, nativeImage, type MenuItemConstructorOptions } from 'electron';
import { appIconPath } from './appIcon.ts';
import { IPC_EVENTS, type IdeCommand } from '../shared/api.ts';
import { isChord, isValidKeybinding, menuKeybinding, MENU_KEYBINDINGS, MENU_SHOWN_KEYBINDINGS } from '../shared/keybindings.ts';
import { menuToggles, type MenuToggles } from '../shared/settings.ts';
import { menuTemplate } from './menuTemplate.ts';
import { t } from '../shared/i18n/i18n.ts';
import { clearRecentFolders, openRecentFromMenu } from './workspace/workspaceWindows.ts';
import { checkForUpdates } from './updates/updateCheck.ts';

/** What Help > About shows of the IDE's dependencies (#161), set once the core runs. */
export interface AboutDependencies {
    describe(): Promise<{ readonly text: string; readonly repairable: boolean }>;
    repair(): void;
}

let aboutDependencies: AboutDependencies | null = null;

export function setAboutDependencies(source: AboutDependencies): void {
    aboutDependencies = source;
}

async function showAbout(win: BrowserWindow | undefined): Promise<void> {
    const versions = `Electron ${process.versions.electron}\nChromium ${process.versions.chrome}\nNode.js ${process.versions.node}`;
    let dependencies = '';
    let repairable = false;
    if (aboutDependencies) {
        try {
            const described = await aboutDependencies.describe();
            dependencies = `\n\n${t('about.dependencies')}\n${described.text}`;
            repairable = described.repairable;
        } catch (error) {
            dependencies = `\n\n${t('about.dependencies')}\n${t('about.dependenciesUnchecked', { error: String(error) })}`;
        }
    }
    const options = {
        type: 'info' as const,
        title: t('menu.about'),
        message: `Code-XR IDE ${app.getVersion()}`,
        detail: `${versions}${dependencies}\n\n${t('about.license')}`,
        buttons: repairable ? [t('dialog.ok'), t('about.installMissing')] : [t('dialog.ok')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        icon: nativeImage.createFromPath(appIconPath()).resize({ width: 64, height: 64 }),
    };
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (response === 1) {
        aboutDependencies?.repair();
    }
}

/** The accelerators the renderer resolved from the user's keybindings (#18, part 3), by command ID. */
let acceleratorOverrides: Readonly<Record<string, string | null>> = {};
let lastMenu: { readonly isDevelopment: boolean; readonly recentFolders: readonly string[] } | null = null;
/** CI9, CI10: the checkboxes' state, from the focused window's settings (ipc.ts keeps it current). */
let toggles: MenuToggles = menuToggles({});

/**
 * Takes the menu accelerators the renderer resolved (#18, part 3) and
 * rebuilds the menu if they changed. Only commands the menu owns, and only
 * single-stroke accelerators, are accepted: a chord cannot be a menu key.
 */
export function setMenuAccelerators(value: unknown): void {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Menu accelerators must be an object.');
    }
    const next: Record<string, string | null> = {};
    for (const [id, accelerator] of Object.entries(value as Record<string, unknown>)) {
        if (!Object.hasOwn(MENU_KEYBINDINGS, id)) {
            continue;
        }
        if (accelerator === null) {
            next[id] = null;
        } else if (typeof accelerator === 'string' && isValidKeybinding(accelerator) && !isChord(accelerator)) {
            next[id] = accelerator;
        }
    }
    if (JSON.stringify(next) === JSON.stringify(acceleratorOverrides)) {
        return;
    }
    acceleratorOverrides = next;
    reinstall();
}

/** CI9 (#401): the checkboxes follow the settings in force; the menu is rebuilt when one moves. */
export function setMenuToggles(next: MenuToggles): void {
    if (JSON.stringify(next) === JSON.stringify(toggles)) {
        return;
    }
    toggles = next;
    reinstall();
}

/** CI13 (#405): draws the menu again, in the display language now in force. */
export function reinstallApplicationMenu(): void {
    reinstall();
}

function reinstall(): void {
    if (lastMenu) {
        installApplicationMenu(lastMenu.isDevelopment, lastMenu.recentFolders);
    }
}

function acceleratorFor(id: string): string | undefined {
    return Object.hasOwn(acceleratorOverrides, id) ? acceleratorOverrides[id] ?? undefined : menuKeybinding(id, process.platform);
}

/**
 * A menu item that runs a renderer command, with the command's accelerator
 * (built-in or the user's). A checkbox is drawn again from the settings after
 * the click: Electron flips it at once, but only the setting says what it is.
 */
function command(label: string, id: IdeCommand): MenuItemConstructorOptions {
    const accelerator = acceleratorFor(id);
    const shown = MENU_SHOWN_KEYBINDINGS[id];
    return {
        label,
        ...(accelerator ? { accelerator } : {}),
        // A key the workbench owns is only shown (on macOS the page still gets it first and handles it).
        ...(!accelerator && shown ? { accelerator: shown, registerAccelerator: false } : {}),
        click: (item, win) => {
            sendCommand(win, id);
            if (item.type === 'checkbox') {
                reinstall();
            }
        },
    };
}

/**
 * The application menu (`menuTemplate.ts` lays it out). Command items take
 * their accelerators from `MENU_KEYBINDINGS` and the user's keybindings.
 */
export function installApplicationMenu(isDevelopment: boolean, recentFolders: readonly string[] = []): void {
    lastMenu = { isDevelopment, recentFolders };
    const template = menuTemplate({
        platform: process.platform,
        isDevelopment,
        toggles,
        command,
        recent: recentSubmenu(recentFolders),
        help: [
            {
                // #20: the only way an update check happens unasked is the opt-in setting.
                label: t('menu.checkForUpdates'),
                click: (_item, win) => void checkForUpdates(win instanceof BrowserWindow ? win : undefined, { manual: true }),
            },
            { type: 'separator' },
            {
                label: t('menu.about'),
                // #161: the dependencies and their state, with a way to install what is missing.
                click: (_item, win) => void showAbout(win instanceof BrowserWindow ? win : undefined),
            },
        ],
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function recentSubmenu(folders: readonly string[]): MenuItemConstructorOptions[] {
    if (folders.length === 0) {
        return [{ label: t('menu.noRecentFolders'), enabled: false }];
    }
    return [
        ...folders.map((folder): MenuItemConstructorOptions => ({
            label: folder,
            click: (_item, win) => {
                const target = win instanceof BrowserWindow ? win : BrowserWindow.getFocusedWindow();
                if (target) { void openRecentFromMenu(target, folder); }
            },
        })),
        { type: 'separator' },
        { label: t('menu.clearRecent'), click: () => void clearRecentFolders() },
    ];
}

/** Menu commands the renderer runs (it owns the editors and their unsaved state). */
function sendCommand(win: unknown, command: IdeCommand): void {
    const target = win instanceof BrowserWindow ? win : BrowserWindow.getFocusedWindow();
    target?.webContents.send(IPC_EVENTS.command, command);
}
