/**
 * Electron's application menu as the Rust core builds it (#487,
 * src-tauri/src/menu.rs). Pure, so it is unit-tested.
 *
 * The template `src/main/menu.ts` builds is unchanged: this turns it into
 * plain nodes the core can draw with `tauri::menu` (muda), and keeps the
 * click handlers here, by id. A click in the native menu comes back as
 * `menu.click {id}` and runs the handler with Electron's arguments.
 *
 * Roles are named, not run, here: the core draws the clipboard roles as the
 * OS's own items and acts on the window for the others (zoom, full screen,
 * reload, minimize). Quit and Close come back to the sidecar, because the
 * IDE's close handlers (unsaved editors) run here.
 *
 * Accelerators follow Electron: an item built with `registerAccelerator:
 * false` only shows its key in Electron, and the page handles the key. A
 * native menu cannot show a key without listening for it, and on Linux GTK
 * hears a menu key before the page does, so such an item is sent without
 * one: the page keeps the key, and the item shows none.
 */

/** The subset of Electron's MenuItemConstructorOptions the IDE's template uses. */
export interface MenuTemplateItem {
    readonly id?: string;
    readonly label?: string;
    readonly type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';
    readonly role?: string;
    readonly accelerator?: string;
    readonly registerAccelerator?: boolean;
    readonly enabled?: boolean;
    readonly visible?: boolean;
    readonly checked?: boolean;
    readonly submenu?: readonly MenuTemplateItem[] | unknown;
    readonly click?: (item: MenuTemplateItem, win: unknown, event: unknown) => void;
}

export type MenuNode =
    | { readonly type: 'separator' }
    | { readonly type: 'normal' | 'checkbox'; readonly id: string; readonly label: string; readonly accelerator: string | null; readonly enabled: boolean; readonly checked: boolean }
    | { readonly type: 'submenu'; readonly label: string; readonly enabled: boolean; readonly role: string | null; readonly items: readonly MenuNode[] }
    | { readonly type: 'role'; readonly role: string; readonly label: string | null; readonly accelerator: string | null; readonly enabled: boolean };

/** Roles that open a whole submenu of their own (macOS's application and Window menus). */
const SUBMENU_ROLES = new Set(['appMenu', 'windowMenu', 'fileMenu', 'editMenu', 'viewMenu']);

/** Electron draws `&` as a mnemonic marker; the IDE writes none, so labels are passed as they are. */
function labelOf(item: MenuTemplateItem): string {
    return typeof item.label === 'string' ? item.label : '';
}

/**
 * The nodes of a template. `register` keeps the item's click (and the item,
 * for a checkbox's state) under the id it returns.
 */
export function menuNodes(template: readonly MenuTemplateItem[], register: (item: MenuTemplateItem) => string): MenuNode[] {
    const nodes: MenuNode[] = [];
    for (const item of template) {
        if (item.visible === false) {
            continue;
        }
        const enabled = item.enabled !== false;
        const submenu = Array.isArray(item.submenu) ? (item.submenu as MenuTemplateItem[]) : null;
        if (item.type === 'separator') {
            nodes.push({ type: 'separator' });
        } else if (submenu) {
            nodes.push({ type: 'submenu', label: labelOf(item), enabled, role: item.role ?? null, items: menuNodes(submenu, register) });
        } else if (item.role) {
            const accelerator = item.registerAccelerator === false ? null : item.accelerator ?? null;
            nodes.push(SUBMENU_ROLES.has(item.role)
                ? { type: 'submenu', label: labelOf(item), enabled, role: item.role, items: [] }
                : { type: 'role', role: item.role, label: item.label ?? null, accelerator, enabled });
        } else {
            const accelerator = item.registerAccelerator === false ? null : item.accelerator ?? null;
            nodes.push({ type: item.type === 'checkbox' ? 'checkbox' : 'normal', id: register(item), label: labelOf(item), accelerator, enabled, checked: item.checked === true });
        }
    }
    return nodes;
}

/** Electron's about panel options (app.setAboutPanelOptions), as the core's About item takes them. */
export interface AboutPanel {
    readonly name: string | null;
    readonly version: string | null;
    readonly copyright: string | null;
    readonly credits: string | null;
    readonly authors: readonly string[];
    readonly website: string | null;
}

export function aboutPanel(options: Readonly<Record<string, unknown>>, name: string, version: string): AboutPanel {
    const text = (key: string): string | null => (typeof options[key] === 'string' ? (options[key] as string) : null);
    return {
        name: text('applicationName') ?? name,
        version: text('applicationVersion') ?? version,
        copyright: text('copyright'),
        credits: text('credits'),
        authors: Array.isArray(options['authors']) ? options['authors'].filter((entry): entry is string => typeof entry === 'string') : [],
        website: text('website'),
    };
}
