/**
 * #541 (O38): "Show in scene" for a finished agent turn. The renderer names
 * the files the turn edited (workspace paths) and, where known, the functions;
 * the main process resolves them inside the window's folder and hands them to
 * the core (`@codexr/core/server/analysis/sceneHighlight`, which defines the
 * room message the scene runtime reads). Pure: shared by the renderer, the
 * main process and the tests.
 */
import type { MessageKey } from './i18n/i18n.ts';

/** One file of a turn, relative to the open folder (forward slashes). */
export interface SceneHighlightFile {
    readonly path: string;
    /** Function names of that file, when the turn's function deltas know them. */
    readonly functions?: readonly string[];
}

export interface SceneHighlightRequest {
    readonly files: readonly SceneHighlightFile[];
}

/**
 * Whether the scene was asked. `no-scene`: the window shows none; `unsupported`: it shows an
 * analysis without buildings to outline; `no-match`: none of the files is in it.
 */
export type SceneHighlightResult =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: 'no-scene' | 'unsupported' | 'no-match' };

export const MAX_HIGHLIGHT_FILES = 64;
export const MAX_HIGHLIGHT_FUNCTIONS = 24;
const MAX_PATH_LENGTH = 4096;
const MAX_NAME_LENGTH = 200;

function cleanText(value: unknown, max: number): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const text = value.trim();
    return text === '' || text.length > max || text.includes('\0') ? null : text;
}

/** The request if `value` is a well-formed one (capped), else null. Paths are checked again against the folder. */
export function toSceneHighlightRequest(value: unknown): SceneHighlightRequest | null {
    if (typeof value !== 'object' || value === null || !Array.isArray((value as { files?: unknown }).files)) {
        return null;
    }
    const files: SceneHighlightFile[] = [];
    for (const entry of (value as { files: unknown[] }).files) {
        if (files.length >= MAX_HIGHLIGHT_FILES) {
            break;
        }
        const path = cleanText((entry as { path?: unknown } | null)?.path, MAX_PATH_LENGTH);
        if (path === null) {
            continue;
        }
        const raw = (entry as { functions?: unknown }).functions;
        const functions = Array.isArray(raw)
            ? raw.map((name) => cleanText(name, MAX_NAME_LENGTH)).filter((name): name is string => name !== null).slice(0, MAX_HIGHLIGHT_FUNCTIONS)
            : [];
        files.push(functions.length > 0 ? { path, functions } : { path });
    }
    return files.length > 0 ? { files } : null;
}

/** The analyses whose scene can outline buildings: the classic city and Agent Flow (the core's SCENE_HIGHLIGHT_MODES). */
const HIGHLIGHT_MODES: ReadonlySet<string> = new Set(['single', 'agent-flow']);

/** Why "Show in scene" is off, for its tooltip, or null when it is on. */
export type SceneHighlightBlock = 'noScene' | 'notXr' | 'otherAnalysis' | 'noFiles';

export const SCENE_HIGHLIGHT_BLOCK_KEYS: Readonly<Record<SceneHighlightBlock, MessageKey>> = {
    noScene: 'chat.sceneHighlight.noScene',
    notXr: 'chat.sceneHighlight.notXr',
    otherAnalysis: 'chat.sceneHighlight.otherAnalysis',
    noFiles: 'chat.sceneHighlight.noFiles',
};

/**
 * Whether the window's scene can show a turn: an XR scene (a LivePanel or a
 * DOM page has no city) whose current analysis is the classic one (or none
 * yet, which is the classic one) or Agent Flow.
 */
export function sceneHighlightBlock(scene: { readonly mode: 'XR' | 'LivePanel' | 'VisualizeDOM'; readonly activeAnalysis: string | null } | null, fileCount: number): SceneHighlightBlock | null {
    if (fileCount === 0) {
        return 'noFiles';
    }
    if (!scene) {
        return 'noScene';
    }
    if (scene.mode !== 'XR') {
        return 'notXr';
    }
    if (scene.activeAnalysis !== null && !HIGHLIGHT_MODES.has(scene.activeAnalysis)) {
        return 'otherAnalysis';
    }
    return null;
}
