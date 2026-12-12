/**
 * Pure parts of the context menu (#167, #398): where a menu and its submenus
 * go, and what a key does. Kept free of the DOM so they are unit-tested;
 * `contextMenu.ts` draws the menus.
 */

/** An entry: a command, a submenu (#398), or a separator. Labels are plain text, never markup. */
export type ContextMenuItem =
    /** `checked` (#942): one choice of a group (a filter, a sort), drawn as a radio item with a check mark. */
    /** `hint`: a short muted note on the right, where a keybinding would be. `title` (#984): the entry's tooltip. */
    | { readonly label: string; readonly run: () => void; readonly enabled?: boolean; readonly keybinding?: string; readonly hint?: string; readonly title?: string; readonly testId?: string; readonly checked?: boolean }
    | { readonly label: string; readonly submenu: readonly ContextMenuItem[]; readonly enabled?: boolean; readonly testId?: string }
    | { readonly separator: true };

/** Room kept between a menu and the window's (or the scene view's) edge. */
export const MENU_MARGIN = 4;
/** A submenu overlaps its parent by this much, so the pointer crosses no gap. */
const SUBMENU_OVERLAP = 2;

export interface MenuSize {
    readonly width: number;
    readonly height: number;
}

/** The part of the window a menu may use: `rightInset` is the scene view's width (a native view drawn over the page). */
export interface MenuViewport {
    readonly width: number;
    readonly height: number;
    readonly rightInset: number;
}

export interface MenuAnchor {
    readonly left: number;
    readonly right: number;
    readonly top: number;
}

export interface MenuPosition {
    readonly left: number;
    readonly top: number;
}

function clamp(value: number, max: number): number {
    return Math.max(MENU_MARGIN, Math.min(value, max));
}

/** A top-level menu at the pointer (or the item it belongs to), kept inside the window and left of the scene view. */
export function menuPosition(x: number, y: number, size: MenuSize, viewport: MenuViewport): MenuPosition {
    const right = viewport.width - viewport.rightInset - MENU_MARGIN;
    return {
        left: clamp(x, right - size.width),
        top: clamp(y, viewport.height - size.height - MENU_MARGIN),
    };
}

/**
 * A submenu beside the item that opens it: to its right when it fits left of
 * the scene view, else to its left; level with the item, moved up when it
 * would leave the window's bottom.
 */
export function submenuPosition(anchor: MenuAnchor, size: MenuSize, viewport: MenuViewport): MenuPosition {
    const right = viewport.width - viewport.rightInset - MENU_MARGIN;
    const besideRight = anchor.right - SUBMENU_OVERLAP;
    const left = besideRight + size.width <= right ? besideRight : anchor.left + SUBMENU_OVERLAP - size.width;
    return {
        left: clamp(left, right - size.width),
        top: clamp(anchor.top - MENU_MARGIN, viewport.height - size.height - MENU_MARGIN),
    };
}

/** What a key does in a menu: move, open the focused item's submenu, close this level, or close every menu. */
export type MenuKeyAction = 'next' | 'previous' | 'first' | 'last' | 'open' | 'close' | 'close-all' | null;

/**
 * `inSubmenu`: the menu is a submenu (Left and Escape go back to its parent).
 * `onSubmenuItem`: the focused item opens a submenu (Right, Enter and Space open it).
 */
export function menuKeyAction(key: string, inSubmenu: boolean, onSubmenuItem: boolean): MenuKeyAction {
    switch (key) {
        case 'ArrowDown': return 'next';
        case 'ArrowUp': return 'previous';
        case 'Home': return 'first';
        case 'End': return 'last';
        case 'ArrowRight': return onSubmenuItem ? 'open' : null;
        case 'Enter':
        case ' ': return onSubmenuItem ? 'open' : null;
        case 'ArrowLeft': return inSubmenu ? 'close' : null;
        case 'Escape': return inSubmenu ? 'close' : 'close-all';
        case 'Tab': return 'close-all';
        default: return null;
    }
}
