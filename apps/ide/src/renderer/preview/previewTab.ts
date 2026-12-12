import { detectDevServerUrls, normalizePreviewAddress, pageElementLabel } from '@codexr/core/agent-prompts/pageElements';
import type { CodeXRApi } from '../../shared/api.ts';
import type { ChatAttachment } from '../../shared/agents.ts';
import type { PreviewAction, PreviewEvent } from '../../shared/preview.ts';
import { t } from '../../shared/i18n/i18n.ts';
import type { CustomEditorContext, CustomEditorInput, CustomEditorView } from '../editor/customEditor.ts';
import { el, icon } from '../dom.ts';
import './preview.css';
import { PREVIEW_ID_PREFIX, PREVIEW_OVERLAYS, previewTitle } from './previewModel.ts';

/**
 * #949 (M9): the local preview tab. The page itself is drawn by a webview of
 * its own that the main process lays over this tab's slot (shared/preview.ts,
 * src/main/preview/previewService.ts); the tab offers the toolbar (back,
 * forward, reload, the address bar with the dev servers found in the
 * terminals, Pick element, open in the system browser) and keeps the main
 * process told where the slot is. The native view sits above the page, so it
 * steps aside while the command palette, a menu or a dialog is open.
 */

const BACK_ICON = 'M15 18l-6-6 6-6';
const FORWARD_ICON = 'M9 18l6-6-6-6';
const RELOAD_ICON = 'M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5';
const EXTERNAL_ICON = 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5';
const PICK_ICON = 'M4 4l7 17 2.5-7.5L21 11z';
/** The tab's glyph: a window with its address bar. */
export const PREVIEW_TAB_ICON = 'M3 5h18v14H3zM3 9h18M6 7h.01M8.5 7h.01';
const OVERLAY_POLL_MS = 250;

export interface PreviewTabDeps {
    readonly api: Pick<CodeXRApi, 'preview'>;
    /** The terminals' recent output, for the dev-server suggestions. */
    terminalOutput(): string;
    /** Puts a picked element's chip in the active chat's composer (a new chat's when none is open). */
    attach(item: ChatAttachment): Promise<boolean>;
}

/** The views open now, by tab id: the main process's events go to their tab. */
const views = new Map<string, (event: PreviewEvent) => void>();
let subscribed = false;

function subscribe(api: Pick<CodeXRApi, 'preview'>): void {
    if (subscribed) {
        return;
    }
    subscribed = true;
    api.preview.onDidChange((event) => views.get(event.id)?.(event));
}

