/**
 * #525 (O23): what an arrow key does in a tree (the WAI-ARIA tree pattern),
 * shared by the explorer, Source Control, Search and the Debug trees. Kept
 * free of the DOM so it is unit-tested, like `contextMenuModel.ts`;
 * `treeKeyboard.ts` applies it to a rendered tree.
 *
 * A tree is described as its visible rows, top to bottom: each row's depth
 * (`level`, 1 at the top) and whether it is expanded (`true`), collapsed
 * (`false`) or a leaf (`undefined`). Rows of a collapsed folder are not
 * visible, so they are not in the list.
 */

export interface TreeKeyRow {
    readonly level: number;
    /** true: expanded, false: collapsed, undefined: a leaf (nothing to expand). */
    readonly expanded?: boolean | undefined;
}

/** What the key asks for: move the focus to a row, expand or collapse one, or nothing. */
export type TreeKeyAction =
    | { readonly kind: 'focus'; readonly index: number }
    | { readonly kind: 'expand'; readonly index: number }
    | { readonly kind: 'collapse'; readonly index: number }
    | null;

/** The row a row belongs to: the nearest row above it at a lower level; -1 at the top. */
export function parentIndex(rows: readonly TreeKeyRow[], index: number): number {
    const row = rows[index];
    if (!row) {
        return -1;
    }
    for (let candidate = index - 1; candidate >= 0; candidate--) {
        if ((rows[candidate]?.level ?? 0) < row.level) {
            return candidate;
        }
    }
    return -1;
}

/**
 * The action of `key` on the row at `index`:
 * Down/Up move one row, Home/End to the first/last, Right expands a collapsed
 * row or enters an expanded one (its first child), Left collapses an expanded
 * row or goes to its parent. Any other key: null (the view handles it).
 */
export function treeKeyAction(key: string, rows: readonly TreeKeyRow[], index: number): TreeKeyAction {
    const row = rows[index];
    if (!row) {
        // Nothing focused yet: any move starts at the top.
        return rows.length > 0 && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)
            ? { kind: 'focus', index: key === 'End' ? rows.length - 1 : 0 }
            : null;
    }
    const focus = (target: number): TreeKeyAction => (target >= 0 && target < rows.length && target !== index ? { kind: 'focus', index: target } : null);
    switch (key) {
        case 'ArrowDown': return focus(index + 1);
        case 'ArrowUp': return focus(index - 1);
        case 'Home': return focus(0);
        case 'End': return focus(rows.length - 1);
        case 'ArrowRight':
            if (row.expanded === false) {
                return { kind: 'expand', index };
            }
            // An expanded row enters its first child; an empty one or a leaf stays.
            return row.expanded === true && (rows[index + 1]?.level ?? 0) > row.level ? focus(index + 1) : null;
        case 'ArrowLeft':
            if (row.expanded === true) {
                return { kind: 'collapse', index };
            }
            return focus(parentIndex(rows, index));
        default:
            return null;
    }
}

/**
 * The row that keeps the tab stop after a tree is drawn again (roving
 * tabindex): the one with the key that had it, else the first row; -1 when
 * the tree is empty.
 */
export function rovingIndex(keys: readonly string[], previous: string | null): number {
    if (keys.length === 0) {
        return -1;
    }
    const kept = previous === null ? -1 : keys.indexOf(previous);
    return kept >= 0 ? kept : 0;
}
