import { app, BrowserWindow, dialog, Menu, nativeImage, shellVersionList, type MenuItemConstructorOptions } from './host/desktop.ts';
import { appIconPath } from './appIcon.ts';
import { IDE_COMMANDS, IPC_EVENTS, type IdeCommand } from '../shared/api.ts';
import { menuItemAccelerator, isChord, isValidKeybinding, menuAccelerator } from '../shared/keybindings.ts';
import { defaultKeybindings, isMenuOwned } from '../shared/defaultKeybindings.ts';
import { menuToggles, type MenuToggles } from '../shared/settings.ts';
import { menuTemplate } from './menuTemplate.ts';
import { t } from '../shared/i18n/i18n.ts';
import { clearRecentFolders, openRecentFromMenu } from './workspace/workspaceWindows.ts';
import { checkForUpdates } from './updates/updateCheck.ts';
import { log } from './log.ts';
import { errorText } from '../shared/errorText.ts';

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
    const versions = [...(await shellVersionList()).map(([name, version]) => `${name} ${version}`), `Node.js ${process.versions.node}`].join('\n');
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
/** CI9, CI10: the checkboxes' state, from the focused window's settings (settings/settingsIpc.ts keeps it current). */
let toggles: MenuToggles = menuToggles({});

/**
 * Takes the menu accelerators the renderer resolved (#18, part 3) and
 * rebuilds the menu if they changed. Only commands of the menu, and only
 * single-stroke accelerators, are accepted: a chord cannot be a menu key.
 * CI14 (#406): every menu item gets its command's key in force, so the menu
 * follows a change made in the Keyboard Shortcuts editor or keybindings.json.
 */
export function setMenuAccelerators(value: unknown): void {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Menu accelerators must be an object.');
    }
    const next: Record<string, string | null> = {};
    for (const [id, accelerator] of Object.entries(value as Record<string, unknown>)) {
        if (!(IDE_COMMANDS as readonly string[]).includes(id)) {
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

/** The key a menu item shows: the one the renderer resolved, else the command's first built-in single-stroke key. */
function acceleratorFor(id: string): string | undefined {
    const key = Object.hasOwn(acceleratorOverrides, id) ? acceleratorOverrides[id] ?? undefined : menuAccelerator(defaultKeybindings(id, process.platform));
    return key === undefined ? undefined : menuItemAccelerator(key, process.platform) ?? undefined;
}

/**
 * A menu item that runs a renderer command, with the command's accelerator
 * (built-in or the user's). The menu listens for the keys of the commands it
 * owns (`isMenuOwned`); any other key is only shown, the workbench's handler
 * runs it (on macOS the page still gets it first and handles it). A checkbox
 * is drawn again from the settings after the click: the native menu flips
 * it at once, but only the setting says what it is.
 */
function command(label: string, id: IdeCommand): MenuItemConstructorOptions {
    const accelerator = acceleratorFor(id);
    return {
        label,
        ...(accelerator ? { accelerator, ...(isMenuOwned(id) ? {} : { registerAccelerator: false }) } : {}),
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
 * their accelerators from the defaults table (shared/defaultKeybindings.ts)
 * and the user's keybindings.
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
                if (target) { openRecentFromMenu(target, folder).catch(reportMenuFailure(t('menu.openRecent'), target)); }
            },
        })),
        { type: 'separator' },
        { label: t('menu.clearRecent'), click: (_item, win) => void clearRecentFolders().catch(reportMenuFailure(t('menu.clearRecent'), win instanceof BrowserWindow ? win : undefined)) },
    ];
}

/** O1 (#503): a menu action that fails says so (log, Output panel, a dialog) instead of becoming an unhandled rejection. */
function reportMenuFailure(action: string, win: BrowserWindow | undefined): (error: unknown) => void {
    return (error) => {
        log.error(`${action} failed.`, error);
        const options = { type: 'error' as const, title: action, message: errorText(error) };
        (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).catch(() => undefined);
    };
}

/** Menu commands the renderer runs (it owns the editors and their unsaved state). */
function sendCommand(win: unknown, command: IdeCommand): void {
    const target = win instanceof BrowserWindow ? win : BrowserWindow.getFocusedWindow();
    target?.webContents.send(IPC_EVENTS.command, command);
}
