/**
 * #535 (O32): what a key does in a horizontal tab list (the WAI-ARIA tabs
 * pattern), shared by the Settings scope tabs, the terminal tabs and the panel
 * views. Kept free of the DOM so it is unit-tested, like `treeKeyModel.ts`.
 *
 * Right/Left move to the next/previous tab and wrap around, Home/End go to the
 * first/last. A disabled tab is skipped (it cannot be focused). Any other key,
 * or a move that lands where it started: null (the view handles it).
 */

export function tablistKeyTarget(key: string, count: number, index: number, disabled: readonly boolean[] = []): number | null {
    const enabled = (candidate: number): boolean => disabled[candidate] !== true;
    const usable = Array.from({ length: Math.max(0, count) }, (_, candidate) => candidate).filter(enabled);
    if (usable.length === 0) {
        return null;
    }
    let target: number | undefined;
    switch (key) {
        case 'Home': target = usable[0]; break;
        case 'End': target = usable.at(-1); break;
        case 'ArrowRight':
        case 'ArrowLeft': {
            const step = key === 'ArrowRight' ? 1 : -1;
            if (index < 0 || index >= count) {
                target = step === 1 ? usable[0] : usable.at(-1);
                break;
            }
            for (let offset = 1; offset <= count; offset++) {
                const candidate = (((index + step * offset) % count) + count) % count;
                if (enabled(candidate)) {
                    target = candidate;
                    break;
                }
            }
            break;
        }
        default: return null;
    }
    return target === undefined || target === index ? null : target;
}

/**
 * The tab that holds the list's single Tab stop (roving tabindex): the
 * selected one when it can be focused, else the first enabled tab; -1 when
 * none can.
 */
export function tablistTabStop(count: number, selected: number, disabled: readonly boolean[] = []): number {
    if (selected >= 0 && selected < count && disabled[selected] !== true) {
        return selected;
    }
    for (let candidate = 0; candidate < count; candidate++) {
        if (disabled[candidate] !== true) {
            return candidate;
        }
    }
    return -1;
}
