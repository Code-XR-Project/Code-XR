import type { ChatAttachment } from '../../shared/agents.ts';
import { contextMentionSuggestions, metricsFileQuery, type ContextMentionKind } from '@codexr/core/agent-prompts/contextMentions';
import { sceneNoteLabel } from '@codexr/core/agent-prompts/sceneNotes';
import { pageElementLabel, pageElementPage } from '@codexr/core/agent-prompts/pageElements';
import { t } from '../../shared/i18n/i18n.ts';
import { el, icon } from '../dom.ts';

/**
 * The composer's attachments (A6): chips above the message box, filled by
 * typing `@` (project files, plus `@selection` for the editor's selection) or
 * by the paperclip button. Only paths travel to the main process, which reads
 * and checks the files itself.
 */

export interface AttachmentSources {
    /** Quick open's file list: git-ignored files are already left out. */
    listFiles(): Promise<readonly string[]>;
    /** The selection in the active editor, if any. */
    activeSelection(): ChatAttachment | null;
    onStatus(message: string): void;
    /** #522: also offer the analysis-aware mentions (`@hotspots`, `@problems`, `@diff`, `@terminal`, `@metrics:<file>`). */
    readonly contextMentions?: boolean;
    /** #528: the active editor's file (workspace path), for the prompt library's `{{file}}`. */
    activeFile?(): string | null;
    /** #522: the Problems panel as text (`formatProblems`), for `@problems` and `{{problems}}`. */
    problems?(): string;
    /** #522: the active terminal's recent output, for `@terminal`. */
    terminalOutput?(): string;
    /** #591: scene notes left the composer, removed with their chip or sent with the message (their scene markers go). */
    releaseSceneNotes?(ids: readonly string[]): void;
}

export interface AttachmentBar {
    readonly chips: HTMLElement;
    readonly popup: HTMLElement;
    readonly attachButton: HTMLButtonElement;
    items(): readonly ChatAttachment[];
    clear(): void;
    /** Puts back an attachment of a message that failed to send. */
    restore(item: ChatAttachment): void;
    /** Wires `@` autocomplete into the message box; returns true when it handled a key. */
    handleKey(event: KeyboardEvent): boolean;
}

const MAX_SUGGESTIONS = 8;
const SELECTION = '@selection';
const PAPERCLIP = 'M8 12l6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l7-7';

const METRICS_PREFIX = '@metrics:';

export function labelOf(item: ChatAttachment): string {
    switch (item.kind) {
        case 'file':
            return item.path;
        case 'selection':
            return `${item.path}:${item.startLine}-${item.endLine}`;
        case 'context':
            return item.context === 'metrics' ? `${METRICS_PREFIX}${item.path ?? ''}` : `@${item.context}`;
        case 'image':
            return item.name;
        case 'scene-note':
            return sceneNoteLabel(item.note);
        case 'page-element':
            return pageElementLabel(item.element);
    }
}

/** #591: the chip's tooltip: the label, then the note (or that it has none). */
function chipTitle(item: ChatAttachment): string {
    if (item.kind === 'page-element') {
        // #949: the page, the selector and the text the agent will get.
        const { element } = item;
        return [labelOf(item), pageElementPage(element.url), element.selector, element.text ? `"${element.text}"` : ''].filter(Boolean).join('\n');
    }
    if (item.kind !== 'scene-note') {
        return labelOf(item);
    }
    return `${labelOf(item)}\n${item.note.text || t('chat.sceneNote.noText')}`;
}

function sceneNoteIds(items: readonly ChatAttachment[]): string[] {
    return items.flatMap((item) => (item.kind === 'scene-note' ? [item.note.id] : []));
}

/** #522: a popup row's text: the special entries are described, files are their paths. */
function suggestionText(value: string): string {
    if (value === SELECTION) {
        return '@selection (the editor selection)';
    }
    if (value.startsWith(METRICS_PREFIX) && value.length > METRICS_PREFIX.length) {
        return t('chat.mention.metricsFile', { file: value.slice(METRICS_PREFIX.length) });
    }
    if (value.startsWith('@')) {
        const kind = value.slice(1).replace(/:$/, '') as ContextMentionKind;
        return t(`chat.mention.${kind}`);
    }
    return value;
}

/** #535: each bar's popup has ids of its own (several chats can be open at once). */
let attachmentBars = 0;

