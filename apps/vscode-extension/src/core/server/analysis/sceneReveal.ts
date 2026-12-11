import * as path from 'path';
import { getActiveServerRegistry } from '../registry/activeServerRegistry';

/**
 * #178: "Reveal in XR scene", the other direction of "open in editor"
 * (editorNavigation.ts), shared by the VS Code extension and the Code-XR IDE.
 * The host names a file; every running analysis server whose analysed folder
 * holds it sends `reveal-in-scene` { path } to its room, with the path
 * relative to that folder, and the scene marks the file's element
 * (analysis-table runtime, sceneReveal.js). Only pages on this machine act on
 * it, so a guest's view never jumps because the host clicked something.
 */

export const REVEAL_IN_SCENE_MESSAGE = 'reveal-in-scene';

/**
 * #637: how to reveal. `mode: 'forecast'` (the editor's risk lens, "Show in
 * XR") switches the scene to the Code Forecast and focuses the file's
 * building; without it the scene marks the file in the mode on show.
 * #635: `fly: true` also flies the desktop camera to it (docs/xr/fly-to.md;
 * the Code-XR IDE asks for it, VS Code's reveal still only marks). A headset
 * keeps the mark alone.
 */
export interface RevealInSceneOptions {
    readonly mode?: 'forecast';
    readonly fly?: boolean;
}

/** The options a command argument carries, or none: menus pass other things (a group id, a list of URIs). */
export function revealOptionsOf(value: unknown): RevealInSceneOptions {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    const record = value as Record<string, unknown>;
    return {
        ...(record['mode'] === 'forecast' ? { mode: 'forecast' as const } : {}),
        ...(record['fly'] === true ? { fly: true } : {}),
    };
}

/** The file's path relative to the analysed folder, with forward slashes, or null when it is outside. */
export function scenePathOf(analysisRoot: string, absolutePath: string): string | null {
    const relative = path.relative(path.resolve(analysisRoot), path.resolve(absolutePath));
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
        return null;
    }
    return relative.split(path.sep).join('/');
}

/**
 * Asks the running scenes that show `absolutePath` to reveal it; returns how
 * many were asked. The extension asks every one; the IDE names its window's
 * scene in `serverIds`.
 */
export function revealInScene(absolutePath: string, serverIds?: readonly string[], options: RevealInSceneOptions = {}): number {
    let asked = 0;
    for (const server of getActiveServerRegistry().getServersByStatus('running')) {
        if ((!serverIds || serverIds.includes(server.id)) && server.serverInstance?.revealInScene?.(absolutePath, options)) {
            asked++;
        }
    }
    return asked;
}
