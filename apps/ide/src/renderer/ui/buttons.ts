import { el, icon } from '../dom.ts';

/** An icon alone: `label` is its tooltip and its accessible name. */
export function iconButton(label: string, path: string, testId: string | null, run?: () => void): HTMLButtonElement {
    const attrs = { type: 'button', title: label, 'aria-label': label, ...(testId === null ? {} : { 'data-testid': testId }) };
    const button = el('button', { className: 'icon-button', attrs }, [icon(path)]);
    if (run) {
        button.addEventListener('click', run);
    }
    return button;
}

/** An icon button inside something that has a click of its own (a row, a header): a click on the button is not one on that. */
export function innerIconButton(label: string, path: string, testId: string | null, run: () => void): HTMLButtonElement {
    const button = iconButton(label, path, testId);
    button.addEventListener('click', (event) => {
        event.stopPropagation();
        run();
    });
    return button;
}

/** A `ui-button` with its text, and an icon before it; `className` is its variant (`is-primary is-sm`). */
export function uiButton(text: string, className: string, testId: string, iconPath?: string): HTMLButtonElement {
    return el('button', { className: `ui-button ${className}`, attrs: { type: 'button', 'data-testid': testId } }, [...(iconPath ? [icon(iconPath)] : []), el('span', { text })]);
}
