import { el, icon } from './dom.ts';
import { menuKeyAction, menuPosition, submenuPosition, type ContextMenuItem, type MenuViewport } from './contextMenuModel.ts';

/**
 * A small context menu (#167, the editor tabs), drawn in the page: role
 * `menu`, arrow keys, Enter, Escape, and it closes on any click outside or
 * when the window loses focus. Items are plain text, never markup. It is kept
 * left of `rightInset` (the scene view is a native view drawn over the page).
 *
 * #398: an item may open a submenu (the "Code-XR: Analysis" entry): on hover,
 * or with Right, Enter or Space; Left or Escape goes back to its parent.
 */

export type { ContextMenuItem };

/** How long the pointer rests on an item before its submenu opens (or another one closes). */
const HOVER_DELAY_MS = 150;
const CHEVRON = 'M9 6l6 6-6 6';
const CHECK = 'M5 12.5l4.5 4.5L19 7.5';

let current: { close(): void } | null = null;

interface Level {
    readonly menu: HTMLElement;
    readonly buttons: HTMLButtonElement[];
    /** The open submenu of this level, and the item that opened it. */
    child: { readonly level: Level; readonly opener: HTMLButtonElement } | null;
}

export function showContextMenu(items: readonly ContextMenuItem[], x: number, y: number, options: { rightInset?: () => number; label?: string } = {}): void {
    current?.close();
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const viewport = (): MenuViewport => ({ width: window.innerWidth, height: window.innerHeight, rightInset: options.rightInset?.() ?? 0 });
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;

    const enabled = (level: Level): HTMLButtonElement[] => level.buttons.filter((button) => !button.disabled);
    const focusAt = (level: Level, index: number): void => {
        const list = enabled(level);
        list[((index % list.length) + list.length) % list.length]?.focus();
    };

    function closeChild(level: Level): void {
        if (!level.child) {
            return;
        }
        closeChild(level.child.level);
        level.child.level.menu.remove();
        level.child.opener.setAttribute('aria-expanded', 'false');
        level.child = null;
    }

    function openChild(level: Level, opener: HTMLButtonElement, submenu: readonly ContextMenuItem[], focusFirst: boolean): void {
        const open = level.child;
        if (open?.opener === opener) {
            if (focusFirst) {
                focusAt(open.level, 0);
            }
            return;
        }
        closeChild(level);
        const child = buildLevel(submenu, true, opener.textContent ?? '');
        level.child = { level: child, opener };
        opener.setAttribute('aria-expanded', 'true');
        document.body.append(child.menu);
        const anchor = opener.getBoundingClientRect();
        const size = child.menu.getBoundingClientRect();
        const at = submenuPosition({ left: level.menu.getBoundingClientRect().left, right: level.menu.getBoundingClientRect().right, top: anchor.top }, size, viewport());
        child.menu.style.left = `${at.left}px`;
        child.menu.style.top = `${at.top}px`;
        if (focusFirst) {
            focusAt(child, 0);
        }
    }

    function buildLevel(entries: readonly ContextMenuItem[], inSubmenu: boolean, label: string): Level {
        const menu = el('div', {
            className: 'context-menu',
            attrs: { role: 'menu', 'aria-label': label, 'data-testid': inSubmenu ? 'context-submenu' : 'context-menu' },
        });
        const level: Level = { menu, buttons: [], child: null };
        const parentOf = new Map<HTMLButtonElement, readonly ContextMenuItem[]>();
        for (const item of entries) {
            if ('separator' in item) {
                menu.append(el('div', { className: 'context-menu-separator', attrs: { role: 'separator' } }));
                continue;
            }
            const hasSubmenu = 'submenu' in item;
            const checked = !hasSubmenu && item.checked !== undefined ? item.checked : null;
            const button = el('button', {
                className: `context-menu-item${checked === null ? '' : ' is-radio'}`,
                attrs: {
                    type: 'button', role: checked === null ? 'menuitem' : 'menuitemradio', tabindex: '-1',
                    ...(checked === null ? {} : { 'aria-checked': String(checked) }),
                    ...(hasSubmenu ? { 'aria-haspopup': 'menu', 'aria-expanded': 'false' } : {}),
                    ...(item.testId ? { 'data-testid': item.testId } : {}),
                    ...(!hasSubmenu && item.title ? { title: item.title } : {}),
                },
            }, [
                ...(checked === null ? [] : [el('span', { className: 'context-menu-check', attrs: { 'aria-hidden': 'true' } }, checked ? [icon(CHECK)] : [])]),
                el('span', { className: 'context-menu-label', text: item.label }),
                hasSubmenu
                    ? el('span', { className: 'context-menu-key context-menu-chevron', attrs: { 'aria-hidden': 'true' } }, [icon(CHEVRON)])
                    : el('span', { className: item.hint && !item.keybinding ? 'context-menu-key context-menu-hint' : 'context-menu-key', text: item.keybinding ?? item.hint ?? '' }),
            ]);
            button.disabled = item.enabled === false;
            if (hasSubmenu) {
                parentOf.set(button, item.submenu);
                button.addEventListener('click', () => openChild(level, button, item.submenu, true));
            } else {
                button.addEventListener('click', () => {
                    closeAll(false);
                    item.run();
                });
            }
            // Resting on an item opens its submenu, or closes the sibling's one that was open.
            button.addEventListener('pointerenter', () => {
                clearTimeout(hoverTimer);
                if (button.disabled) {
                    return;
                }
                button.focus();
                hoverTimer = setTimeout(() => {
                    if (hasSubmenu) {
                        openChild(level, button, item.submenu, false);
                    } else {
                        closeChild(level);
                    }
                }, HOVER_DELAY_MS);
            });
            level.buttons.push(button);
            menu.append(button);
        }
        menu.addEventListener('keydown', (event) => {
            const list = enabled(level);
            const focused = document.activeElement as HTMLButtonElement;
            const index = list.indexOf(focused);
            const submenu = parentOf.get(focused);
            switch (menuKeyAction(event.key, inSubmenu, submenu !== undefined)) {
                case 'next': focusAt(level, index + 1); break;
                case 'previous': focusAt(level, index - 1); break;
                case 'first': focusAt(level, 0); break;
                case 'last': focusAt(level, list.length - 1); break;
                case 'open': if (submenu) { openChild(level, focused, submenu, true); } break;
                case 'close': closeLevel(level); break;
                case 'close-all': closeAll(); break;
                default: return;
            }
            event.preventDefault();
            event.stopPropagation();
        });
        return level;
    }

    /** Closes a submenu and gives the focus back to the item that opened it. */
    function closeLevel(level: Level): void {
        let parent: Level | null = root;
        while (parent && parent.child?.level !== level) {
            parent = parent.child?.level ?? null;
        }
        if (parent?.child) {
            const opener = parent.child.opener;
            closeChild(parent);
            opener.focus();
        }
    }

    const root = buildLevel(items, false, options.label ?? 'Context menu');
    document.body.append(root.menu);

    // Keep the menu inside the window and left of the scene view.
    const at = menuPosition(x, y, root.menu.getBoundingClientRect(), viewport());
    root.menu.style.left = `${at.left}px`;
    root.menu.style.top = `${at.top}px`;
    focusAt(root, 0);

    const contains = (node: Node): boolean => {
        for (let level: Level | null = root; level; level = level.child?.level ?? null) {
            if (level.menu.contains(node)) {
                return true;
            }
        }
        return false;
    };

    function closeAll(restoreFocus = true): void {
        if (current !== handle) {
            return;
        }
        current = null;
        clearTimeout(hoverTimer);
        closeChild(root);
        root.menu.remove();
        document.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('blur', onBlur);
        if (restoreFocus) {
            returnFocus?.focus();
        }
    }
    const onPointerDown = (event: PointerEvent): void => {
        if (!contains(event.target as Node)) {
            closeAll(false);
        }
    };
    const onBlur = (): void => closeAll(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur);
    const handle = { close: () => closeAll(false) };
    current = handle;
}
