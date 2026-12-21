/**
 * Epic #392 (CI2): which toasts of the notification stack are on screen.
 * The newest `max` are shown; older ones fold into a "+N more" row until the
 * person expands the stack. A toast that waits for an answer (it has actions,
 * or is an error) is never folded away: hiding a question is how a window
 * ends up stuck on something nobody can see. Pure, for the unit tests.
 */
export interface StackEntry {
    /** An error or a toast with actions: always visible. */
    readonly pinned: boolean;
}

export interface StackLayout {
    /** Per entry, oldest first: whether it is folded away. */
    readonly hidden: readonly boolean[];
    /** How many are folded (the "+N more" row shows when this is above 0). */
    readonly overflow: number;
}

export const MAX_VISIBLE_NOTIFICATIONS = 3;

export function stackLayout(entries: readonly StackEntry[], expanded: boolean, max: number = MAX_VISIBLE_NOTIFICATIONS): StackLayout {
    if (expanded) {
        return { hidden: entries.map(() => false), overflow: 0 };
    }
    const hidden = entries.map(() => false);
    let shown = entries.filter((entry) => entry.pinned).length;
    // Newest first: the unpinned ones fill what is left of the budget.
    for (let index = entries.length - 1; index >= 0; index -= 1) {
        if (entries[index]!.pinned) {
            continue;
        }
        if (shown < max) {
            shown += 1;
        } else {
            hidden[index] = true;
        }
    }
    return { hidden, overflow: hidden.filter(Boolean).length };
}
