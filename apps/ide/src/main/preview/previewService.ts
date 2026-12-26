import { isLocalPreviewUrl, toPageElementInput, type PageElementInput } from '@codexr/core/agent-prompts/pageElements';
import { coreRequest, shell, type BrowserWindow } from '../host/desktop.ts';
import { log } from '../log.ts';
import { sanitizeBounds } from '../analysis/sceneUrl.ts';
import { PREVIEW_ACTIONS, PREVIEW_IPC_EVENTS, isPreviewId, previewScript, toPreviewPageMessage, type PreviewAction, type PreviewEvent, type PreviewScreenshot } from '../../shared/preview.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #949 (M9): the local preview. Each preview tab of a window gets a webview
 * of its own in the Rust core (src-tauri/src/preview.rs), laid over the
 * tab's slot like the scene view: a separate page in an incognito store, on
 * an address of this computer only, with no IDE bridge and no permission.
 *
 * The page's one way out is the element picker's message (src/previewPicker,
 * `preview.message`), which this service takes only from a preview of a
 * window, and a pick only while the person armed the picker for that
 * preview: one pick per arming, checked by the shared core's
 * `toPageElementInput`, the page address taken from the core, never from
 * the page. A pick goes to the window's renderer, which puts it in the active
 * chat's composer.
 */

interface Preview {
    readonly label: string;
    readonly id: string;
    readonly win: BrowserWindow;
    url: string;
    picking: boolean;
    created: boolean;
}

let nextPreview = 1;
const byLabel = new Map<string, Preview>();

function find(win: BrowserWindow, id: unknown): Preview | null {
    if (!isPreviewId(id)) {
        return null;
    }
    for (const preview of byLabel.values()) {
        if (preview.win === win && preview.id === id) {
            return preview;
        }
    }
    return null;
}

function required(win: BrowserWindow, id: unknown): Preview {
    const preview = find(win, id);
    if (!preview) {
        throw new Error('This window has no such preview.');
    }
    return preview;
}

function checkedUrl(url: unknown): string {
    if (typeof url !== 'string' || url.length > 2048 || !isLocalPreviewUrl(url)) {
        throw new Error('The preview shows pages on this computer only (localhost, 127.0.0.1, [::1]).');
    }
    return new URL(url).href;
}

function send(preview: Preview, event: PreviewEvent): void {
    if (!preview.win.isDestroyed()) {
        preview.win.webContents.send(PREVIEW_IPC_EVENTS.previewEvent, event);
    }
}

function closeAll(win: BrowserWindow): void {
    for (const preview of [...byLabel.values()]) {
        if (preview.win === win) {
            byLabel.delete(preview.label);
        }
    }
}

/** Opens tab `id`'s preview on `url`, or moves the one it has there. */
export async function openPreview(win: BrowserWindow, id: unknown, url: unknown, bounds: unknown): Promise<void> {
    if (!isPreviewId(id)) {
        throw new Error('Not a preview tab.');
    }
    const address = checkedUrl(url);
    const known = find(win, id);
    if (known) {
        await navigatePreview(win, id, address);
        await setPreviewBounds(win, id, bounds);
        return;
    }
    const preview: Preview = { label: `preview-${nextPreview++}`, id, win, url: address, picking: false, created: false };
    if (![...byLabel.values()].some((other) => other.win === win)) {
        win.once('closed', () => closeAll(win));
    }
    byLabel.set(preview.label, preview);
    try {
        await coreRequest('preview.create', { window: win.label, webview: preview.label, url: address, bounds: sanitizeBounds(bounds) });
        preview.created = true;
    } catch (error) {
        byLabel.delete(preview.label);
        throw error;
    }
}

export async function navigatePreview(win: BrowserWindow, id: unknown, url: unknown): Promise<void> {
    const preview = required(win, id);
    const address = checkedUrl(url);
    await coreRequest('preview.navigate', { webview: preview.label, url: address });
}

export async function previewAction(win: BrowserWindow, id: unknown, action: unknown): Promise<void> {
    const preview = required(win, id);
    if (!(PREVIEW_ACTIONS as readonly unknown[]).includes(action)) {
        throw new Error(`Unknown preview action: ${String(action)}`);
    }
    await coreRequest('preview.eval', { webview: preview.label, script: previewScript(action as PreviewAction) });
}

