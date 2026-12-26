import { queuedPreview, type QueuedMessage } from '@codexr/core/agent-prompts/messageQueue';
import { t } from '../../shared/i18n/i18n.ts';
import { el, icon } from '../dom.ts';
import { syncChildren } from '../syncChildren.ts';

/**
 * #943 (M2): the messages queued while the agent works, as cards above the
 * composer. Each says what it waits for and offers Send now, Edit (in place,
 * it keeps its position) and Remove. The rules (order, what Send now does
 * with the rest) are core/agent-prompts/messageQueue; this only draws them.
 */

export interface QueueCardsDeps<P> {
    sendNow(message: QueuedMessage<P>): void;
    edit(id: string, text: string): void;
    remove(id: string): void;
    /** After an edit or a removal the focus goes back to the composer. */
    focusComposer(): void;
}

export interface QueueCards<P> {
    readonly element: HTMLElement;
    /** Draws `queue`; a card being edited keeps its field. `steering`: Send now goes into the running turn. */
    update(queue: readonly QueuedMessage<P>[], steering: boolean): void;
}

const ICONS = {
    now: 'M5 12h11M12 6l6 6-6 6M20 5v14',
    edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
    remove: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
} as const;

export function createQueueCards<P>(deps: QueueCardsDeps<P>): QueueCards<P> {
    const element = el('ol', { className: 'af-queue', attrs: { hidden: '', 'aria-label': t('queue.label'), 'data-testid': 'af-queue' } });
    let editing: string | null = null;
    /** The card of the message being edited: it stays while the others change, with what was typed in it. */
    let editor: HTMLElement | null = null;
    let drawnKey = '';
    let last: { queue: readonly QueuedMessage<P>[]; steering: boolean } = { queue: [], steering: false };

    function card(message: QueuedMessage<P>, steering: boolean): HTMLElement {
        const waits = el('span', { className: 'af-queued-state muted', attrs: { 'data-testid': 'af-queued-state' }, text: message.now ? t('queue.waitsStop') : t('queue.waitsTurn') });
        const head = el('div', { className: 'af-queued-head' }, [el('span', { className: 'ui-dot is-busy', attrs: { 'aria-hidden': 'true' } }), waits]);
        if (editing === message.id) {
            if (editor) {
                return editor;
            }
            const field = el('textarea', { className: 'af-queued-field', attrs: { rows: '2', 'aria-label': t('queue.editLabel'), 'data-testid': 'af-queued-field' } });
            field.value = message.text;
            const save = el('button', { className: 'ui-button is-primary is-sm', text: t('queue.save'), attrs: { type: 'button', 'data-testid': 'af-queued-save' } });
            const cancel = el('button', { className: 'ui-button is-sm', text: t('queue.cancel'), attrs: { type: 'button' } });
            const finish = (text: string | null): void => {
                editing = null;
                if (text !== null) {
                    deps.edit(message.id, text);
                } else {
                    update(last.queue, last.steering);
                }
                deps.focusComposer();
            };
            save.addEventListener('click', () => finish(field.value));
            cancel.addEventListener('click', () => finish(null));
            field.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.isComposing) {
                    event.preventDefault();
                    finish(field.value);
                } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    finish(null);
                }
            });
            requestAnimationFrame(() => {
                field.focus();
                field.setSelectionRange(field.value.length, field.value.length);
            });
            editor = el('li', { className: 'af-queued is-editing', attrs: { 'data-testid': 'af-queued', 'data-id': message.id } }, [head, field, el('div', { className: 'af-queued-actions' }, [save, cancel])]);
            return editor;
        }
        const sendNow = el('button', { className: 'ui-button is-sm', attrs: { type: 'button', title: steering ? t('queue.sendNowSteerTitle') : t('queue.sendNowTitle'), 'data-testid': 'af-queued-send-now' } }, [icon(ICONS.now), el('span', { text: t('queue.sendNow') })]);
        sendNow.disabled = message.now === true;
        const edit = el('button', { className: 'ui-button is-ghost is-sm is-icon', attrs: { type: 'button', 'aria-label': t('queue.edit'), title: t('queue.edit'), 'data-testid': 'af-queued-edit' } }, [icon(ICONS.edit)]);
        const remove = el('button', { className: 'ui-button is-ghost is-sm is-icon', attrs: { type: 'button', 'aria-label': t('queue.remove'), title: t('queue.remove'), 'data-testid': 'af-queued-remove' } }, [icon(ICONS.remove)]);
        sendNow.addEventListener('click', () => deps.sendNow(message));
        edit.addEventListener('click', () => {
            editing = message.id;
            editor = null;
            update(last.queue, last.steering);
        });
        remove.addEventListener('click', () => {
            deps.remove(message.id);
            deps.focusComposer();
        });
        return el('li', { className: message.now ? 'af-queued is-now' : 'af-queued', attrs: { 'data-testid': 'af-queued', 'data-id': message.id } }, [
            head,
            el('p', { className: 'af-queued-text', text: queuedPreview(message.text), attrs: { title: message.text } }),
            el('div', { className: 'af-queued-actions' }, [sendNow, edit, remove]),
        ]);
    }

    function update(queue: readonly QueuedMessage<P>[], steering: boolean): void {
        last = { queue, steering };
        if (editing && !queue.some((message) => message.id === editing)) {
            editing = null;
        }
        const key = JSON.stringify([steering, editing, queue.map((message) => [message.id, message.text, message.now === true])]);
        if (key === drawnKey) {
            return;
        }
        drawnKey = key;
        element.hidden = queue.length === 0;
        syncChildren(element, queue.map((message) => card(message, steering)));
    }

    return { element, update };
}
