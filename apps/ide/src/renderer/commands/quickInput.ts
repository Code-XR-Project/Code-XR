import { el, fileIcon, icon } from '../dom.ts';
import { highlightRuns } from './fuzzy.ts';
import type { PaletteAction, PaletteEntry, PaletteView } from './paletteModel.ts';

/**
 * The quick-input box (#18): the command palette, go to line and, with #164,
 * quick open. One box at the top of the editor area, as in VS Code, so the
 * muscle memory carries over: type to filter, Up/Down to move, Enter to run,
 * Escape or a click outside to close, focus back where it was.
 *
 * It sits left of the XR scene column, which is a native view drawn over the
 * page and would otherwise hide it. Text goes in through `textContent` only.
 */

/** What a quick input lists for a given text, and what Enter does. */
export interface QuickInputProvider {
    view(value: string): PaletteView;
    accept(action: PaletteAction): void;
    /** The field's accessible name and placeholder. */
    readonly label?: string;
    /** #259: a placeholder other than the label (an extension's `placeHolder`). */
    readonly placeholder?: string;
    /** #259: the text is a secret (an extension's `password: true`): the field masks it. */
    readonly password?: boolean;
    /** The entry to start on when the box opens (#171: the theme in use), instead of the first. */
    readonly initialId?: string;
    /** The highlighted entry changed (#171: the theme picker previews it). */
    onActive?(id: string | undefined): void;
    /** The box closed: `accepted` when Enter or a click ran an entry, false for Escape or a click outside. */
    onClose?(accepted: boolean): void;
}

export interface QuickInput {
    /**
     * Opens the box with `value` (for example ">" for the commands). Without a
     * provider it shows the palette; the status bar's pickers (#166) pass their own.
     */
    open(value: string, provider?: QuickInputProvider): void;
    close(): void;
    readonly isOpen: () => boolean;
    /** Redraws with the same text (the data behind it arrived, e.g. the file list). */
    refresh(): void;
}

export interface QuickInputOptions extends QuickInputProvider {
    /** Width taken by the scene column on the right, in pixels. */
    rightInset(): number;
}

const MAX_ROWS = 400;
const SEARCH_ICON_PATH = 'M11 4.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM20 20l-4.4-4.4';

/**
 * #720: a keybinding as key caps: "Ctrl+K Ctrl+N" is two chords of two keys.
 * The whole binding stays one `kbd.quick-input-key` (its text reads as before).
 */
export function keybindingCaps(binding: string): HTMLElement {
    const chords = binding.split(' ').filter(Boolean).map((chord) => el('span', { className: 'quick-input-chord' },
        chord.split(/\+(?!$)/).map((key) => el('kbd', { className: 'ui-kbd', text: key }))));
    return el('kbd', { className: 'quick-input-key', attrs: { 'aria-label': binding } }, chords);
}

