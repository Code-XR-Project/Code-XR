import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Unsubscribe } from '../shared/api.ts';
import { createCodexrApi, type IpcAdapter } from './codexrApi.ts';

/**
 * The Electron preload: `window.codexr` (built in codexrApi.ts) over
 * `ipcRenderer`, exposed through the context bridge. Sandboxed preloads may
 * only require('electron'); everything else is bundled in by scripts/build.mjs.
 */
const ipc: IpcAdapter = {
    invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
    on<T>(channel: string, listener: (payload: T) => void): Unsubscribe {
        const wrapped = (_event: IpcRendererEvent, payload: T): void => listener(payload);
        ipcRenderer.on(channel, wrapped);
        return () => {
            ipcRenderer.removeListener(channel, wrapped);
        };
    },
};

contextBridge.exposeInMainWorld('codexr', createCodexrApi(ipc));
