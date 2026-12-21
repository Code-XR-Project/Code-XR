/**
 * The desktop seam (#480/#482, epic #477).
 *
 * Every Node-side module of the IDE that needs the desktop (windows, dialogs,
 * clipboard, the OS shell, secrets, the theme...) imports it from here. The
 * implementation is `src/sidecar/tauriHost.ts`: the Node sidecar asks the
 * Rust core (src-tauri) over JSON-RPC. The names are the ones the services
 * were written against (BrowserWindow, WebContents, ipcMain...), so they run
 * unchanged on the sidecar.
 */
export * from '../../sidecar/tauriHost.ts';
export type { MenuTemplateItem as MenuItemConstructorOptions } from '../../sidecar/menuModel.ts';
export type { MessageBoxOptions } from '../../sidecar/messageBox.ts';
