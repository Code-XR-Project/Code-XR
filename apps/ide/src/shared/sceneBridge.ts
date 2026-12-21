/**
 * The contract between an analysis page in the scene view and the IDE (#16):
 * the page may ask for one thing, to open a file of the analysed project in
 * the editor, optionally at a line. Shared by the scene bridge, the main
 * process and the tests; pure.
 */
import { isEvalId, replyingEvalScript } from './webviewEval.ts';

export const SCENE_OPEN_IN_EDITOR_CHANNEL = 'codexr:scene:open-in-editor';
/** #591: a note on a scene node (`CodeXRHostBridge.addSceneNote`); the main process checks it with the core's `toSceneNoteInput`. */
export const SCENE_NOTE_CHANNEL = 'codexr:scene:note';
/** #1021 (HR6): a refactor proposal confirmed in the scene (`CodeXRHostBridge.proposeRefactor`); checked with the core's `checkSceneRefactor`. */
export const SCENE_REFACTOR_CHANNEL = 'codexr:scene:refactor';
/** #1129: a file the scene asks to save (Agent Flow's "Export metrics"); the main process asks where. */
export const SCENE_SAVE_FILE_CHANNEL = 'codexr:scene:save-file';

/** A file a scene offers to save: a plain name (no folder) and its bytes in base64. */
export interface SceneSaveFile {
    readonly name: string;
    readonly base64: string;
}

/** Names a scene may suggest: no folders, no hidden files, a known extension. */
const SCENE_SAVE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.(zip|json|csv|md|txt)$/;
/** 48 MB of base64 (36 MB of file): far above any metrics export. */
const SCENE_SAVE_MAX_BASE64 = 48 * 1024 * 1024;

/** The file if `value` is a well-formed save request, else null. */
export function toSceneSaveFile(value: unknown): SceneSaveFile | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const { name, base64 } = value as { name?: unknown; base64?: unknown };
    if (typeof name !== 'string' || !SCENE_SAVE_NAME.test(name) || typeof base64 !== 'string' || base64.length === 0 || base64.length > SCENE_SAVE_MAX_BASE64) {
        return null;
    }
    return /^[A-Za-z0-9+/]+={0,2}$/.test(base64) ? { name, base64 } : null;
}

export interface SceneEditorTarget {
    /** Relative to the analysed folder, or absolute (a LivePanel row carries the absolute path). */
    readonly path: string;
    /** 1-based. */
    readonly line?: number | undefined;
}

const MAX_PATH_LENGTH = 4096;

/** The target if `value` is a well-formed request, else null. */
export function toSceneEditorTarget(value: unknown): SceneEditorTarget | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const { path, line } = value as { path?: unknown; line?: unknown };
    if (typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH_LENGTH || path.includes('\0')) {
        return null;
    }
    const lineNumber = typeof line === 'number' && Number.isInteger(line) && line > 0 && line < 10_000_000 ? line : undefined;
    return lineNumber === undefined ? { path } : { path, line: lineNumber };
}

/**
 * #483: the Tauri build's scene bridge (src/sceneBridge, an initialization
 * script of the scene webview) sends its messages through one command,
 * `codexr_scene { message }`, which the Rust core accepts from a scene view
 * on its own local server only and forwards to the sidecar:
 *
 * - `open-in-editor`: delivered to the listeners of
 *   `SCENE_OPEN_IN_EDITOR_CHANNEL`;
 * - `eval-result`: the answer of a script the IDE ran in the scene
 *   (`sceneEvalScript`), since a Tauri webview's `eval` returns nothing;
 * - `scene-note` (#591): a note on a building or district, delivered to the
 *   listeners of `SCENE_NOTE_CHANNEL` (an object here, checked there).
 * - `scene-refactor` (#1021): a function floor dropped on another building
 *   and sent ("Send to agent"), delivered to the listeners of
 *   `SCENE_REFACTOR_CHANNEL` (an object here, checked there).
 * - `save-file` (#1129): a file to save (Agent Flow's metrics ZIP), delivered
 *   to the listeners of `SCENE_SAVE_FILE_CHANNEL`, which ask where to put it.
 */
export type SceneBridgeMessage =
    | { readonly type: 'open-in-editor'; readonly target: SceneEditorTarget }
    | { readonly type: 'scene-note'; readonly note: Readonly<Record<string, unknown>> }
    | { readonly type: 'scene-refactor'; readonly proposal: Readonly<Record<string, unknown>> }
    | { readonly type: 'save-file'; readonly file: SceneSaveFile }
    | { readonly type: 'eval-result'; readonly id: string; readonly ok: boolean; readonly value: unknown };

/** The function the scene bridge defines for `sceneEvalScript`'s answers. */
export const SCENE_EVAL_REPLY = '__codexrSceneReply';
/** The scene bridge's own calls the IDE runs in the scene (`offerEnterXr`). */
export const SCENE_BRIDGE_INTERNALS = '__codexrScene';

/** The message if `value` is a well-formed one, else null. */
export function toSceneBridgeMessage(value: unknown): SceneBridgeMessage | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const record = value as Record<string, unknown>;
    if (record['type'] === 'open-in-editor') {
        const target = toSceneEditorTarget(record['target']);
        return target ? { type: 'open-in-editor', target } : null;
    }
    if (record['type'] === 'scene-note') {
        const note = record['note'];
        return typeof note === 'object' && note !== null && !Array.isArray(note) ? { type: 'scene-note', note: note as Record<string, unknown> } : null;
    }
    if (record['type'] === 'scene-refactor') {
        const proposal = record['proposal'];
        return typeof proposal === 'object' && proposal !== null && !Array.isArray(proposal) ? { type: 'scene-refactor', proposal: proposal as Record<string, unknown> } : null;
    }
    if (record['type'] === 'save-file') {
        const file = toSceneSaveFile(record['file']);
        return file ? { type: 'save-file', file } : null;
    }
    if (record['type'] === 'eval-result' && isEvalId(record['id']) && typeof record['ok'] === 'boolean') {
        return { type: 'eval-result', id: record['id'], ok: record['ok'], value: record['value'] ?? null };
    }
    return null;
}

/**
 * The script that runs the expression `code` in the scene and answers its
 * value (awaited when it is a promise) through the scene bridge, under `id`.
 * `code` is the IDE's own, never the page's.
 */
export function sceneEvalScript(id: string, code: string): string {
    return replyingEvalScript(SCENE_EVAL_REPLY, id, code);
}
