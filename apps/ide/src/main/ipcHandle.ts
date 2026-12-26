import { BrowserWindow, type IpcMainInvokeEvent } from './host/desktop.ts';

/** Registers the answer to one channel; ipc.ts gives every domain its own, which checks the caller first. */
export type IpcHandle = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;

/** The window a call came from. */
export function ownerOf(event: IpcMainInvokeEvent): BrowserWindow {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) {
        throw new Error('The request came from no window.');
    }
    return win;
}
