import { t } from '../../shared/i18n/i18n.ts';

/**
 * #949: the preview tab's pure rules (previewTab.ts draws it): its ids, its
 * title, and which layers of the workbench the native page must step aside for.
 */

/** Every preview tab's id starts so (custom tabs carry a prefix of their own). */
export const PREVIEW_ID_PREFIX = 'preview:';

/** Whether a saved or open tab id is a preview's. */
export function isPreviewTabId(id: string): boolean {
    return id.startsWith(PREVIEW_ID_PREFIX) && /^[\w:-]{1,80}$/.test(id);
}

/**
 * The workbench layers drawn over the editor area: the command palette, the
 * context menus and modal dialogs. The preview's native view sits above the
 * page, so it hides while one is open.
 */
export const PREVIEW_OVERLAYS = '.quick-input-layer:not([hidden]), .context-menu, [aria-modal="true"]';

/** "Preview: localhost:5173" for a page, "Preview" before one is open. */
export function previewTitle(url: string | null): string {
    if (!url) {
        return t('preview.tabTitle');
    }
    try {
        return t('preview.tabTitleOf', { host: new URL(url).host });
    } catch {
        return t('preview.tabTitle');
    }
}
