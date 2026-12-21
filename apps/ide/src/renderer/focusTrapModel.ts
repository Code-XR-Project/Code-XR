/** #525 (O23): the pure part of the focus trap (`focusTrap.ts`), free of the DOM so it is unit-tested. */

/** Where Tab must go, as an index into the focusable elements, or null to let the browser move it. */
export function trapTabTarget(count: number, activeIndex: number, shift: boolean): number | null {
    if (count === 0) {
        return null;
    }
    const first = 0;
    const last = count - 1;
    if (activeIndex < 0) {
        // The focus is outside: it comes back in at the end it would enter from.
        return shift ? last : first;
    }
    if (shift && activeIndex === first) {
        return last;
    }
    if (!shift && activeIndex === last) {
        return first;
    }
    return null;
}
