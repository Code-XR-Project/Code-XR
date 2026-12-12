/** The DOM-free arithmetic of renderer/scrollStrip.ts (#854, #855). */

/** Which ends of the strip hide entries. */
export function stripFade(scrollLeft: number, scrollWidth: number, clientWidth: number): { start: boolean; end: boolean } {
    const more = scrollWidth - clientWidth;
    return { start: more > 1 && scrollLeft > 1, end: more > 1 && scrollLeft < more - 1 };
}

/**
 * The scrollLeft that shows an entry whole and outside the faded edges, or null when it already is.
 * Positions are relative to the strip's visible box; `inset` is the width of the fade.
 */
export function revealScrollLeft(scrollLeft: number, clientWidth: number, itemStart: number, itemEnd: number, inset: number): number | null {
    const room = Math.max(0, Math.min(inset, (clientWidth - (itemEnd - itemStart)) / 2));
    if (itemStart < room) {
        return Math.max(0, scrollLeft + itemStart - room);
    }
    if (itemEnd > clientWidth - room) {
        return scrollLeft + itemEnd - (clientWidth - room);
    }
    return null;
}
