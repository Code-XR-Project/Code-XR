import type { AgentSessionState, ToolKind } from '../shared/agentSession.ts';

/**
 * #525 (O23): the footprint of the active chat in the explorer: the files it
 * edited (an "A" on the row) and the files it only read (a dim dot), and the
 * folders above them, which the "Files touched by this chat" filter keeps.
 * Built from what the renderer already has: the chat's transcript (its tool
 * calls and their locations and diffs, as the agent reported them) and the
 * chat's pending changes (`AgentSessionsApi.changes`, from the checkpoints).
 * Pure, so it is unit-tested; `explorer.ts` draws it.
 */

export type FootprintMark = 'edited' | 'read';

export interface ChatFootprint {
    readonly sessionId: string;
    readonly chatTitle: string;
    /** Workspace-relative paths (forward slashes) and what the chat did to each. */
    readonly files: ReadonlyMap<string, FootprintMark>;
    /** Every folder above a touched file ('' is the top folder and never listed). */
    readonly folders: ReadonlySet<string>;
}

const EDIT_KINDS = new Set<ToolKind>(['edit', 'delete', 'move']);

const isAbsolute = (path: string): boolean => path.startsWith('/') || /^[A-Za-z]:\//.test(path) || path.startsWith('//');

/**
 * `path` (absolute, as an agent reports it, or already relative) as a path of
 * the workspace, under the first of `roots` that holds it; null outside them.
 * Windows separators are accepted, and roots compare without case (Windows and
 * the default macOS file system do).
 */
export function workspaceRelative(path: string, roots: readonly string[]): string | null {
    const normalized = path.replace(/\\/g, '/');
    if (!isAbsolute(normalized)) {
        const relative = normalized.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
        return relative === '' || relative === '.' || relative.startsWith('../') ? null : relative;
    }
    for (const root of roots) {
        const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
        if (base !== '' && normalized.toLowerCase().startsWith(`${base.toLowerCase()}/`)) {
            const relative = normalized.slice(base.length + 1).replace(/\/+$/, '');
            return relative === '' ? null : relative;
        }
    }
    return null;
}

/** The folders above a workspace path, nearest last: `a/b/c.ts` gives `a`, `a/b`. */
export function foldersAbove(path: string): string[] {
    const parts = path.split('/');
    return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
}

/** The footprint of a chat from its transcript and its pending changes (workspace-relative paths). */
export function chatFootprint(
    state: Pick<AgentSessionState, 'id' | 'title' | 'items' | 'workspaceRoot' | 'worktree'>,
    changed: readonly string[],
): ChatFootprint {
    // A worktree chat reports paths under its worktree (where the project sits in it, `cwd`):
    // they are shown on the same paths of the project.
    const roots = [state.worktree?.cwd, state.workspaceRoot].filter((root): root is string => typeof root === 'string' && root !== '');
    const files = new Map<string, FootprintMark>();
    const mark = (path: string | null, what: FootprintMark): void => {
        if (path !== null && files.get(path) !== 'edited') {
            files.set(path, what);
        }
    };
    for (const item of state.items) {
        if (item.kind !== 'tool' || item.status === 'failed') {
            continue;
        }
        const what: FootprintMark | null = EDIT_KINDS.has(item.toolKind) ? 'edited' : item.toolKind === 'read' ? 'read' : null;
        if (what) {
            for (const location of item.locations) {
                mark(workspaceRelative(location.path, roots), what);
            }
        }
        for (const block of item.content) {
            if (block.type === 'diff') {
                mark(workspaceRelative(block.path, roots), 'edited');
            }
        }
    }
    for (const path of changed) {
        mark(workspaceRelative(path, roots), 'edited');
    }
    const folders = new Set<string>();
    for (const path of files.keys()) {
        for (const folder of foldersAbove(path)) {
            folders.add(folder);
        }
    }
    return { sessionId: state.id, chatTitle: state.title, files, folders };
}

/** What the explorer shows on a row: the file's mark, or null (folders and untouched files). */
export function footprintMark(footprint: ChatFootprint | null, path: string): FootprintMark | null {
    return footprint?.files.get(path) ?? null;
}

/** Whether the "Files touched by this chat" filter keeps a row: a touched file, or a folder above one. */
export function footprintKeeps(footprint: ChatFootprint | null, path: string, kind: 'file' | 'directory'): boolean {
    if (!footprint) {
        return false;
    }
    return kind === 'directory' ? footprint.folders.has(path) : footprint.files.has(path);
}

/** The folders to open so every touched file is on screen, outermost first. */
export function foldersToReveal(footprint: ChatFootprint | null): string[] {
    return footprint ? [...footprint.folders].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)) : [];
}

/** Session events after which the footprint may have changed. */
export function footprintMayChange(eventType: string): boolean {
    return eventType === 'tool' || eventType === 'pending-changes' || eventType === 'turn-end';
}
