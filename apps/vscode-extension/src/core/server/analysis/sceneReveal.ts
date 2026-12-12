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
 * The analysis a reveal asks the scene to switch to first. `forecast` (#637,
 * the risk lens) focuses the file's building in the Code Forecast;
 * `dependency-graph` (#646, a briefing cycle item) switches to the dependency
 * graph and marks the file's node once it is drawn; `evolution` (#646, a
 * briefing history event) switches to the project evolution; `futures`
 * (#1006) switches to the alternative futures cities.
 * #635: `fly: true` also flies the desktop camera to it (docs/xr/fly-to.md;
 * the Code-XR IDE asks for it, VS Code's reveal still only marks). A headset
 * keeps the mark alone.
 */
export type RevealSceneMode = 'forecast' | 'dependency-graph' | 'evolution' | 'futures';

const REVEAL_SCENE_MODES: readonly RevealSceneMode[] = ['forecast', 'dependency-graph', 'evolution', 'futures'];

/** How to reveal: without `mode` the scene marks the file in the analysis on show. */
export interface RevealInSceneOptions {
    readonly mode?: RevealSceneMode;
    readonly fly?: boolean;
    /**
     * #646: with `mode: 'forecast'`, start the Briefing tour instead of
     * focusing the file (the Project Briefing's "Tour in XR"; the file only
     * picks which running scenes are asked).
     */
    readonly tour?: true;
}

/** The options a command argument carries, or none: menus pass other things (a group id, a list of URIs). */
export function revealOptionsOf(value: unknown): RevealInSceneOptions {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    const record = value as Record<string, unknown>;
    const mode = REVEAL_SCENE_MODES.find((candidate) => candidate === record['mode']);
    return {
        ...(mode ? { mode } : {}),
        ...(record['fly'] === true ? { fly: true } : {}),
        ...(mode === 'forecast' && record['tour'] === true ? { tour: true } : {}),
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