export async function setPreviewBounds(win: BrowserWindow, id: unknown, bounds: unknown): Promise<void> {
    const preview = find(win, id);
    if (preview?.created) {
        await coreRequest('preview.setBounds', { webview: preview.label, bounds: sanitizeBounds(bounds) });
    }
}

export async function setPreviewPicking(win: BrowserWindow, id: unknown, picking: unknown): Promise<void> {
    const preview = required(win, id);
    preview.picking = picking === true;
    await coreRequest('preview.eval', { webview: preview.label, script: previewScript(preview.picking ? 'arm' : 'disarm') });
}

export async function openPreviewExternally(win: BrowserWindow, id: unknown): Promise<void> {
    const preview = required(win, id);
    await shell.openExternal(checkedUrl(preview.url));
}

export async function closePreview(win: BrowserWindow, id: unknown): Promise<void> {
    const preview = find(win, id);
    if (!preview) {
        return;
    }
    byLabel.delete(preview.label);
    await coreRequest('preview.close', { webview: preview.label });
}

/** The picked element's screenshot, cropped by the core, or undefined where the system webview takes none. */
async function screenshotOf(preview: Preview, element: PageElementInput): Promise<PreviewScreenshot | undefined> {
    try {
        const shot = (await coreRequest('preview.capture', { webview: preview.label, rect: element.box, viewport: element.viewport })) as { mimeType?: unknown; data?: unknown } | null;
        return shot && shot.mimeType === 'image/png' && typeof shot.data === 'string' && shot.data.length > 0 ? { mimeType: 'image/png', data: shot.data } : undefined;
    } catch (error) {
        log.info(`Preview: no screenshot of the picked element (${errorText(error)})`);
        return undefined;
    }
}

/**
 * A message from a preview (the core's `preview.message`): the core checked it
 * comes from a preview webview on a local page and gives that page's address.
 */
export async function handlePreviewMessage(params: unknown): Promise<void> {
    const { webview, url, message } = (params ?? {}) as { webview?: unknown; url?: unknown; message?: unknown };
    const preview = typeof webview === 'string' ? byLabel.get(webview) : undefined;
    const checked = toPreviewPageMessage(message);
    if (!preview || !checked || typeof url !== 'string') {
        return;
    }
    switch (checked.type) {
        case 'loading':
        case 'loaded':
            if (!isLocalPreviewUrl(url)) {
                return;
            }
            preview.url = url;
            if (preview.picking && checked.type === 'loading') {
                // The page went away under the picker: its mode ended with it.
                preview.picking = false;
                send(preview, { id: preview.id, type: 'pick-cancelled' });
            }
            send(preview, { id: preview.id, type: checked.type, url });
            return;
        case 'blocked':
            send(preview, { id: preview.id, type: 'blocked', url: url.slice(0, 2048) });
            return;
        case 'cancel':
            if (preview.picking) {
                preview.picking = false;
                send(preview, { id: preview.id, type: 'pick-cancelled' });
            }
            return;
        case 'pick': {
            // Only the pick the person asked for: once per arming, from that preview.
            if (!preview.picking || !isLocalPreviewUrl(url)) {
                log.warn(`Preview: ignored a pick the person did not ask for (${preview.label})`);
                return;
            }
            preview.picking = false;
            const element = toPageElementInput({ ...(checked.element as Record<string, unknown>), url });
            if (!element) {
                send(preview, { id: preview.id, type: 'pick-cancelled' });
                return;
            }
            const screenshot = await screenshotOf(preview, element);
            send(preview, { id: preview.id, type: 'picked', element, ...(screenshot ? { screenshot } : {}) });
            return;
        }
    }
}

/** For tests: the previews open now. */
export function openPreviews(): ReadonlyArray<{ readonly label: string; readonly id: string; readonly url: string; readonly picking: boolean }> {
    return [...byLabel.values()].map(({ label, id, url, picking }) => ({ label, id, url, picking }));
}
