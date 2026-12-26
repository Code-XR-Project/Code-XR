import { app, BrowserWindow, type WebContents } from '../host/desktop.ts';
import { setExcludedFolders } from '@codexr/core/analysis/watchers/excludedFolders';
import { IPC_CHANNELS, IPC_EVENTS, type KeybindingsReport, type SettingsReport } from '../../shared/api.ts';
import { COLOR_THEME_SETTING, EXCLUDED_FOLDERS_SETTING, menuToggles } from '../../shared/settings.ts';
import { broadcast } from '../broadcast.ts';
import type { IpcHandle } from '../ipcHandle.ts';
import { log } from '../log.ts';
import { setMenuAccelerators, setMenuToggles } from '../menu.ts';
import { workspaceOf, workspaceOrNull } from '../workspace/workspaceWindows.ts';
import type { KeybindingsService } from './keybindingsService.ts';
import { applyScenePreferences, isScenePreference } from './scenePreferences.ts';
import type { SettingsService } from './settingsService.ts';
import { applyColorTheme, previewColorTheme } from './theme.ts';

/** Settings and keybindings, and the windows, the menu and the scenes that follow a change of them. */
export function registerSettingsHandlers(handle: IpcHandle, settings: SettingsService, keybindings: KeybindingsService): void {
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
    handle(IPC_CHANNELS.keybindingsGet, () => keybindings.snapshot());
    const keybindingsChanged = (report: KeybindingsReport): KeybindingsReport => {
        broadcast(IPC_EVENTS.keybindingsChanged, report);
        return report;
    };
    handle(IPC_CHANNELS.keybindingsUpdate, async (_event, entries) => keybindingsChanged(await keybindings.update(entries)));
    // CI14 (#406): keybindings.json as text, for its editor tab.
    handle(IPC_CHANNELS.keybindingsReadText, () => keybindings.text());
    handle(IPC_CHANNELS.keybindingsWriteText, async (_event, text) => keybindingsChanged(await keybindings.writeText(text)));
    handle(IPC_CHANNELS.keybindingsSetMenu, (_event, accelerators) => setMenuAccelerators(accelerators));
}
