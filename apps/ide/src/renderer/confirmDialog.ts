import type { CodeXRApi } from '../shared/api.ts';

/**
 * #554: the renderer's yes/no questions. Never `window.confirm`: in the Tauri
 * shell the dialog plugin replaces it with a function that returns a Promise,
 * which is always truthy, so `if (window.confirm(...))` went ahead without
 * asking. The question is asked natively through the host and awaited; a
 * question that cannot be asked counts as No, so nothing is lost by mistake.
 */
export function askConfirm(message: string): Promise<boolean> {
    const app = (globalThis as { codexr?: Pick<CodeXRApi, 'app'> }).codexr?.app;
    if (!app) {
        return Promise.resolve(false);
    }
    return app.confirm(message).then((answer) => answer === true, () => false);
}
