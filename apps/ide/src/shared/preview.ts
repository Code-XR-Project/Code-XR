/**
 * #949 (M9): the local preview's contract between the renderer, the bridge
 * and the main process (src/main/preview/previewService.ts, the Rust core's
 * src-tauri/src/preview.rs), and what the previewed page's picker may send.
 *
 * A preview is a webview of the window over its editor tab's slot, on a page
 * of this computer only (agent-prompts/pageElements.ts `isLocalPreviewUrl`).
 * The renderer names a preview by its tab's id; the main process owns the
 * webview, its address and whether the picker is armed.
 */
import type { PageElementInput } from '@codexr/core/agent-prompts/pageElements';

/** The global the picker installs in the previewed page (src/previewPicker), for the IDE's own scripts. */
export const PREVIEW_PICKER_GLOBAL = '__codexrPagePicker';

/** The history moves the toolbar offers. */
export const PREVIEW_ACTIONS = ['back', 'forward', 'reload'] as const;
export type PreviewAction = (typeof PREVIEW_ACTIONS)[number];

/** A tab's id: letters, digits, '-', ':' and '_' (the renderer's custom-tab ids). */
export function isPreviewId(value: unknown): value is string {
    return typeof value === 'string' && /^[\w:-]{1,80}$/.test(value);
}

/** The place of a preview over its slot, CSS pixels of the window, or null to hide it. */
export interface PreviewBounds {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/** A screenshot of a picked element (base64 PNG), when the system webview can take one. */
export interface PreviewScreenshot {
    readonly mimeType: 'image/png';
    readonly data: string;
}

/** What happens in a preview, main -> renderer. */
export type PreviewEvent =
    | { readonly id: string; readonly type: 'loading' | 'loaded'; readonly url: string }
    /** The page tried to go to an address that is not on this computer: refused. */
    | { readonly id: string; readonly type: 'blocked'; readonly url: string }
    | { readonly id: string; readonly type: 'picked'; readonly element: PageElementInput; readonly screenshot?: PreviewScreenshot }
    /** The picker left its mode (Escape in the page, or the page went away). */
    | { readonly id: string; readonly type: 'pick-cancelled' };

export const PREVIEW_IPC_CHANNELS = {
    previewOpen: 'codexr:preview:open',
    previewNavigate: 'codexr:preview:navigate',
    previewAction: 'codexr:preview:action',
    previewSetBounds: 'codexr:preview:set-bounds',
    previewSetPicking: 'codexr:preview:set-picking',
    previewOpenExternal: 'codexr:preview:open-external',
    previewClose: 'codexr:preview:close',
} as const;

export const PREVIEW_IPC_EVENTS = {
    previewEvent: 'codexr:preview:event',
} as const;

/** `window.codexr.preview`. */
export interface PreviewApi {
    /** Opens (or re-opens) the preview of tab `id` on `url`; refused for an address not on this computer. */
    open(id: string, url: string, bounds: PreviewBounds | null): Promise<void>;
    navigate(id: string, url: string): Promise<void>;
    action(id: string, action: PreviewAction): Promise<void>;
    setBounds(id: string, bounds: PreviewBounds | null): Promise<void>;
    /** Arms or disarms the element picker in the page. */
    setPicking(id: string, picking: boolean): Promise<void>;
    /** Opens the preview's page in the system browser. */
    openExternal(id: string): Promise<void>;
    close(id: string): Promise<void>;
    onDidChange(listener: (event: PreviewEvent) => void): () => void;
}

/** A message of the picker, as the core forwards it (`preview.message`): a pick, a cancel, or the core's own load and block reports. */
export type PreviewPageMessage =
    | { readonly type: 'pick'; readonly element: unknown }
    | { readonly type: 'cancel' | 'loading' | 'loaded' | 'blocked' };

/** The message if `value` is a well-formed one, else null. The element is checked by the core's `toPageElementInput`. */
export function toPreviewPageMessage(value: unknown): PreviewPageMessage | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const record = value as Record<string, unknown>;
    switch (record['type']) {
        case 'pick':
            return typeof record['element'] === 'object' && record['element'] !== null ? { type: 'pick', element: record['element'] } : null;
        case 'cancel':
        case 'loading':
        case 'loaded':
        case 'blocked':
            return { type: record['type'] };
        default:
            return null;
    }
}

/** The script the IDE runs in the page for a toolbar action or the picker. Only these: nothing else is ever evaluated there. */
export function previewScript(action: PreviewAction | 'arm' | 'disarm'): string {
    switch (action) {
        case 'back':
            return 'history.back()';
        case 'forward':
            return 'history.forward()';
        case 'reload':
            return 'location.reload()';
        case 'arm':
            return `window.${PREVIEW_PICKER_GLOBAL} && window.${PREVIEW_PICKER_GLOBAL}.arm()`;
        case 'disarm':
            return `window.${PREVIEW_PICKER_GLOBAL} && window.${PREVIEW_PICKER_GLOBAL}.disarm()`;
    }
}