/** A small data-URL thumbnail of a PNG screenshot, for the chip. */
async function thumbnailOf(data: string): Promise<string> {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const scale = Math.min(1, 96 / Math.max(image.naturalWidth, image.naturalHeight, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
}

function iconButton(path: string, label: string, testId: string): HTMLButtonElement {
    return el('button', { className: 'ui-button is-ghost is-icon is-sm', attrs: { type: 'button', title: label, 'aria-label': label, 'data-testid': testId } }, [icon(path)]);
}

function createView(id: string, context: CustomEditorContext, deps: PreviewTabDeps, initialUrl: string | null): CustomEditorView {
    subscribe(deps.api);
    const back = iconButton(BACK_ICON, t('preview.back'), 'preview-back');
    const forward = iconButton(FORWARD_ICON, t('preview.forward'), 'preview-forward');
    const reload = iconButton(RELOAD_ICON, t('preview.reload'), 'preview-reload');
    const listId = `preview-suggestions-${id.replace(/\W/g, '-')}`;
    const address = el('input', { className: 'ui-input preview-address', attrs: { type: 'text', spellcheck: 'false', autocomplete: 'off', list: listId, placeholder: t('preview.addressPlaceholder'), 'aria-label': t('preview.address'), 'data-testid': 'preview-address' } });
    const suggestions = el('datalist', { attrs: { id: listId } });
    const form = el('form', { className: 'preview-address-form' }, [address, suggestions]);
    const pickLabel = el('span', { text: t('preview.pick') });
    const pick = el('button', { className: 'ui-button is-sm preview-pick', attrs: { type: 'button', title: t('preview.pickTitle'), 'aria-pressed': 'false', 'data-testid': 'preview-pick' } }, [icon(PICK_ICON), pickLabel]);
    const external = iconButton(EXTERNAL_ICON, t('preview.openExternal'), 'preview-open-external');
    const toolbar = el('div', { className: 'preview-toolbar', attrs: { role: 'toolbar', 'aria-label': t('preview.tabTitle') } }, [back, forward, reload, form, pick, external]);
    const notice = el('div', { className: 'preview-notice', attrs: { role: 'status', 'data-testid': 'preview-notice' } });
    notice.hidden = true;
    const detectedList = el('div', { className: 'ui-empty-actions preview-detected' });
    const detected = el('div', { className: 'preview-detected-block' }, [el('p', { className: 'preview-detected-title', text: t('preview.empty.detected') }), detectedList]);
    const empty = el('div', { className: 'ui-empty preview-empty', attrs: { 'data-testid': 'preview-empty' } }, [
        el('span', { className: 'ui-empty-icon', attrs: { 'aria-hidden': 'true' } }, [icon(PREVIEW_TAB_ICON)]),
        el('p', { className: 'ui-empty-title', text: t('preview.empty.title') }),
        el('p', { className: 'ui-empty-text', text: t('preview.empty.text') }),
        detected,
    ]);
    const slot = el('div', { className: 'preview-slot', attrs: { 'data-testid': 'preview-slot' } }, [empty]);
    const element = el('div', { className: 'preview-tab', attrs: { 'data-testid': 'preview-tab' } }, [toolbar, notice, slot]);

    let url: string | null = null;
    let opened = false;
    let shown = false;
    let covered = false;
    let picking = false;
    let frame = 0;
    let poll: ReturnType<typeof setInterval> | undefined;

    const fail = (reason: unknown): void => showNotice(t('preview.error', { message: reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(reason) }), 'error');
    function showNotice(text: string, kind: 'info' | 'error' | 'picking' = 'info'): void {
        notice.hidden = text === '';
        notice.textContent = text;
        notice.dataset['kind'] = kind;
        report();
    }
    function bounds(): { x: number; y: number; width: number; height: number } | null {
        const rect = slot.getBoundingClientRect();
        return shown && !covered && opened && rect.width > 0 && rect.height > 0 ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null;
    }
    function report(): void {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
            if (opened) {
                deps.api.preview.setBounds(id, bounds()).catch(fail);
            }
        });
    }
    function renderSuggestions(): void {
        const urls = detectDevServerUrls(deps.terminalOutput()).slice(0, 6);
        suggestions.replaceChildren(...urls.map((value) => el('option', { attrs: { value } })));
        detectedList.replaceChildren(...urls.map((value) => {
            const button = el('button', { className: 'ui-button is-sm', text: value.replace(/\/$/, ''), attrs: { type: 'button', title: t('preview.suggestions'), 'data-testid': 'preview-suggestion' } });
            button.addEventListener('click', () => go(value));
            return button;
        }));
        detected.hidden = urls.length === 0;
    }
    function setPicking(next: boolean): void {
        picking = next;
        pick.setAttribute('aria-pressed', String(next));
        pick.classList.toggle('is-primary', next);
        if (next) {
            showNotice(t('preview.picking'), 'picking');
        } else if (notice.dataset['kind'] === 'picking') {
            showNotice('');
        }
    }
    function go(raw: string): void {
        const address_ = normalizePreviewAddress(raw);
        if (!address_.ok) {
            showNotice(address_.problem === 'not-local' ? t('preview.refused.notLocal', { url: raw.trim() }) : t('preview.refused.invalid'), 'error');
            return;
        }
        url = address_.url;
        address.value = url;
        showNotice('');
        context.setTitle(previewTitle(url));
        empty.hidden = true;
        const open = opened ? deps.api.preview.navigate(id, url) : deps.api.preview.open(id, url, bounds());
        opened = true;
        open.then(report, (reason: unknown) => {
            fail(reason);
        });
    }
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        go(address.value);
    });
    const act = (action: PreviewAction): void => {
        if (opened) {
            deps.api.preview.action(id, action).catch(fail);
        }
    };
    back.addEventListener('click', () => act('back'));
    forward.addEventListener('click', () => act('forward'));
    reload.addEventListener('click', () => act('reload'));
    external.addEventListener('click', () => {
        if (opened) {
            deps.api.preview.openExternal(id).catch(fail);
        }
    });
    pick.addEventListener('click', () => togglePick());
    function togglePick(): void {
        if (!opened) {
            address.focus();
            return;
        }
        const next = !picking;
        setPicking(next);
        deps.api.preview.setPicking(id, next).catch((reason: unknown) => {
            setPicking(false);
            fail(reason);
        });
    }
    // Esc in the workbench leaves the mode too (in the page, the picker handles it).
    const onKey = (event: KeyboardEvent): void => {
        if (picking && shown && event.key === 'Escape') {
            event.preventDefault();
            setPicking(false);
            deps.api.preview.setPicking(id, false).catch(fail);
        }
    };
    document.addEventListener('keydown', onKey, true);

    async function picked(event: Extract<PreviewEvent, { type: 'picked' }>): Promise<void> {
        setPicking(false);
        const label = pageElementLabel(event.element);
        const screenshot = event.screenshot ? { ...event.screenshot, thumbnail: await thumbnailOf(event.screenshot.data).catch(() => '') } : undefined;
        const item: ChatAttachment = { kind: 'page-element', element: event.element, ...(screenshot && screenshot.thumbnail ? { screenshot } : {}) };
        const attached = await deps.attach(item).catch(() => false);
        context.status(attached ? t('preview.picked', { label }) : t('preview.pickedNoChat', { label }));
    }
    views.set(id, (event) => {
        switch (event.type) {
            case 'loading':
                address.value = event.url;
                break;
            case 'loaded':
                url = event.url;
                address.value = event.url;
                context.setTitle(previewTitle(event.url));
                break;
            case 'blocked':
                showNotice(t('preview.blocked', { url: event.url }), 'error');
                break;
            case 'pick-cancelled':
                setPicking(false);
                break;
            case 'picked':
                void picked(event);
                break;
        }
    });

    new ResizeObserver(report).observe(slot);
    window.addEventListener('resize', report);
    renderSuggestions();
    if (initialUrl) {
        go(initialUrl);
    }

    return {
        element,
        onShow(): void {
            shown = true;
            renderSuggestions();
            clearInterval(poll);
            // The native view is above the page: it steps aside while an overlay of the workbench is open.
            poll = setInterval(() => {
                const now = document.querySelector(PREVIEW_OVERLAYS) !== null;
                if (now !== covered) {
                    covered = now;
                    report();
                }
            }, OVERLAY_POLL_MS);
            report();
        },
        onHide(): void {
            shown = false;
            clearInterval(poll);
            if (picking) {
                setPicking(false);
                deps.api.preview.setPicking(id, false).catch(() => undefined);
            }
            if (opened) {
                // Synchronously-ordered hide: the tab leaves now, not a frame later.
                cancelAnimationFrame(frame);
                deps.api.preview.setBounds(id, null).catch(() => undefined);
            }
        },
        focus(): void {
            if (!opened) {
                address.focus();
            }
        },
        dispose(): void {
            shown = false;
            clearInterval(poll);
            cancelAnimationFrame(frame);
            views.delete(id);
            document.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', report);
            deps.api.preview.close(id).catch(() => undefined);
        },
        togglePick,
    } as CustomEditorView & { togglePick(): void };
}

/** The views by tab id, for the Pick Element command. */
const pickers = new Map<string, () => void>();

/** A preview tab's input: `url` opens right away; without it the tab offers the address bar and the detected dev servers. */
export function previewInput(id: string, deps: PreviewTabDeps, url: string | null = null): CustomEditorInput {
    return {
        id,
        title: url ? previewTitle(url) : t('preview.tabTitle'),
        iconPath: PREVIEW_TAB_ICON,
        create: (context) => {
            const view = createView(id, context, deps, url) as CustomEditorView & { togglePick(): void };
            pickers.set(id, view.togglePick);
            const dispose = view.dispose?.bind(view);
            return { ...view, dispose: () => { pickers.delete(id); dispose?.(); } };
        },
    };
}

/** Toggles the picker of tab `id`; false when that tab is not a preview. */
export function togglePreviewPick(id: string | null): boolean {
    const toggle = id ? pickers.get(id) : undefined;
    toggle?.();
    return toggle !== undefined;
}

/** A new preview tab's id. */
export function newPreviewId(): string {
    return `${PREVIEW_ID_PREFIX}${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}
