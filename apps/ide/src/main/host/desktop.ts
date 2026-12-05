/**
 * The desktop seam (#480/#482, epic #477: the move from Electron to Tauri 2).
 *
 * Every Node-side module of the IDE that needs the desktop (windows, dialogs,
 * clipboard, the OS shell, secrets, the theme...) imports it from here, never
 * from `electron` directly. This file is the Electron implementation: it only
 * re-exports Electron, so the Electron build behaves exactly as before.
 *
 * The Tauri build (the Node sidecar, scripts/viteConfigs.mjs) swaps this
 * module for `src/sidecar/tauriHost.ts`, which implements the same subset by
 * asking the Rust core over JSON-RPC. Add a name here only together with its
 * counterpart there.
 */
export {
    app,
    BrowserWindow,
    clipboard,
    desktopCapturer,
    dialog,
    ipcMain,
    Menu,
    nativeImage,
    nativeTheme,
    net,
    protocol,
    safeStorage,
    session,
    shell,
    webContents,
    WebContentsView,
} from 'electron';
export type {
    IpcMainInvokeEvent,
    MenuItemConstructorOptions,
    MessageBoxOptions,
    Session,
    WebContents,
    WebFrameMain,
} from 'electron';

/** Which shell this build runs in (the sidecar's implementation says `tauri`). */
export const DESKTOP_SHELL: 'electron' | 'tauri' = 'electron';

/** #487: the shell and its engine with their versions, for Help > About and the status bar (the sidecar's: Tauri and the system webview). */
export function shellVersionList(): Promise<Array<[string, string]>> {
    return Promise.resolve([['Electron', process.versions.electron ?? ''], ['Chromium', process.versions.chrome ?? '']]);
}
