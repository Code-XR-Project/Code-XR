import { rovingIndex, treeKeyAction, type TreeKeyRow } from './treeKeyModel.ts';

/**
 * #525 (O23): the keyboard of a tree drawn by a view (Source Control, Search,
 * the Debug trees), on the pure `treeKeyAction`. The rows are the visible
 * `[role="treeitem"]` elements inside `container`; each one's depth is its
 * `aria-level` and `aria-expanded` says whether it can open. One row at a time
 * is in the Tab order (roving tabindex) and is `aria-selected`; the others
 * are reached with the arrows.
 *
 * Views redraw their rows often (every search result, every Git status):
 * `render` wraps a redraw so the tab stop stays on the row with the same key
 * (`data-tree-key`), and the focus comes back to it when it was in the tree.
 */
export interface TreeKeyboardOptions {
    /** Opens or closes a row that has `aria-expanded`. */
    setExpanded?(row: HTMLElement, expanded: boolean): void;
}

export interface TreeKeyboard {
    /** Runs a redraw of the rows and puts the tab stop (and the focus, if it was there) back. */
    render(draw: () => void): void;
    /** Re-applies the roving tabindex after rows were added (children loaded later). */
    sync(): void;
    /** Removes the listeners. */
    dispose(): void;
}

const keyOf = (row: HTMLElement): string => row.dataset['treeKey'] ?? row.getAttribute('data-path') ?? row.textContent ?? '';

/** The visible rows of a tree container, top to bottom. */
export function visibleTreeRows(container: HTMLElement): HTMLElement[] {
    return [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter((row) => {
        const hidden = row.closest('[hidden]');
        return !hidden || !container.contains(hidden);
    });
}

/** A rendered row as the model sees it. */
export function treeKeyRow(row: HTMLElement): TreeKeyRow {
    const expanded = row.getAttribute('aria-expanded');
    return { level: Number(row.getAttribute('aria-level')) || 1, expanded: expanded === null ? undefined : expanded === 'true' };
}

export function installTreeKeyboard(container: HTMLElement, options: TreeKeyboardOptions = {}): TreeKeyboard {
    let current: string | null = null;

    function setStop(rows: readonly HTMLElement[], target: HTMLElement | undefined): void {
        for (const row of rows) {
            const on = row === target;
            // Only the rows that change: a tree can have thousands, and most keep what they had.
            if (row.getAttribute('tabindex') !== (on ? '0' : '-1') || row.getAttribute('aria-selected') !== String(on)) {
                row.setAttribute('tabindex', on ? '0' : '-1');
                row.setAttribute('aria-selected', String(on));
            }
        }
        if (target) {
            current = keyOf(target);
        }
    }

    function focusRow(target: HTMLElement): void {
        setStop(visibleTreeRows(container), target);
        target.focus();
        target.scrollIntoView?.({ block: 'nearest' });
    }

    function sync(): void {
        const rows = visibleTreeRows(container);
        setStop(rows, rows[rovingIndex(rows.map(keyOf), current)]);
    }

    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
            return;
        }
        const target = event.target as HTMLElement;
        if (target.closest('input, textarea, button, select')) {
            return; // a field or a row action keeps its own keys
        }
        const row = target.closest<HTMLElement>('[role="treeitem"]');
        if (!row || !container.contains(row)) {
            return;
        }
        const rows = visibleTreeRows(container);
        const action = treeKeyAction(event.key, rows.map(treeKeyRow), rows.indexOf(row));
        if (!action) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const subject = rows[action.index];
        if (!subject) {
            return;
        }
        if (action.kind === 'focus') {
            focusRow(subject);
        } else {
            options.setExpanded?.(subject, action.kind === 'expand');
        }
    };
    // A click or Tab onto a row makes it the tab stop.
    const onFocusIn = (event: FocusEvent): void => {
        const row = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
        if (row && row === event.target && container.contains(row) && row.getAttribute('tabindex') !== '0') {
            setStop(visibleTreeRows(container), row);
        }
    };
    container.addEventListener('keydown', onKeyDown);
    container.addEventListener('focusin', onFocusIn);

    return {
        render(draw) {
            const active = document.activeElement;
            const hadFocus = active instanceof HTMLElement && container.contains(active) && active.getAttribute('role') === 'treeitem';
            draw();
            sync();
            if (hadFocus && !container.contains(document.activeElement)) {
                container.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus();
            }
        },
        sync,
        dispose() {
            container.removeEventListener('keydown', onKeyDown);
            container.removeEventListener('focusin', onFocusIn);
        },
    };
}
