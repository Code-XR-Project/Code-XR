import { t } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import type { MarkdownPreview, MarkdownPreviewHost } from './markdownPreview.ts';
import { errorText } from '../../shared/errorText.ts';

type PreviewModule = { createMarkdownPreview(host: MarkdownPreviewHost): MarkdownPreview };

/**
 * #518: the Markdown preview (marked, DOMPurify and the renderer of
 * markdownPreview.ts) loads on the first preview, not with the editor groups,
 * which every first file open waits for. Until it arrives a holder stands in
 * for it, with the same classes and size (the side pane's `style.flex`, a
 * tab's `is-tab`), and keeps the last file, text and line asked for; the real
 * preview then takes the holder's place in the document. `element` is a
 * getter: it is the holder, then the preview.
 */
export function lazyMarkdownPreview(host: MarkdownPreviewHost, load: () => Promise<PreviewModule> = () => import('./markdownPreview.ts')): MarkdownPreview {
    const holder = el('section', { className: 'markdown-preview', attrs: { 'aria-label': 'Markdown preview', 'aria-busy': 'true', 'data-testid': 'markdown-preview-loading' } });
    let real: MarkdownPreview | null = null;
    let shown: { path: string; text: string } | null = null;
    let line: number | null = null;
    let disposed = false;
    load().then((module) => {
        if (disposed) {
            return;
        }
        const preview = module.createMarkdownPreview(host);
        real = preview;
        preview.element.classList.add(...holder.classList);
        if (holder.style.flex) {
            preview.element.style.flex = holder.style.flex;
        }
        holder.replaceWith(preview.element);
        if (shown) {
            preview.show(shown.path, shown.text);
        }
        if (line !== null) {
            preview.scrollToLine(line);
        }
    }).catch((error: unknown) => {
        holder.removeAttribute('aria-busy');
        holder.replaceChildren(el('div', { className: 'viewer-message muted', text: t('markdownPreview.failed', { error: errorText(error) }) }));
    });
    return {
        get element() {
            return real?.element ?? holder;
        },
        path: () => (real ? real.path() : shown?.path ?? null),
        show(path, text) {
            if (real) {
                real.show(path, text);
            } else {
                shown = { path, text };
            }
        },
        update(text) {
            if (real) {
                real.update(text);
            } else if (shown) {
                shown = { ...shown, text };
            }
        },
        scrollToLine(next) {
            if (real) {
                real.scrollToLine(next);
            } else {
                line = next;
            }
        },
        dispose() {
            disposed = true;
            // Like the preview's own dispose, it leaves the document.
            holder.remove();
            real?.dispose();
        },
    };
}
