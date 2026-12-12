import { el, icon } from '../dom.ts';

/**
 * #709 / #710: small building blocks of the MCP panel, on the shared
 * controls of #705 (controls.css): buttons, switches, badges, status dots
 * and monogram tiles. No copy here: callers pass translated text.
 */

export const ICON = {
    plus: 'M12 5v14M5 12h14',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    chevron: 'M9 6l6 6-6 6',
    back: 'M15 6l-6 6 6 6',
    search: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM20 20l-4.5-4.5',
    external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
    importJson: 'M12 4v11M7 10l5 5 5-5M5 20h14',
    plug: 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5',
    close: 'M6 6l12 12M18 6L6 18',
    refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6',
    copy: 'M9 9h10v10H9zM5 15V5h10',
    key: 'M14 10a4 4 0 1 0-4 4M10 14l-6 6M7 17l2 2',
} as const;

export function svg(path: string): SVGSVGElement {
    return icon(path, path === ICON.more ? 'mcp-icon mcp-icon-more' : 'mcp-icon');
}

export type ButtonKind = 'default' | 'primary' | 'ghost' | 'danger';

export function button(label: string, options: { kind?: ButtonKind; small?: boolean; icon?: string; iconOnly?: boolean; action?: string; title?: string } = {}): HTMLButtonElement {
    const classes = ['ui-button'];
    if (options.kind && options.kind !== 'default') {
        classes.push(`is-${options.kind}`);
    }
    if (options.small) {
        classes.push('is-sm');
    }
    if (options.iconOnly) {
        classes.push('is-icon');
    }
    const attrs: Record<string, string> = { type: 'button' };
    if (options.action) {
        attrs['data-action'] = options.action;
    }
    if (options.iconOnly) {
        attrs['aria-label'] = label;
        attrs['title'] = options.title ?? label;
    } else if (options.title) {
        attrs['title'] = options.title;
    }
    const children: Node[] = [];
    if (options.icon) {
        children.push(svg(options.icon));
    }
    if (!options.iconOnly) {
        children.push(el('span', { text: label }));
    }
    return el('button', { className: classes.join(' '), attrs }, children);
}

/** A switch: a checkbox with role=switch, labelled for screen readers. */
export function switchInput(label: string, checked: boolean, testId?: string): HTMLInputElement {
    const input = el('input', { className: 'ui-switch', attrs: { type: 'checkbox', role: 'switch', 'aria-label': label, title: label, ...(testId ? { 'data-testid': testId } : {}) } });
    input.checked = checked;
    return input;
}

export function badge(text: string, tone?: 'ok' | 'warn' | 'crit' | 'accent'): HTMLElement {
    return el('span', { className: `ui-badge${tone ? ` is-${tone}` : ''}`, text });
}

/** A status: small dot plus its word, never the colour alone. */
export function status(tone: 'ok' | 'busy' | 'idle' | 'crit' | 'warn', word: string): HTMLElement {
    return el('span', { className: 'mcp-status', attrs: { 'data-tone': tone } }, [
        el('span', { className: `ui-dot is-${tone}`, attrs: { 'aria-hidden': 'true' } }),
        el('span', { text: word }),
    ]);
}

/** The monogram tile that stands in for a logo (no images, no network). */
export function tile(monogram: string, large = false): HTMLElement {
    return el('span', { className: `mcp-tile${large ? ' is-large' : ''}`, text: monogram, attrs: { 'aria-hidden': 'true' } });
}

export function field(id: string, label: string, control: HTMLElement, hint?: string, extra?: HTMLElement): HTMLElement {
    return el('div', { className: 'ui-field mcp-field' }, [
        el('div', { className: 'mcp-field-label' }, [el('label', { text: label, attrs: { for: id } }), ...(extra ? [extra] : [])]),
        control,
        ...(hint ? [el('p', { className: 'ui-field-hint', text: hint })] : []),
    ]);
}

export function input(id: string, options: { type?: string; value?: string; placeholder?: string; mono?: boolean; testId?: string; label?: string } = {}): HTMLInputElement {
    const attrs: Record<string, string> = { id, type: options.type ?? 'text', autocomplete: 'off', spellcheck: 'false' };
    if (options.placeholder) {
        attrs['placeholder'] = options.placeholder;
    }
    if (options.testId) {
        attrs['data-testid'] = options.testId;
    }
    if (options.label) {
        attrs['aria-label'] = options.label;
    }
    const node = el('input', { className: `ui-input${options.mono ? ' is-mono' : ''}`, attrs });
    node.value = options.value ?? '';
    return node;
}

export const errorText = (failure: unknown): string => (failure instanceof Error ? failure.message : String(failure)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').replace(/^Error: /, '');

/**
 * #856: an error under one field, tied to it for screen readers
 * (aria-invalid + aria-describedby), instead of one line at the foot of the form.
 */
export function markInvalid(control: HTMLInputElement, message: string): void {
    const errorId = `${control.id}-error`;
    let node = control.ownerDocument.getElementById(errorId);
    if (!node) {
        node = el('p', { className: 'mcp-field-error', attrs: { id: errorId } });
        control.insertAdjacentElement('afterend', node);
    }
    node.textContent = message;
    control.setAttribute('aria-invalid', 'true');
    control.setAttribute('aria-describedby', errorId);
}

export function clearInvalid(control: HTMLInputElement): void {
    control.ownerDocument.getElementById(`${control.id}-error`)?.remove();
    control.removeAttribute('aria-invalid');
    control.removeAttribute('aria-describedby');
}
