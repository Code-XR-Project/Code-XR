/**
 * Draws a list again without losing the keyboard: replacing the elements of a
 * list drops the focus, and lists that follow live data are drawn again on
 * their own. Each item says which one it is in `data-focus`; the focus goes
 * back to the same control (by its place) of the same item, if it is there.
 */
export function keepFocus(container: HTMLElement, draw: () => void): void {
    const active = document.activeElement;
    const item = active instanceof HTMLElement && container.contains(active) ? active.closest<HTMLElement>('[data-focus]') : null;
    const at = item ? controlsOf(item).indexOf(active as HTMLElement) : -1;
    draw();
    if (item && at >= 0) {
        const again = container.querySelector<HTMLElement>(`[data-focus="${CSS.escape(item.dataset['focus'] ?? '')}"]`);
        controlsOf(again)[at]?.focus({ preventScroll: true });
    }
}

function controlsOf(item: HTMLElement | null): HTMLElement[] {
    return [...item?.querySelectorAll<HTMLElement>('button, summary, a[href], input, select') ?? []];
}
