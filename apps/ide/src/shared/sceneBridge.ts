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
/** #1128/#1129: a file the scene made (an Agent Flow video, replay or metrics ZIP, `CodeXRHostBridge.saveFile`), saved where the person picks. */
export const SCENE_SAVE_FILE_CHANNEL = 'codexr:scene:save-file';

/** The kinds of file a scene may offer to save, by extension, and the most each may weigh. */
const SAVE_FILE_TYPES: Readonly<Record<string, { readonly label: string; readonly extensions: readonly string[] }>> = Object.freeze({
    webm: { label: 'WebM video', extensions: ['webm'] },
    mp4: { label: 'MP4 video', extensions: ['mp4'] },
    json: { label: 'Code-XR replay', extensions: ['json'] },
    // #1129: Agent Flow's "Export metrics" archive.
    zip: { label: 'ZIP archive', extensions: ['zip'] },
});
/** Bytes of the decoded file (the scene side caps it at the same size). */
export const SCENE_SAVE_FILE_MAX_BYTES = 256 * 1024 * 1024;

export interface SceneSaveFile {
    /** A bare file name (no folder), offered as the dialog's default. */
    readonly name: string;
    /** The file's bytes, base64. */
    readonly data: string;
    /** The save dialog's filter for it. */
    readonly filter: { readonly name: string; readonly extensions: readonly string[] };
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * The file if `value` is a well-formed save request, else null: a plain file
 * name (no separators, no leading dot, at most 120 characters) with a known
 * extension (.webm, .mp4, .json, .zip) and base64 data within the size cap.
 */
export function toSceneSaveFile(value: unknown): SceneSaveFile | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return null;
    }
    const { name, data } = value as { name?: unknown; data?: unknown };
    if (typeof name !== 'string' || name.length === 0 || name.length > 120 || /[\\/\0:*?"<>|]/.test(name) || name.startsWith('.')) {
        return null;
    }
    const extension = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
    const type = SAVE_FILE_TYPES[extension];
    if (!type || typeof data !== 'string' || data.length === 0 || data.length % 4 !== 0 || data.length > Math.ceil(SCENE_SAVE_FILE_MAX_BYTES / 3) * 4 || !BASE64.test(data)) {
        return null;
    }
    return { name, data, filter: { name: type.label, extensions: type.extensions } };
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
 * - `save-file` (#1128): a file the scene made (an Agent Flow video or
 *   replay), saved where the person picks in a save dialog; delivered to the
 *   listeners of `SCENE_SAVE_FILE_CHANNEL` (checked with `toSceneSaveFile`).
 * - `scene-refactor` (#1021): a function floor dropped on another building
 *   and sent ("Send to agent"), delivered to the listeners of
 *   `SCENE_REFACTOR_CHANNEL` (an object here, checked there).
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
