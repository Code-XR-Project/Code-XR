/**
 * #535 (O32): the accessibility checks of the smoke run. The page only
 * describes what it shows (`A11ySnapshot`, plain data gathered by a script in
 * the renderer); this module decides what is wrong with it, so the rules are
 * unit-tested without a DOM.
 *
 * Three rules, all of which a keyboard or screen-reader user runs into:
 * - an interactive element (a button, a tab, a tree item, an option, a menu
 *   item, a form field) needs an accessible name: aria-label,
 *   aria-labelledby, its text, a title or a <label>;
 * - an id appears once in the page (aria-labelledby, aria-controls and
 *   <label for> point at the first one only);
 * - a tab list or a tree has one Tab stop (roving tabindex): more than one
 *   tabindex=0 makes Tab walk every tab or row.
 */

/** One rendered interactive element, as the page describes it. */
export interface A11yElement {
    /** Lower-case tag name (`button`, `input`, `div`...). */
    readonly tag: string;
    readonly role?: string | null | undefined;
    /** `type` of an input (`text`, `checkbox`, `button`...). */
    readonly type?: string | null | undefined;
    readonly ariaLabel?: string | null | undefined;
    /** The text of the elements aria-labelledby names, joined. */
    readonly labelledByText?: string | null | undefined;
    /** Its text content (with the alt text of images inside). */
    readonly text?: string | null | undefined;
    readonly title?: string | null | undefined;
    /** The text of its <label> elements (`for` or wrapping). */
    readonly labelText?: string | null | undefined;
    /** The value of an input button (`type=submit` and the like), which names it. */
    readonly value?: string | null | undefined;
    /** Where it is, for the failure message (a test id, an id or a class). */
    readonly where?: string | undefined;
}

/** One rendered tab list or tree and the Tab stops of its items. */
export interface A11yGroup {
    /** `tablist` or `tree`. */
    readonly role: string;
    readonly where?: string | undefined;
    /** Per rendered, enabled item (tab or tree item): its tabIndex. */
    readonly itemTabIndexes: readonly number[];
}

export interface A11ySnapshot {
    readonly elements: readonly A11yElement[];
    /** Every id in the page (outside third-party widgets), in document order, repeats included. */
    readonly ids: readonly string[];
    readonly groups: readonly A11yGroup[];
}

/** The roles and tags the name rule applies to. */
export const INTERACTIVE_ROLES: readonly string[] = ['tab', 'treeitem', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio'];
export const INTERACTIVE_TAGS: readonly string[] = ['button', 'input', 'textarea', 'select'];
/** The CSS selector the page collects with (kept beside the rules it serves). */
export const INTERACTIVE_SELECTOR = [...INTERACTIVE_TAGS, ...INTERACTIVE_ROLES.map((role) => `[role="${role}"]`)].join(', ');

const BUTTON_INPUTS = new Set(['button', 'submit', 'reset', 'image']);

const filled = (value: string | null | undefined): boolean => typeof value === 'string' && value.trim() !== '';

export function isInteractive(element: A11yElement): boolean {
    if (element.tag === 'input' && element.type === 'hidden') {
        return false;
    }
    return INTERACTIVE_TAGS.includes(element.tag) || INTERACTIVE_ROLES.includes(element.role ?? '');
}

/**
 * Whether the element has an accessible name. A form field is not named by
 * its content (a select's options, a textarea's text), only by a label; an
 * input button is also named by its value.
 */
export function hasAccessibleName(element: A11yElement): boolean {
    if (filled(element.ariaLabel) || filled(element.labelledByText) || filled(element.title) || filled(element.labelText)) {
        return true;
    }
    const field = (element.tag === 'input' && !BUTTON_INPUTS.has(element.type ?? 'text')) || element.tag === 'select' || element.tag === 'textarea';
    if (field) {
        return false;
    }
    if (element.tag === 'input' && BUTTON_INPUTS.has(element.type ?? '') && filled(element.value)) {
        return true;
    }
    return filled(element.text);
}

function describe(element: A11yElement): string {
    const role = element.role ? `[role=${element.role}]` : '';
    const type = element.tag === 'input' && element.type ? `[type=${element.type}]` : '';
    return `${element.tag}${role}${type}${element.where ? ` (${element.where})` : ''}`;
}

/** The problems found, one message each; empty when the page passes. */
export function auditA11y(snapshot: A11ySnapshot): string[] {
    const failures: string[] = [];
    const unnamed = snapshot.elements.filter((element) => isInteractive(element) && !hasAccessibleName(element));
    if (unnamed.length > 0) {
        failures.push(`interactive elements without an accessible name: ${unnamed.map(describe).join(', ')}`);
    }
    const seen = new Map<string, number>();
    for (const id of snapshot.ids) {
        if (id !== '') {
            seen.set(id, (seen.get(id) ?? 0) + 1);
        }
    }
    const repeated = [...seen].filter(([, count]) => count > 1).map(([id, count]) => `${id} (x${count})`);
    if (repeated.length > 0) {
        failures.push(`duplicate ids: ${repeated.join(', ')}`);
    }
    for (const group of snapshot.groups) {
        const stops = group.itemTabIndexes.filter((index) => index === 0).length;
        if (stops > 1) {
            failures.push(`a ${group.role}${group.where ? ` (${group.where})` : ''} has ${stops} items with tabindex=0 (one Tab stop expected)`);
        }
    }
    return failures;
}
