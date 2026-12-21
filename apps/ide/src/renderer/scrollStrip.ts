/**
 * A row of filters that scrolls sideways when it does not fit (#854, #855): the Settings
 * categories and the Connectors sections in a narrow editor column. The scrollbar is hidden,
 * so the side with more entries fades out (`has-more-start` / `has-more-end`, masks in each
 * area's CSS), and an entry reached with the keyboard is scrolled clear of that fade.
 */

import { revealScrollLeft, stripFade } from './scrollStripModel.ts';

export interface ScrollStrip {
    /** Recompute the fades (after the entries or the layout changed). */
    update(): void;
    /** Scroll an entry into the visible part of the strip. */
    reveal(item: HTMLElement): void;
    dispose(): void;
}

/**
 * Wire a strip: fades follow its scroll and size, and keyboard focus keeps the focused entry visible.
 * `isStrip` says whether the element currently lays out as a row (a container query may turn it into a column).
 */
export function attachScrollStrip(strip: HTMLElement, isStrip: () => boolean): ScrollStrip {
    const fadeWidth = (): number => {
        const value = Number.parseFloat(getComputedStyle(strip).getPropertyValue('--space-7'));
        return Number.isFinite(value) ? value : 32;
    };
    function update(): void {
        const on = isStrip();
        const fade = stripFade(strip.scrollLeft, strip.scrollWidth, strip.clientWidth);
        strip.classList.toggle('has-more-start', on && fade.start);
        strip.classList.toggle('has-more-end', on && fade.end);
    }
    function reveal(item: HTMLElement): void {
        if (!isStrip() || !strip.contains(item)) {
            return;
        }
        const box = strip.getBoundingClientRect();
        const rect = item.getBoundingClientRect();
        const next = revealScrollLeft(strip.scrollLeft, strip.clientWidth, rect.left - box.left, rect.right - box.left, fadeWidth());
        if (next !== null) {
            // Only the strip scrolls: scrollIntoView would also move the page around it.
            strip.scrollLeft = next;
        }
    }
    const onFocus = (event: FocusEvent): void => {
        if (event.target instanceof HTMLElement) {
            reveal(event.target);
        }
    };
    strip.addEventListener('scroll', update, { passive: true });
    strip.addEventListener('focusin', onFocus);
    const resize = new ResizeObserver(update);
    resize.observe(strip);
    return {
        update,
        reveal,
        dispose(): void {
            strip.removeEventListener('scroll', update);
            strip.removeEventListener('focusin', onFocus);
            resize.disconnect();
        },
    };
}
