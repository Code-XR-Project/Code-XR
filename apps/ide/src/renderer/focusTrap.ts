/**
 * #525 (O23): keeps Tab inside a dialog (the guided tour's card, the review of
 * an agent's edit). `trapTabTarget` (focusTrapModel.ts) is the pure decision, unit-tested;
 * `trapTab` applies it to a keydown and `focusablesIn` lists what Tab visits.
 */
import { trapTabTarget } from './focusTrapModel.ts';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

/** The elements of `container` Tab visits, in order (hidden ones left out). */
export function focusablesIn(container: HTMLElement, selector = FOCUSABLE): HTMLElement[] {
    return [...container.querySelectorAll<HTMLElement>(selector)].filter((node) => !node.closest('[hidden]') && node.getClientRects().length > 0);
}

/**
 * Handles a Tab keydown for `container`: wraps from the last element to the
 * first (and back with Shift), and brings an outside focus back in. Returns
 * whether the key was a Tab (so the caller stops looking at it).
 */
export function trapTab(event: KeyboardEvent, container: HTMLElement, focusables: readonly HTMLElement[] = focusablesIn(container)): boolean {
    if (event.key !== 'Tab') {
        return false;
    }
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && container.contains(active);
    const index = inside ? focusables.indexOf(active) : -1;
    // Focus inside the container but on nothing listed (a Monaco editor's own field): leave it to the browser.
    const target = inside && index < 0 ? null : trapTabTarget(focusables.length, index, event.shiftKey);
    const element = target === null ? undefined : focusables[target];
    if (element) {
        event.preventDefault();
        element.focus();
    }
    return true;
}
