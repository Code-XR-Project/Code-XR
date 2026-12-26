import type { AskFileLang, AskFileFact, AskFileRequest, AskFileResult } from '../shared/askFile.ts';
import { MAX_ASK_QUESTION_CHARS } from '../shared/askFile.ts';
import { t } from '../shared/i18n/i18n.ts';
import { el } from './dom.ts';
import type { CustomEditorInput, CustomEditorView } from './editor/customEditor.ts';
import { ASK_FILE_AI_KEY, AskFileConversation, askFileTabId, type AskFileEntry } from './askFileModel.ts';
import { errorText } from '../shared/errorText.ts';

/**
 * #1005: the IDE's "Ask" tab ("talk to the buildings", epic #994): one
 * file's conversation. The answer comes from main (the shared core's
 * `askBuilding`, the same as the XR scene's speech bubble and VS Code's
 * command); this tab shows each answer with the facts it cites, offers the
 * next questions, takes typed ones, and keeps its own "Use my AI" consent
 * (off until the person turns it on).
 */

/** A speech-bubble line glyph on the 24-unit grid. */
export const ASK_FILE_TAB_ICON = 'M4 5h16v11H9l-4 4v-4H4zM8 9h8M8 12h5';

export interface AskFileViewDeps {
    ask(path: string, request: AskFileRequest): Promise<AskFileResult>;
    lang(): AskFileLang;
    /** The tab's AI consent, remembered between tabs (localStorage). */
    aiAllowed(): boolean;
    setAiAllowed(allowed: boolean): void;
    onStatus(message: string): void;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1) || path;

function factList(facts: readonly AskFileFact[]): HTMLElement {
    return el('ul', { className: 'ask-file-facts' }, facts.map((fact) => el('li', {}, [
        el('span', { className: 'ask-file-fact-id', text: fact.id }),
        document.createTextNode(` ${fact.text}`),
    ])));
}

function entryElement(entry: AskFileEntry): HTMLElement {
    const children: Node[] = [el('p', { className: 'ask-file-question', text: entry.question })];
    const result = entry.result;
    if (!result) {
        children.push(el('p', { className: 'ask-file-answer is-pending', text: t('askFile.thinking') }));
    } else if (!result.ok) {
        children.push(el('p', { className: 'ask-file-answer is-error', text: result.detail }));
    } else {
        children.push(
            el('p', { className: 'ask-file-answer', text: result.answer }),
            el('p', { className: 'ask-file-source', text: result.sourceLine }),
        );
        if (result.cited.length > 0) {
            children.push(el('details', { className: 'ask-file-details', attrs: { open: '' } }, [el('summary', { text: t('askFile.basedOn') }), factList(result.cited)]));
        }
        if (result.otherFacts.length > 0) {
            children.push(el('details', { className: 'ask-file-details' }, [el('summary', { text: t('askFile.everything') }), factList(result.otherFacts)]));
        }
        if (result.missing.length > 0) {
            children.push(el('p', { className: 'ask-file-source', text: t('askFile.notAvailable', { list: result.missing.join('; ') }) }));
        }
    }
    return el('article', { className: 'ask-file-entry', attrs: { 'data-testid': 'ask-file-entry' } }, children);
}

/** The "Ask" tab of a workspace file. */
export function askFileInput(path: string, deps: AskFileViewDeps): CustomEditorInput {
    const name = nameOf(path);
    return {
        id: askFileTabId(path),
        title: t('askFile.tabTitle', { name }),
        iconPath: ASK_FILE_TAB_ICON,
        create(): CustomEditorView {
            const conversation = new AskFileConversation();
            const log = el('div', { className: 'ask-file-log', attrs: { role: 'log', 'aria-live': 'polite', 'data-testid': 'ask-file-log' } });
            const chips = el('div', { className: 'ask-file-chips', attrs: { role: 'group', 'aria-label': t('askFile.suggestions') } });
            const input = el('input', { className: 'ui-input ask-file-input', attrs: { type: 'text', maxlength: String(MAX_ASK_QUESTION_CHARS), placeholder: t('askFile.placeholder', { name }), 'aria-label': t('askFile.placeholder', { name }), 'data-testid': 'ask-file-input' } });
            const submit = el('button', { className: 'ui-button is-primary', text: t('askFile.ask'), attrs: { type: 'submit', 'data-testid': 'ask-file-submit' } });
            const ai = el('input', { className: 'ui-switch', attrs: { type: 'checkbox', role: 'switch', 'data-testid': 'ask-file-ai' } });
            ai.checked = deps.aiAllowed();
            const aiLabel = el('label', { className: 'ask-file-ai', attrs: { title: t('askFile.useAiDetail') } }, [ai, document.createTextNode(` ${t('askFile.useAi')}`)]);
            const form = el('form', { className: 'ask-file-form' }, [input, submit, aiLabel]);
            const element = el('section', { className: 'ask-file-view', attrs: { 'data-testid': 'ask-file-view', 'aria-label': t('askFile.tabTitle', { name }) } }, [
                el('header', { className: 'ask-file-header' }, [
                    el('h2', { className: 'ask-file-title', text: t('askFile.heading', { name }) }),
                    el('p', { className: 'ask-file-path', text: path }),
                    el('p', { className: 'ask-file-intro', text: t('askFile.intro') }),
                ]),
                log,
                chips,
                form,
            ]);

            function render(): void {
                log.replaceChildren(...conversation.entries().map(entryElement));
                const busy = conversation.pending();
                chips.replaceChildren(...conversation.suggestions(deps.lang()).map((question) => {
                    const chip = el('button', { className: 'ui-button is-sm ask-file-chip', text: question, attrs: { type: 'button', 'data-testid': 'ask-file-chip' } });
                    chip.disabled = busy;
                    chip.addEventListener('click', () => void ask(question));
                    return chip;
                }));
                submit.disabled = busy;
                log.lastElementChild?.scrollIntoView({ block: 'nearest' });
            }

            async function ask(raw: string): Promise<void> {
                const question = raw.trim().slice(0, MAX_ASK_QUESTION_CHARS);
                if (!question || conversation.pending()) {
                    return;
                }
                const turns = conversation.turns();
                const index = conversation.ask(question);
                input.value = '';
                render();
                let result: AskFileResult;
                try {
                    result = await deps.ask(path, { question, lang: deps.lang(), ai: ai.checked, turns });
                } catch (error) {
                    result = { ok: false, reason: 'failed', detail: t('askFile.failed', { message: errorText(error) }) };
                }
                conversation.answer(index, result);
                render();
            }

            form.addEventListener('submit', (event) => {
                event.preventDefault();
                void ask(input.value);
            });
            ai.addEventListener('change', () => deps.setAiAllowed(ai.checked));
            render();

            return {
                element,
                onShow: () => input.focus(),
                dispose: () => undefined,
            };
        },
    };
}

/** Reads and writes the tab's AI consent in localStorage (off unless the person stored 'on'). */
export const askFileAiStore = {
    get: (): boolean => {
        try { return localStorage.getItem(ASK_FILE_AI_KEY) === 'on'; } catch { return false; }
    },
    set: (allowed: boolean): void => {
        try { localStorage.setItem(ASK_FILE_AI_KEY, allowed ? 'on' : 'off'); } catch { /* not remembered */ }
    },
};
