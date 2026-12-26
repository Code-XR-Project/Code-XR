import { BrowserWindow } from './host/desktop.ts';

/** Sends one event, with the same payload, to every open window. */
export function broadcast(channel: string, payload: unknown): void {
    for (const win of BrowserWindow.getAllWindows()) {
        if (!win.webContents.isDestroyed()) {
            win.webContents.send(channel, payload);
        }
    }
}
