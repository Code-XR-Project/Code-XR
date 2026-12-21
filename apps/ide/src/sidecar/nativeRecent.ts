import type { RecentFolderStore } from '../main/recentFolders.ts';
import { coreRequest } from './tauriHost.ts';

/**
 * #485: the recent folders on Tauri. The Rust core keeps the list and its
 * file (src-tauri/src/recent.rs) and answers the renderer's
 * `workspace.recentFolders` itself; this side, which opens folders, changes
 * it through `host.recent.*` and keeps each answer as its copy, so the checks
 * that need it at once (`has`: only a listed folder opens without the picker;
 * the start-up folder) read the same list the core serves.
 */
export function coreRecentFolders(onChange: (list: readonly string[]) => void): RecentFolderStore {
    let list: readonly string[] = [];
    const apply = (answer: unknown): void => {
        list = Array.isArray(answer) ? answer.filter((entry): entry is string => typeof entry === 'string') : [];
        onChange(list);
    };
    return {
        async load() {
            apply(await coreRequest('recent.list'));
        },
        get folders() {
            return list;
        },
        has(folder: unknown): folder is string {
            return typeof folder === 'string' && list.includes(folder);
        },
        async add(folder) {
            apply(await coreRequest('recent.add', { folder }));
        },
        async remove(folder) {
            apply(await coreRequest('recent.remove', { folder }));
        },
        async clear() {
            apply(await coreRequest('recent.clear'));
        },
    };
}
