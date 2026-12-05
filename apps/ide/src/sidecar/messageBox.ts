/**
 * Electron's `dialog.showMessageBox` options as the Rust core's message box
 * takes them (#487, src-tauri/src/message_box.rs). Pure, so it is unit-tested.
 *
 * The defaults are Electron's own (lib/browser/api/dialog.ts): no buttons is
 * one "OK"; without `cancelId`, the first button labelled "Cancel" or "No"
 * (any case) cancels, else button 1 when `defaultId` is 0 and there is more
 * than one, else button 0; without `defaultId`, Return presses nothing in
 * particular. Closing the dialog answers `cancelId`.
 */
export interface MessageBoxOptions {
    readonly type?: string;
    readonly buttons?: readonly string[];
    readonly defaultId?: number;
    readonly cancelId?: number;
    readonly title?: string;
    readonly message: string;
    readonly detail?: string;
    readonly checkboxLabel?: string;
    readonly checkboxChecked?: boolean;
}

export interface MessageBoxRequest {
    readonly window: string | null;
    readonly kind: string;
    readonly title: string;
    readonly message: string;
    readonly detail: string | null;
    readonly buttons: string[];
    readonly defaultId: number | null;
    readonly cancelId: number;
    readonly checkboxLabel: string | null;
    readonly checkboxChecked: boolean;
}

export function electronCancelId(buttons: readonly string[], defaultId: number | undefined): number {
    const found = buttons.findIndex((label) => ['cancel', 'no'].includes(label.toLowerCase()));
    if (found >= 0) {
        return found;
    }
    return defaultId === 0 && buttons.length > 1 ? 1 : 0;
}

export function messageBoxRequest(window: string | null, options: MessageBoxOptions): MessageBoxRequest {
    const buttons = options.buttons && options.buttons.length > 0 ? [...options.buttons] : ['OK'];
    const valid = (index: number | undefined): index is number => typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < buttons.length;
    return {
        window,
        kind: options.type ?? 'none',
        title: options.title ?? 'Code-XR',
        message: options.message,
        detail: options.detail ?? null,
        buttons,
        defaultId: valid(options.defaultId) ? options.defaultId : null,
        cancelId: valid(options.cancelId) ? options.cancelId : electronCancelId(buttons, options.defaultId),
        checkboxLabel: options.checkboxLabel ?? null,
        checkboxChecked: options.checkboxChecked === true,
    };
}

/** The core's answer as Electron's `{ response, checkboxChecked }`; anything malformed is the cancel button. */
export function messageBoxResult(request: MessageBoxRequest, answer: unknown): { response: number; checkboxChecked: boolean } {
    const { response, checkboxChecked } = (answer ?? {}) as { response?: unknown; checkboxChecked?: unknown };
    const valid = typeof response === 'number' && Number.isInteger(response) && response >= 0 && response < request.buttons.length;
    return { response: valid ? response : request.cancelId, checkboxChecked: typeof checkboxChecked === 'boolean' ? checkboxChecked : request.checkboxChecked };
}
