import { BrowserWindow, dialog, type WebContents } from '../host/desktop.ts';
import path from 'node:path';
import type { SaveAsResult, SceneOpenInEditorEvent, WorkspaceInfo } from '../../shared/api.ts';
import { IPC_EVENTS } from '../../shared/api.ts';
import { Workspace } from './workspace.ts';
import { log } from '../log.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { RecentFolders, type RecentFolderStore } from '../recentFolders.ts';
import { unsavedCount } from '../unsavedGuard.ts';

/**
 * Which folder each window has open (#14). Keyed by `webContents.id`, so the
 * IPC handlers find the workspace of the frame that called them and a window
 * can never read another window's folder. Dropped when the window goes.
 */
const workspaces = new Map<number, Workspace>();
/** Told when a window's folder changes (#139: the analysis of the previous folder stops). */
let onFolderChange: ((contents: WebContents, root: string | null) => void) | null = null;

export function setFolderChangeListener(listener: (contents: WebContents, root: string | null) => void): void {
    onFolderChange = listener;
}
/** #21: more listeners (the language servers of the previous folder stop). */
const extraFolderListeners: ((contents: WebContents, root: string | null) => void)[] = [];
export function addFolderChangeListener(listener: (contents: WebContents, root: string | null) => void): void {
    extraFolderListeners.push(listener);
}
function folderChanged(contents: WebContents, root: string | null): void {
    onFolderChange?.(contents, root);
    for (const listener of extraFolderListeners) {
        listener(contents, root);
    }
}
let recent: RecentFolderStore | null = null;

/**
 * Starts recording opened folders in `file` (not in the smoke run, which must leave no trace).
 * #485: `store` replaces the file when the shell keeps the list (the Tauri core).
 */
export async function initRecentFolders(file: string, onChange: (list: readonly string[]) => void, store?: (onChange: (list: readonly string[]) => void) => RecentFolderStore): Promise<void> {
    recent = store ? store(onChange) : new RecentFolders(file, onChange);
    await recent.load();
}

export function recentFolderList(): readonly string[] {
    return recent?.folders ?? [];
}

export async function clearRecentFolders(): Promise<void> {
    await recent?.clear();
}

/** Opens a folder from the recent list; refuses any other path. A folder that is gone leaves the list. */
export async function openRecentFolder(contents: WebContents, folder: unknown): Promise<WorkspaceInfo> {
    if (!recent?.has(folder)) {
        throw new Error('Only a recently opened folder can be opened this way.');
    }
    try {
        return await setWorkspace(contents, folder);
    } catch (error) {
        await recent.remove(folder);
        throw new Error(`${folder} could not be opened and was removed from the recent list: ${String(error)}`);
    }
}

/**
 * File > Open Recent: the menu acts without the renderer, so it asks here
 * before discarding unsaved editors, then tells the renderer what opened.
 */
export async function openRecentFromMenu(win: BrowserWindow, folder: string): Promise<void> {
    const contents = win.webContents;
    const dirty = unsavedCount(contents);
    if (dirty > 0) {
        const { response } = await dialog.showMessageBox(win, {
            type: 'warning',
            title: t('closePrompt.title'),
            message: dirty === 1 ? t('openRecent.discardOne', { folder }) : t('openRecent.discardMany', { folder, count: dirty }),
            buttons: [t('openRecent.discardAndOpen'), t('dialog.cancel')],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
        });
        if (response !== 0) {
            return;
        }
    }
    try {
        contents.send(IPC_EVENTS.workspaceChanged, await openRecentFolder(contents, folder));
    } catch (error) {
        log.error('Open Recent failed.', error);
        void dialog.showMessageBox(win, { type: 'error', title: t('menu.openRecent'), message: String(error instanceof Error ? error.message : error) });
    }
}

/**
 * #16: opens `absolutePath` in the editor of the window whose folder holds it
 * (the most recently focused one first). The core already checked the path;
 * the renderer gets it workspace-relative, as for any other open.
 */
