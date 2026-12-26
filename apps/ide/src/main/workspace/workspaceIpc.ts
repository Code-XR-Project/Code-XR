import { shell } from '../host/desktop.ts';
import { IPC_CHANNELS } from '../../shared/api.ts';
import type { IpcHandle } from '../ipcHandle.ts';
import { isOpenableExternalLink } from '../security.ts';
import { setWorkspaceTrust, trustInfoOf } from '../trust/workspaceTrust.ts';
import { reportUnsaved } from '../unsavedGuard.ts';
import { closeWorkspace, currentWorkspaceInfo, openRecentFolder, pickAndOpenFolder, saveWorkspaceFileAs } from './workspaceWindows.ts';

/** The calling window's folder: opening and closing it, its trust, and the links its files open. */
export function registerWorkspaceHandlers(handle: IpcHandle): void {
    // #14: the folder open in the calling window. Paths are workspace-relative
    // and validated by Workspace; a window only ever reaches its own folder.
    // Its files, search and watcher, and the terminal, are the Rust core's (src-tauri/src/native.rs).
    handle(IPC_CHANNELS.workspaceOpenFolder, (event) => pickAndOpenFolder(event.sender));
    handle(IPC_CHANNELS.workspaceCurrent, (event) => currentWorkspaceInfo(event.sender));
    handle(IPC_CHANNELS.workspaceReportUnsaved, (event, count) => reportUnsaved(event.sender, count));
    // #177: the trust of the window's own folder; the choice is checked in workspaceTrust.ts.
    handle(IPC_CHANNELS.workspaceTrust, (event) => trustInfoOf(event.sender));
    handle(IPC_CHANNELS.workspaceSetTrust, (event, choice) => setWorkspaceTrust(event.sender, choice));
    // #179: the Markdown preview's links; the URL is checked here.
    handle(IPC_CHANNELS.workspaceOpenExternalLink, async (_event, url) => {
        if (!isOpenableExternalLink(url)) {
            throw new Error('Only http, https and mailto links open outside the IDE.');
        }
        await shell.openExternal(url);
    });
    handle(IPC_CHANNELS.workspaceOpenRecent, (event, folder) => openRecentFolder(event.sender, folder));
    // CI10 (#402): Save As goes through the save dialog and lands inside the folder; Close Folder empties the window.
    handle(IPC_CHANNELS.workspaceSaveAs, (event, path, text) => saveWorkspaceFileAs(event.sender, path, text));
    handle(IPC_CHANNELS.workspaceCloseFolder, (event) => closeWorkspace(event.sender));
}
