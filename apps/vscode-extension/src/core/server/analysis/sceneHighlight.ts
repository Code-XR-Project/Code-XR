import { getActiveServerRegistry } from '../registry/activeServerRegistry';
import { scenePathOf } from './sceneReveal';

/**
 * #541 (O38): "Show in scene" for an agent turn, shared by the Code-XR IDE
 * and the VS Code extension. The host names the files a turn edited (absolute
 * paths) and, where it knows them, the functions; the server whose analysed
 * folder holds them sends ONE room message, `highlight-in-scene`, with the
 * paths relative to that folder, and the scene outlines the matching
 * buildings (analysis-table runtime, sceneHighlight.js): the classic city's
 * chart elements, or Agent Flow's buildings and function floors. The same
 * message with `action: 'clear'` takes the outlines away. Like #178, only
 * pages on this machine act on it.
 *
 * This file defines the message once; the browser runtime restates its shape
 * (runtimes never import host code), pinned by the tests on both sides.
 */

export const HIGHLIGHT_IN_SCENE_MESSAGE = 'highlight-in-scene';

/** The scene analyses that can show a highlight: the classic city and Agent Flow. */
export const SCENE_HIGHLIGHT_MODES: readonly string[] = ['single', 'agent-flow'];

/** Caps, so a turn that rewrote half the project cannot flood the room. */
export const SCENE_HIGHLIGHT_MAX_FILES = 64;
export const SCENE_HIGHLIGHT_MAX_FUNCTIONS = 24;
const MAX_NAME_LENGTH = 200;

/** One file to outline, relative to the analysed folder (forward slashes). */
export interface SceneHighlightFile {
    path: string;
    /** Function names of that file to outline where the scene draws functions; absent when unknown. */
    functions?: string[];
}

export type SceneHighlightPayload =
    | { action: 'set'; files: SceneHighlightFile[] }
    | { action: 'clear' };

/** What the host hands in: absolute paths, and function names where it knows them. */
export interface SceneHighlightInput {
    absolutePath: string;
    functions?: readonly string[];
}

function cleanName(value: unknown): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const name = value.trim();
    return name === '' || name.length > MAX_NAME_LENGTH || name.includes('\0') ? null : name;
}

/**
 * The `set` payload for the files of `inputs` under `analysisRoot`: relative
 * paths, files outside the folder left out, duplicates merged (their function
 * names united), both lists capped. Null when no file is left.
 */
export function buildSceneHighlightPayload(analysisRoot: string, inputs: readonly SceneHighlightInput[]): SceneHighlightPayload | null {
    const byPath = new Map<string, Set<string> | null>();
    for (const input of inputs) {
        if (typeof input?.absolutePath !== 'string' || input.absolutePath.includes('\0')) {
            continue;
        }
        const relative = scenePathOf(analysisRoot, input.absolutePath);
        if (relative === null || (!byPath.has(relative) && byPath.size >= SCENE_HIGHLIGHT_MAX_FILES)) {
            continue;
        }
        const names = (input.functions ?? []).map(cleanName).filter((name): name is string => name !== null);
        const known = byPath.get(relative);
        if (names.length === 0) {
            if (!byPath.has(relative)) {
                byPath.set(relative, null);
            }
            continue;
        }
        const merged = known ?? new Set<string>();
        for (const name of names) {
            if (merged.size < SCENE_HIGHLIGHT_MAX_FUNCTIONS) {
                merged.add(name);
            }
        }
        byPath.set(relative, merged);
    }
    if (byPath.size === 0) {
        return null;
    }
    const files = [...byPath].map(([path, names]): SceneHighlightFile => (names && names.size > 0 ? { path, functions: [...names] } : { path }));
    return { action: 'set', files };
}

export function clearSceneHighlightPayload(): SceneHighlightPayload {
    return { action: 'clear' };
}

/** Why a scene showing `activeMode` cannot show a highlight, or null when it can (null mode: the classic view before any switch). */
export function sceneHighlightUnsupportedMode(activeMode: string | null | undefined): string | null {
    if (activeMode === null || activeMode === undefined || SCENE_HIGHLIGHT_MODES.includes(activeMode)) {
        return null;
    }
    return activeMode;
}

/**
 * Asks the running scenes to highlight `inputs` (`null` clears them); returns
 * how many were asked, i.e. held at least one of the files. The extension asks
 * every scene; the IDE names its window's scene in `serverIds`.
 */
export function highlightInScene(inputs: readonly SceneHighlightInput[] | null, serverIds?: readonly string[]): number {
    let asked = 0;
    for (const server of getActiveServerRegistry().getServersByStatus('running')) {
        if ((!serverIds || serverIds.includes(server.id)) && server.serverInstance?.highlightInScene?.(inputs)) {
            asked++;
        }
    }
    return asked;
}