export function openInWindowEditor(absolutePath: string, line: number | undefined): boolean {
    const focused = BrowserWindow.getFocusedWindow();
    const candidates = [...workspaces.entries()].sort(([a], [b]) => Number(b === focused?.webContents.id) - Number(a === focused?.webContents.id));
    for (const [contentsId, workspace] of candidates) {
        const relative = path.relative(path.resolve(workspace.root), path.resolve(absolutePath));
        if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
            continue;
        }
        const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed() && candidate.webContents.id === contentsId);
        if (!win) {
            continue;
        }
        const request: SceneOpenInEditorEvent = { path: relative.split(path.sep).join('/'), ...(line === undefined ? {} : { line }) };
        win.webContents.send(IPC_EVENTS.analysisOpenInEditor, request);
        win.focus();
        return true;
    }
    return false;
}

/** The root folder of every open window, for the core's `workspaceFolders()`. */
export function openWorkspaceRoots(): string[] {
    return [...new Set([...workspaces.values()].map((workspace) => workspace.root))];
}

export function workspaceOf(contents: WebContents): Workspace {
    const workspace = workspaces.get(contents.id);
    if (!workspace) {
        throw new Error('No folder is open in this window.');
    }
    return workspace;
}

/** The window's open folder, or null (settings work without one). */
export function workspaceOrNull(contents: WebContents): Workspace | null {
    return workspaces.get(contents.id) ?? null;
}

export function currentWorkspaceInfo(contents: WebContents): WorkspaceInfo | null {
    return workspaces.get(contents.id)?.info ?? null;
}

/** The windows whose `destroyed` event already drops their folder (a closed and reopened folder adds no second listener). */
const tracked = new Set<number>();

/** Opens `folder` in the window that owns `contents`. */
export async function setWorkspace(contents: WebContents, folder: string): Promise<WorkspaceInfo> {
    const workspace = await Workspace.open(folder);
    workspaces.get(contents.id)?.dispose();
    if (!tracked.has(contents.id)) {
        tracked.add(contents.id);
        const id = contents.id;
        contents.once('destroyed', () => {
            tracked.delete(id);
            const open = workspaces.get(id);
            if (open) {
                open.dispose();
                workspaces.delete(id);
                folderChanged(contents, null);
            }
        });
    }
    workspaces.set(contents.id, workspace);
    log.info(`Opened folder ${workspace.root}`);
    folderChanged(contents, workspace.root);
    await recent?.add(workspace.root).catch((error: unknown) => log.warn(`Could not record ${workspace.root} as recent: ${String(error)}`));
    return workspace.info;
}

/**
 * CI10 (#402): File > Close Folder. The window keeps running with no folder
 * (its welcome state): the folder's watcher, scene and language servers stop
 * through the folder-change listeners, and the renderer hears null. The
 * renderer asked about unsaved editors first.
 */
export function closeWorkspace(contents: WebContents): void {
    const workspace = workspaces.get(contents.id);
    if (!workspace) {
        return;
    }
    workspace.dispose();
    workspaces.delete(contents.id);
    log.info(`Closed folder ${workspace.root}`);
    folderChanged(contents, null);
    contents.send(IPC_EVENTS.workspaceChanged, null);
}

/**
 * CI10 (#402): Save As. The system's save dialog starts at `suggested` (a
 * workspace path) in the window's folder; the chosen path must be inside it.
 */
export async function saveWorkspaceFileAs(contents: WebContents, suggested: unknown, text: unknown): Promise<SaveAsResult | null> {
    const workspace = workspaceOf(contents);
    let defaultPath = workspace.root;
    try {
        defaultPath = workspace.displayPath(suggested, 'absolute');
    } catch {
        // Not a workspace path: the dialog starts at the folder.
    }
    const owner = BrowserWindow.fromWebContents(contents);
    const options = { title: t('dialog.saveAs'), defaultPath, properties: ['createDirectory' as const, 'showOverwriteConfirmation' as const] };
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) {
        return null;
    }
    return workspace.saveAs(result.filePath, text);
}

/** The folder picker; resolves with the opened workspace, or null when cancelled. */
export async function pickAndOpenFolder(contents: WebContents): Promise<WorkspaceInfo | null> {
    const owner = BrowserWindow.fromWebContents(contents);
    const options = { title: t('dialog.openFolder'), properties: ['openDirectory' as const, 'createDirectory' as const] };
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    const [folder] = result.filePaths;
    if (result.canceled || !folder) {
        return null;
    }
    return setWorkspace(contents, folder);
}
