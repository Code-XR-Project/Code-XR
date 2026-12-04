/**
 * The contract between an analysis page in the scene view and the IDE (#16):
 * the page may ask for one thing, to open a file of the analysed project in
 * the editor, optionally at a line. Shared by the scene preload, the main
 * process and the tests; pure.
 */
export const SCENE_OPEN_IN_EDITOR_CHANNEL = 'codexr:scene:open-in-editor';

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
 * - `open-in-editor`: what Electron's scene preload sends on
 *   `SCENE_OPEN_IN_EDITOR_CHANNEL`;
 * - `eval-result`: the answer of a script the IDE ran in the scene
 *   (`sceneEvalScript`), since a Tauri webview's `eval` returns nothing.
 */
export type SceneBridgeMessage =
    | { readonly type: 'open-in-editor'; readonly target: SceneEditorTarget }
    | { readonly type: 'eval-result'; readonly id: string; readonly ok: boolean; readonly value: unknown };

/** The function the scene bridge defines for `sceneEvalScript`'s answers. */
export const SCENE_EVAL_REPLY = '__codexrSceneReply';
/** The scene bridge's own calls the IDE runs in the scene (`offerEnterXr`). */
export const SCENE_BRIDGE_INTERNALS = '__codexrScene';

const EVAL_ID = /^[0-9a-f-]{16,64}$/;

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
    if (record['type'] === 'eval-result' && typeof record['id'] === 'string' && EVAL_ID.test(record['id']) && typeof record['ok'] === 'boolean') {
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
    if (!EVAL_ID.test(id)) {
        throw new Error(`Not an evaluation id: ${id}`);
    }
    return [
        '(() => {',
        `const reply = window.${SCENE_EVAL_REPLY};`,
        'if (typeof reply !== "function") { return; }',
        'let result;',
        `try { result = Promise.resolve((${code})); } catch (error) { result = Promise.reject(error); }`,
        `result.then((value) => reply(${JSON.stringify(id)}, true, value), (error) => reply(${JSON.stringify(id)}, false, String(error && error.message || error)));`,
        '})()',
    ].join('\n');
}