export function createAttachmentBar(input: HTMLTextAreaElement, sources: AttachmentSources): AttachmentBar {
    const popupId = `chat-mention-${++attachmentBars}`;
    let items: ChatAttachment[] = [];
    let files: readonly string[] | null = null;
    let suggestions: string[] = [];
    let selected = 0;
    let warned = false;

    const chips = el('div', { className: 'chat-chips', attrs: { 'aria-label': t('chat.attach.chips'), 'data-testid': 'agents-chips' } });
    const popup = el('ul', { className: 'chat-mention', attrs: { role: 'listbox', id: popupId, hidden: '', 'aria-label': t('chat.attach.popup') } });
    input.setAttribute('aria-controls', popupId);
    input.setAttribute('aria-autocomplete', 'list');

    const renderChips = (): void => {
        chips.hidden = items.length === 0;
        chips.replaceChildren(...items.map((item, index) => {
            const remove = el('button', { className: 'chat-chip-remove', text: '×', attrs: { type: 'button', 'aria-label': t('chat.attach.remove', { label: labelOf(item) }), title: t('chat.attach.remove', { label: labelOf(item) }) } });
            remove.addEventListener('click', () => {
                items = items.filter((_, other) => other !== index);
                renderChips();
                releaseNotes([item]);
                input.focus();
            });
            const thumbnail = item.kind === 'image' ? [el('img', { className: 'chat-chip-thumb', attrs: { src: item.thumbnail, alt: t('chat.image.alt', { name: item.name }) } })]
                // #949: a picked element shows its screenshot when the webview took one.
                : item.kind === 'page-element' && item.screenshot ? [el('img', { className: 'chat-chip-thumb', attrs: { src: item.screenshot.thumbnail, alt: t('preview.chip.screenshotAlt') } })] : [];
            // #591: a scene note shows its words after the node, cut by CSS; the tooltip has them whole.
            const noteText = item.kind === 'scene-note' && item.note.text ? [el('span', { className: 'chat-chip-note', text: item.note.text })] : [];
            const className = item.kind === 'image' || (item.kind === 'page-element' && item.screenshot) ? 'chat-chip is-image' : item.kind === 'scene-note' ? 'chat-chip is-scene-note' : 'chat-chip';
            const testId = item.kind === 'scene-note' ? { 'data-testid': 'agents-scene-note-chip' } : item.kind === 'page-element' ? { 'data-testid': 'agents-page-element-chip' } : {};
            return el('span', { className, attrs: { title: chipTitle(item), ...testId } }, [...thumbnail, el('span', { className: 'chat-chip-label', text: labelOf(item) }), ...noteText, remove]);
        }));
    };
    const releaseNotes = (gone: readonly ChatAttachment[]): void => {
        const ids = sceneNoteIds(gone);
        if (ids.length) {
            sources.releaseSceneNotes?.(ids);
        }
    };
    const add = (item: ChatAttachment): void => {
        // #591: a newer note on the same node replaces the chip of the older one.
        const replaced = item.kind === 'scene-note' ? items.filter((existing) => existing.kind === 'scene-note' && labelOf(existing) === labelOf(item)) : [];
        if (replaced.length) {
            items = items.filter((existing) => !replaced.includes(existing));
            releaseNotes(replaced.filter((existing) => existing.kind === 'scene-note' && item.kind === 'scene-note' && existing.note.id !== item.note.id));
        }
        if (!items.some((existing) => labelOf(existing) === labelOf(item))) {
            items = [...items, item];
            renderChips();
        }
    };
    const addSelection = (): void => {
        const selection = sources.activeSelection();
        if (selection) {
            add(selection);
        } else {
            sources.onStatus(t('chat.attach.noSelection'));
        }
    };

    /** The `@word` right before the cursor, if any. */
    const mentionAt = (): { start: number; query: string } | null => {
        const before = input.value.slice(0, input.selectionStart);
        const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
        return match ? { start: before.length - (match[1] ?? '').length - 1, query: match[1] ?? '' } : null;
    };
    const close = (): void => {
        popup.hidden = true;
        suggestions = [];
        input.removeAttribute('aria-activedescendant');
    };
    const renderPopup = (): void => {
        popup.replaceChildren(...suggestions.map((value, index) => {
            const row = el('li', { className: 'chat-mention-row', text: suggestionText(value), attrs: { role: 'option', id: `${popupId}-${index}`, 'aria-selected': String(index === selected) } });
            row.addEventListener('mousedown', (event) => {
                event.preventDefault();
                pick(index);
            });
            return row;
        }));
        popup.hidden = suggestions.length === 0;
        if (!popup.hidden) {
            input.setAttribute('aria-activedescendant', `${popupId}-${selected}`);
        }
    };
    const update = async (): Promise<void> => {
        const mention = mentionAt();
        if (!mention) {
            close();
            return;
        }
        if (files === null) {
            try {
                files = await sources.listFiles();
            } catch {
                // No folder open: only @selection can be offered; try again next time.
                if (!warned) {
                    warned = true;
                    sources.onStatus(t('chat.attach.noFolder'));
                }
            }
        }
        const metricsQuery = sources.contextMentions ? metricsFileQuery(mention.query) : null;
        const query = (metricsQuery ?? mention.query).toLowerCase();
        const matches = (files ?? []).filter((file) => file.toLowerCase().includes(query))
            .sort((a, b) => Number(!a.toLowerCase().split('/').pop()?.startsWith(query)) - Number(!b.toLowerCase().split('/').pop()?.startsWith(query)) || a.length - b.length);
        if (metricsQuery !== null) {
            // #522: `@metrics:` then the file, chosen from the same list.
            suggestions = matches.map((file) => `${METRICS_PREFIX}${file}`).slice(0, MAX_SUGGESTIONS);
        } else {
            const contexts = sources.contextMentions ? contextMentionSuggestions(query).map((kind) => (kind === 'metrics' ? METRICS_PREFIX : `@${kind}`)) : [];
            suggestions = [...(SELECTION.slice(1).startsWith(query) ? [SELECTION] : []), ...contexts, ...matches].slice(0, MAX_SUGGESTIONS);
        }
        selected = 0;
        renderPopup();
    };
    const pick = (index: number): void => {
        const value = suggestions[index];
        const mention = mentionAt();
        if (!value || !mention) {
            close();
            return;
        }
        const end = input.selectionStart;
        if (value === METRICS_PREFIX) {
            // #522: keeps `@metrics:` in the box and lists the files to choose from.
            input.value = `${input.value.slice(0, mention.start)}${METRICS_PREFIX}${input.value.slice(end)}`;
            const caret = mention.start + METRICS_PREFIX.length;
            input.setSelectionRange(caret, caret);
            input.focus();
            void update();
            return;
        }
        input.value = `${input.value.slice(0, mention.start)}${input.value.slice(end)}`;
        input.setSelectionRange(mention.start, mention.start);
        if (value === SELECTION) {
            addSelection();
        } else if (value.startsWith(METRICS_PREFIX)) {
            add({ kind: 'context', context: 'metrics', path: value.slice(METRICS_PREFIX.length) });
        } else if (value.startsWith('@')) {
            add({ kind: 'context', context: value.slice(1) as ContextMentionKind });
        } else {
            add({ kind: 'file', path: value });
        }
        close();
        input.focus();
    };

    input.addEventListener('input', () => void update());
    input.addEventListener('blur', close);

    const attachButton = el('button', { className: 'icon-button', attrs: { type: 'button', title: t('chat.attach.buttonTitle'), 'aria-label': t('chat.attach.button') } }, [icon(PAPERCLIP)]);
    attachButton.addEventListener('click', () => {
        if (sources.activeSelection()) {
            addSelection();
            return;
        }
        const at = input.selectionStart;
        const spacer = at > 0 && !/\s$/.test(input.value.slice(0, at)) ? ' ' : '';
        input.setRangeText(`${spacer}@`, at, input.selectionEnd, 'end');
        input.focus();
        void update();
    });

    renderChips();
    return {
        chips,
        popup,
        attachButton,
        items: () => items,
        restore: add,
        clear: () => {
            // Sent with the message (or the chat is reset): their scene markers go.
            releaseNotes(items);
            items = [];
            files = null;
            renderChips();
        },
        handleKey(event) {
            if (popup.hidden) {
                return false;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length;
                renderPopup();
            } else if (event.key === 'Enter' || event.key === 'Tab') {
                pick(selected);
            } else if (event.key === 'Escape') {
                close();
            } else {
                return false;
            }
            event.preventDefault();
            event.stopPropagation();
            return true;
        },
    };
}
