import type { AgentSessionState } from '../../shared/agentSession.ts';
import { t } from '../../shared/i18n/i18n.ts';
import type { MetricThresholds } from '../../shared/problems.ts';
import { closeIcon, el } from '../dom.ts';
import { suggestionChips, suggestionsKey, type SuggestionChipView } from './suggestionsModel.ts';

/**
 * #586 (D2): the row of suggested next prompts over the composer. A chip
 * puts its prompt in the composer and focuses it (`pick`); it never sends.
 * Hidden while a turn runs, and after the person dismisses the row (the
 * button or Esc) until the suggestions change.
 */
export interface SuggestionChips {
    readonly element: HTMLElement;
    update(state: AgentSessionState, thresholds: MetricThresholds | null): void;
    /** Esc in the composer: hides the row when it shows; false when there was nothing to hide. */
    dismissOnEscape(): boolean;
}

export function createSuggestionChips(pick: (text: string, files: readonly string[]) => void): SuggestionChips {
    const list = el('div', { className: 'af-suggestion-list' });
    const dismiss = el('button', { className: 'icon-button af-suggestions-dismiss', attrs: { type: 'button', 'aria-label': t('suggestions.dismiss'), title: t('suggestions.dismiss'), 'data-testid': 'af-suggestions-dismiss' } }, [closeIcon()]);
    const element = el('div', { className: 'af-suggestions', attrs: { role: 'group', 'aria-label': t('suggestions.label'), hidden: '', 'data-testid': 'af-suggestions' } }, [
        el('span', { className: 'af-suggestions-label muted', text: t('suggestions.label') }),
        list,
        dismiss,
    ]);
    let shownKey = '';
    let dismissedKey: string | null = null;

    function hide(): void {
        dismissedKey = shownKey;
        element.hidden = true;
    }

    dismiss.addEventListener('click', hide);
    element.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            hide();
        }
    });

    function chip(view: SuggestionChipView): HTMLButtonElement {
        const title = `${view.source === 'codexr' ? t('suggestions.codexrTitle') : t('suggestions.agentTitle')}\n\n${view.text}`;
        const button = el('button', { className: 'af-suggestion', attrs: { type: 'button', title, 'data-testid': 'af-suggestion', 'data-source': view.source } }, [
            ...(view.source === 'codexr' ? [el('span', { className: 'af-suggestion-tag', text: t('suggestions.codexrTag') })] : []),
            el('span', { className: 'af-suggestion-text', text: view.label }),
        ]);
        button.addEventListener('click', () => pick(view.text, view.files));
        return button;
    }

    return {
        element,
        update(state, thresholds) {
            const busy = state.status === 'running' || state.status === 'awaiting';
            const chips = busy ? [] : suggestionChips(state, thresholds);
            const key = suggestionsKey(chips);
            if (key !== shownKey) {
                shownKey = key;
                list.replaceChildren(...chips.map(chip));
            }
            element.hidden = chips.length === 0 || dismissedKey === key;
        },
        dismissOnEscape() {
            if (element.hidden) {
                return false;
            }
            hide();
            return true;
        },
    };
}
