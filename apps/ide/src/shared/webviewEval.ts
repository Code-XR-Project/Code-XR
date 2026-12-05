/**
 * Running the IDE's own script in a Tauri webview and getting its value back
 * (#489, the scene view since #483). A Tauri webview's `eval` returns nothing,
 * so the script is wrapped: it runs the expression, awaits it when it is a
 * promise, and hands the outcome to a reply function that the webview's
 * bridge defines before any page script runs.
 *
 * - The scene view: `__codexrSceneReply`, answered through `codexr_scene`
 *   (src/sceneBridge, shared/sceneBridge.ts).
 * - The app's windows: `__codexrEvalReply`, answered through `codexr_ipc` on
 *   `WEBVIEW_EVAL_RESULT_CHANNEL` (src/bridge), which the sidecar takes before
 *   its handlers (tauriHost.ts `handleInvoke`). It is what Electron's
 *   `webContents.executeJavaScript` does for the smoke run and any other
 *   main-process caller.
 *
 * Pure; shared by the bridges, the sidecar and the tests.
 */

/** The function the main window's bridge defines for `webviewEvalScript`'s answers. */
export const WEBVIEW_EVAL_REPLY = '__codexrEvalReply';
/** The IPC channel of those answers. Never an `ipcMain` handler: the sidecar's host answers it. */
export const WEBVIEW_EVAL_RESULT_CHANNEL = 'codexr:tauri:eval-result';

const EVAL_ID = /^[0-9a-f-]{16,64}$/;

export interface WebviewEvalResult {
    readonly id: string;
    readonly ok: boolean;
    readonly value: unknown;
}

/** Whether `id` can name an evaluation (a random UUID): nothing else is ever spliced into a script. */
export function isEvalId(id: unknown): id is string {
    return typeof id === 'string' && EVAL_ID.test(id);
}

/** The answer if `value` is a well-formed one, else null. */
export function toWebviewEvalResult(value: unknown): WebviewEvalResult | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const record = value as Record<string, unknown>;
    if (!isEvalId(record['id']) || typeof record['ok'] !== 'boolean') {
        return null;
    }
    return { id: record['id'], ok: record['ok'], value: record['value'] ?? null };
}

/**
 * The script that runs the expression `code` and answers its value (awaited
 * when it is a promise) through `window[reply]`, under `id`. `code` is the
 * IDE's own, never a page's.
 */
export function replyingEvalScript(reply: string, id: string, code: string): string {
    if (!isEvalId(id)) {
        throw new Error(`Not an evaluation id: ${id}`);
    }
    if (!/^[A-Za-z_$][\w$]*$/.test(reply)) {
        throw new Error(`Not a reply function name: ${reply}`);
    }
    return [
        '(() => {',
        `const reply = window.${reply};`,
        'if (typeof reply !== "function") { return; }',
        'let result;',
        `try { result = Promise.resolve((${code})); } catch (error) { result = Promise.reject(error); }`,
        `result.then((value) => reply(${JSON.stringify(id)}, true, value), (error) => reply(${JSON.stringify(id)}, false, String(error && error.message || error)));`,
        '})()',
    ].join('\n');
}

/** `replyingEvalScript` for an app window (its bridge's `__codexrEvalReply`). */
export function webviewEvalScript(id: string, code: string): string {
    return replyingEvalScript(WEBVIEW_EVAL_REPLY, id, code);
}

/** Something JSON can carry back (the answer of an IDE script): `undefined` is null, the rest a JSON copy or a string. */
export function jsonSafe(value: unknown): unknown {
    if (value === undefined) {
        return null;
    }
    try {
        return JSON.parse(JSON.stringify(value)) as unknown;
    } catch {
        return String(value);
    }
}
