/** The window that asked for an analysis, and the folder it had open then. */
export interface SceneRequest<W> {
    readonly window: W;
    readonly folder: string;
}

export interface SceneWindows<W> {
    isDestroyed(window: W): boolean;
    /** The folder the window has open now. */
    folderOf(window: W): string | null;
    /** The window for a scene nobody asked for from a window. */
    fallback(): W | null;
}

/**
 * Where a finished analysis is shown: the window that asked for it, as long as
 * it still has the folder it asked for. An analysis can take minutes, and the
 * window may have closed or opened another folder meanwhile: its scene then
 * belongs nowhere (null), and must not replace what another window shows.
 */
export function windowForScene<W>(request: SceneRequest<W> | null, windows: SceneWindows<W>): W | null {
    if (!request) {
        return windows.fallback();
    }
    return windows.isDestroyed(request.window) || windows.folderOf(request.window) !== request.folder ? null : request.window;
}
