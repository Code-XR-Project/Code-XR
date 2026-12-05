import type { CoreServices } from '../main/core/coreRuntime.ts';
import type { WebContents } from '../main/host/desktop.ts';
import { measureChangedFiles, measureSavedFile } from '../main/ipc.ts';
import { log } from '../main/log.ts';
import { addFolderChangeListener, workspaceOrNull } from '../main/workspace/workspaceWindows.ts';
import type { RpcPeer } from './rpc.ts';
import { contentsOfLabel, coreRequest, type TauriWebContents } from './tauriHost.ts';

/**
 * #485: the workspace channels are answered by the Rust core on Tauri
 * (src-tauri/src/native.rs). This side keeps owning which folder each window
 * has open, because every service that follows the folder lives here
 * (analyses, language servers, Git, tasks, the extension host), and tells the
 * core whenever it changes: `host.workspace.set { window, root }`, answered
 * by the core in order before it reads the next line, so the core's copy is
 * in place before the answer that tells the renderer a folder opened.
 *
 * The core tells this side what its services need to hear: a save
 * (`workspace.fileSaved`) and the watcher's changes (`workspace.filesChanged`),
 * so the metrics of a measured file are taken again (#173, #178), as ipc.ts
 * does on Electron.
 */
export function mirrorWorkspacesToCore(): void {
    addFolderChangeListener((contents, root) => {
        const label = (contents as unknown as TauriWebContents).label;
        coreRequest('workspace.set', { window: label, root }).catch((error: unknown) => {
            log.error(`The core could not open ${root ?? 'no folder'} for ${label}.`, error);
        });
    });
}

export function listenToCoreWorkspaces(peer: RpcPeer, core: CoreServices): void {
    const target = (params: unknown): { contents: WebContents; workspace: NonNullable<ReturnType<typeof workspaceOrNull>> } | null => {
        const label = (params as { window?: unknown } | null)?.window;
        const contents = typeof label === 'string' ? contentsOfLabel(label) : null;
        const typed = contents as unknown as WebContents | null;
        const workspace = typed ? workspaceOrNull(typed) : null;
        return typed && workspace ? { contents: typed, workspace } : null;
    };
    peer.onNotification('workspace.fileSaved', (params) => {
        const found = target(params);
        if (found) {
            measureSavedFile(core, found.contents, found.workspace, (params as { path?: unknown }).path);
        }
    });
    peer.onNotification('workspace.filesChanged', (params) => {
        const found = target(params);
        const paths = (params as { paths?: unknown }).paths;
        if (found && Array.isArray(paths)) {
            measureChangedFiles(core, found.contents, found.workspace, paths.filter((path): path is string => typeof path === 'string'));
        }
    });
}
