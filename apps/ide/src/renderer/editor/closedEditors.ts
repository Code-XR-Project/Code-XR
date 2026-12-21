/**
 * CI10 (#402): the closed editors, newest last, for Reopen Closed Editor
 * (Ctrl/Cmd+Shift+T). A tab id (a file path or a custom tab's id), the group
 * it was in and what the editor showed (its view state). Closing the same tab
 * again moves it to the top; a reopen skips tabs that are open meanwhile.
 * Pure, unit-tested in Node; the editor group feeds it and opens what it gives.
 */

export interface ClosedEditor<State = unknown> {
    readonly path: string;
    /** 0: the left group, 1: the right one (#168). */
    readonly group: number;
    readonly viewState: State | null;
}

export const MAX_CLOSED_EDITORS = 20;

export interface ClosedEditors<State = unknown> {
    /** Records closed tabs, in the order they closed. */
    push(...closed: readonly ClosedEditor<State>[]): void;
    /** The most recently closed tab that is not open now (`isOpen`), taken off the stack; null when none is left. */
    pop(isOpen: (entry: ClosedEditor<State>) => boolean): ClosedEditor<State> | null;
    /** A tab that no longer exists (renamed, deleted) or opened again by other means. */
    forget(path: string): void;
    /** A new folder: what the previous one closed means nothing there. */
    clear(): void;
    readonly size: number;
}

export function createClosedEditors<State = unknown>(limit = MAX_CLOSED_EDITORS): ClosedEditors<State> {
    let stack: ClosedEditor<State>[] = [];
    return {
        push(...closed) {
            for (const entry of closed) {
                stack = [...stack.filter((other) => other.path !== entry.path), entry];
            }
            if (stack.length > limit) {
                stack = stack.slice(stack.length - limit);
            }
        },
        pop(isOpen) {
            while (stack.length > 0) {
                const entry = stack.pop();
                if (entry && !isOpen(entry)) {
                    return entry;
                }
            }
            return null;
        },
        forget(path) {
            stack = stack.filter((entry) => entry.path !== path);
        },
        clear() {
            stack = [];
        },
        get size() {
            return stack.length;
        },
    };
}
