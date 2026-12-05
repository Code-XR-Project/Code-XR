import { IPC_CHANNELS } from './api.ts';

/**
 * #485 (epic #477): the `window.codexr` channels the Tauri build's Rust core
 * answers itself (src-tauri/src/native.rs `NATIVE_CHANNELS`): the workspace's
 * file operations, watcher, search and recent folders, and the terminal. On Tauri the Node sidecar
 * registers no handler for them (ipc.ts); the Electron build serves every
 * channel in Node, unchanged, until Electron goes (R13). A unit test checks
 * this list and the Rust one are the same.
 */
export const NATIVE_IPC_CHANNELS: ReadonlySet<string> = new Set([
    IPC_CHANNELS.workspaceListDirectory,
    IPC_CHANNELS.workspaceListFiles,
    IPC_CHANNELS.workspaceReadFile,
    IPC_CHANNELS.workspaceWriteFile,
    IPC_CHANNELS.workspaceSetWatched,
    IPC_CHANNELS.workspaceCreateEntry,
    IPC_CHANNELS.workspaceRename,
    IPC_CHANNELS.workspaceCopyPath,
    IPC_CHANNELS.workspaceReadImage,
    IPC_CHANNELS.workspaceReadDocument,
    IPC_CHANNELS.workspaceTrash,
    IPC_CHANNELS.workspaceCopyEntry,
    IPC_CHANNELS.workspaceMoveEntry,
    IPC_CHANNELS.workspaceRevealInOs,
    IPC_CHANNELS.workspaceSearch,
    IPC_CHANNELS.workspaceCancelSearch,
    IPC_CHANNELS.workspaceReplaceInFiles,
    IPC_CHANNELS.workspaceRecentFolders,
    IPC_CHANNELS.terminalProfiles,
    IPC_CHANNELS.terminalSetDefaultProfile,
    IPC_CHANNELS.terminalAddCustomProfile,
    IPC_CHANNELS.terminalRemoveCustomProfile,
    IPC_CHANNELS.terminalCreate,
    IPC_CHANNELS.terminalInput,
    IPC_CHANNELS.terminalResize,
    IPC_CHANNELS.terminalKill,
]);