export function createQuickInput(host: HTMLElement, options: QuickInputOptions): QuickInput {
    const input = el('input', {
        className: 'quick-input-field',
        attrs: {
            type: 'text',
            role: 'combobox',
            'aria-label': 'Type the name of a command to run, or : and a line number',
            'aria-controls': 'quick-input-list',
            'aria-expanded': 'true',
            'aria-autocomplete': 'list',
            spellcheck: 'false',
            autocomplete: 'off',
            'data-testid': 'quick-input-field',
        },
    });
    const list = el('div', { className: 'quick-input-list', attrs: { id: 'quick-input-list', role: 'listbox', 'data-testid': 'quick-input-list' } });
    const empty = el('p', { className: 'quick-input-empty muted', attrs: { 'aria-live': 'polite' } });
    // #720: the field sits in a borderless head row with a search glyph, the list under a hairline.
    const head = el('div', { className: 'quick-input-head' }, [icon(SEARCH_ICON_PATH, 'quick-input-glyph'), input]);
    const box = el('div', { className: 'quick-input', attrs: { role: 'dialog', 'aria-label': 'Command palette', 'data-testid': 'quick-input' } }, [head, list, empty]);
    const layer = el('div', { className: 'quick-input-layer' }, [box]);
    layer.hidden = true;
    host.append(layer);

    let view: PaletteView | null = null;
    let provider: QuickInputProvider = options;
    const defaultLabel = 'Type the name of a command to run, or : and a line number';
    let active = 0;
    let returnFocus: HTMLElement | null = null;
    let pendingInitialId: string | undefined;

    function render(): void {
        view = provider.view(input.value);
        if (view.immediate) {
            const action = view.immediate;
            const accepting = provider;
            close(true);
            accepting.accept(action);
            return;
        }
        const initial = pendingInitialId === undefined ? -1 : view.entries.findIndex((entry) => entry.id === pendingInitialId);
        pendingInitialId = undefined;
        active = initial >= 0 ? initial : view.entries.findIndex((entry) => entry.runnable);
        if (active < 0) { active = 0; }
        const rows = view.entries.slice(0, MAX_ROWS).map((entry, index) => row(entry, index));
        list.replaceChildren(...rows);
        empty.textContent = view.entries.length === 0 ? view.empty : '';
        empty.hidden = view.entries.length > 0;
        markActive();
    }

    function row(entry: PaletteEntry, index: number): HTMLElement {
        const label = el('span', { className: 'quick-input-label' },
            highlightRuns(entry.label, entry.highlights).map((run) => (run.matched
                ? el('mark', { text: run.text })
                : document.createTextNode(run.text))));
        const children: Node[] = entry.fileIcon !== undefined ? [fileIcon(entry.fileIcon, 'file'), label] : [label];
        if (entry.description) {
            children.push(el('span', { className: 'quick-input-description muted', text: entry.description }));
        }
        const trailing: Node[] = [];
        if (entry.group) {
            trailing.push(el('span', { className: 'quick-input-group muted', text: entry.group }));
        }
        if (entry.keybinding) {
            trailing.push(keybindingCaps(entry.keybinding));
        }
        if (trailing.length > 0) {
            children.push(el('span', { className: 'quick-input-trailing' }, trailing));
        }
        const item = el('div', {
            className: entry.runnable ? 'quick-input-row' : 'quick-input-row is-hint',
            attrs: { role: 'option', id: `quick-input-row-${index}`, 'aria-selected': 'false', 'data-id': entry.id },
        }, children);
        if (entry.group && index > 0) {
            item.classList.add('has-separator');
        }
        item.addEventListener('mousemove', () => {
            if (active !== index) {
                active = index;
                markActive();
            }
        });
        item.addEventListener('mousedown', (event) => event.preventDefault()); // Keep the focus in the field.
        item.addEventListener('click', () => {
            active = index;
            acceptActive();
        });
        return item;
    }

    function markActive(): void {
        const rows = list.children;
        for (let index = 0; index < rows.length; index++) {
            const selected = index === active;
            rows[index]?.classList.toggle('is-active', selected);
            rows[index]?.setAttribute('aria-selected', String(selected));
        }
        const current = rows[active] as HTMLElement | undefined;
        if (current) {
            input.setAttribute('aria-activedescendant', current.id);
            current.scrollIntoView({ block: 'nearest' });
        } else {
            input.removeAttribute('aria-activedescendant');
        }
        provider.onActive?.(view?.entries[active]?.id);
    }

    function move(delta: number): void {
        const count = Math.min(view?.entries.length ?? 0, MAX_ROWS);
        if (count === 0) {
            return;
        }
        active = (active + delta + count) % count;
        markActive();
    }

    function acceptActive(): void {
        const entry = view?.entries[active];
        if (!view || !entry) {
            return;
        }
        const action = view.action(entry);
        const accepting = provider;
        if (action.kind === 'none') {
            // A hint row puts its prefix in the field.
            if (entry.fill !== undefined) {
                input.value = entry.fill;
                render();
            }
            return;
        }
        close(true);
        accepting.accept(action);
    }

    input.addEventListener('input', render);
    input.addEventListener('keydown', (event) => {
        switch (event.key) {
            case 'ArrowDown': move(1); break;
            case 'ArrowUp': move(-1); break;
            case 'PageDown': move(10); break;
            case 'PageUp': move(-10); break;
            case 'Enter': acceptActive(); break;
            case 'Escape': close(); break;
            default: return;
        }
        event.preventDefault();
        event.stopPropagation();
    });
    input.addEventListener('blur', () => {
        // A click outside the box closes it, as in VS Code.
        setTimeout(() => {
            if (!layer.hidden && document.activeElement !== input) {
                close();
            }
        }, 0);
    });

    function open(value: string, customProvider?: QuickInputProvider): void {
        if (!layer.hidden) {
            provider.onClose?.(false);
        }
        provider = customProvider ?? options;
        pendingInitialId = provider.initialId;
        const label = provider.label ?? defaultLabel;
        input.setAttribute('aria-label', label);
        input.placeholder = provider.placeholder ?? provider.label ?? '';
        input.type = provider.password ? 'password' : 'text';
        if (layer.hidden) {
            const focused = document.activeElement;
            returnFocus = focused instanceof HTMLElement && focused !== document.body ? focused : null;
        }
        layer.style.right = `${Math.max(0, options.rightInset())}px`;
        layer.hidden = false;
        input.value = value;
        render();
        input.focus();
        input.setSelectionRange(value.length, value.length);
    }

    function close(accepted = false): void {
        if (layer.hidden) {
            return;
        }
        layer.hidden = true;
        provider.onClose?.(accepted);
        list.replaceChildren();
        view = null;
        const target = returnFocus;
        returnFocus = null;
        if (target?.isConnected) {
            target.focus();
        }
    }

    function refresh(): void {
        if (layer.hidden) {
            return;
        }
        const selected = view?.entries[active]?.id;
        render();
        // Keep the row the person was on, if it is still listed.
        const index = view?.entries.findIndex((entry) => entry.id === selected) ?? -1;
        if (index >= 0) {
            active = index;
            markActive();
        }
    }

    return { open, close: () => close(false), isOpen: () => !layer.hidden, refresh };
}
