import { turnSummaries, turnSummaryLine, type TurnSummaryLabels } from '@codexr/core/agent-transcript/turnSummary';
import type { TranscriptItem } from '../../shared/agentSession.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el, icon } from '../dom.ts';

/**
 * #952 (M12): the "Worked for 2m 14s · 12 steps · 3 files" header of each
 * finished agent turn, which folds the turn's steps (tool cards, thinking,
 * intermediate messages, approvals) and keeps its final message in view.
 * The summary is the shared core's (core/agent-transcript/turnSummary, also
 * written by the Markdown export); this module only draws the headers and
 * says which transcript items are folded. The transcript keeps its flat list
 * of item nodes: a folded item is only hidden, so the chat's node cache,
 * search and turn rail are untouched.
 *
 * A turn the person opened or folded keeps that choice; the others follow
 * the "Collapse finished turns" setting. The running turn has no header.
 */

const CHEVRON = 'M9 6l6 6-6 6';

export interface TurnLayout {
    /** The header to place right after the item at this index (a turn's user message). */
    readonly headers: ReadonlyMap<number, HTMLElement>;
    /** Indexes of the items folded away. */
    readonly folded: ReadonlySet<number>;
}

export interface TurnGroups {
    layout(items: readonly TranscriptItem[], root: string | null, collapseByDefault: boolean): TurnLayout;
}

export function summaryLabels(): TurnSummaryLabels {
    return {
        workedFor: t('turnSummary.workedFor', { duration: '{duration}' }),
        stepOne: t('turnSummary.stepOne'),
        stepMany: t('turnSummary.stepMany', { count: '{count}' }),
        fileOne: t('turnSummary.fileOne'),
        fileMany: t('turnSummary.fileMany', { count: '{count}' }),
        units: { hours: t('turnSummary.hours'), minutes: t('turnSummary.minutes'), seconds: t('turnSummary.seconds') },
    };
}

/** `onToggle` runs after the person opens or folds a turn: the chat lays its transcript out again. */
export function createTurnGroups(onToggle: () => void): TurnGroups {
    /** The person's own choice per turn (its user item id): true = folded. */
    const choices = new Map<string, boolean>();
    const headers = new Map<string, { readonly button: HTMLButtonElement; readonly text: HTMLElement }>();

    function headerFor(id: string): { readonly button: HTMLButtonElement; readonly text: HTMLElement } {
        let header = headers.get(id);
        if (!header) {
            const text = el('span', { className: 'af-turn-header-text' });
            const button = el('button', { className: 'af-turn-header', attrs: { type: 'button', 'data-testid': 'af-turn-header' } }, [icon(CHEVRON, 'af-turn-header-chevron'), text]);
            button.addEventListener('click', () => {
                choices.set(id, button.getAttribute('aria-expanded') === 'true');
                onToggle();
            });
            header = { button, text };
            headers.set(id, header);
        }
        return header;
    }

    return {
        layout(items, root, collapseByDefault) {
            const placed = new Map<number, HTMLElement>();
            const folded = new Set<number>();
            const seen = new Set<string>();
            const labels = summaryLabels();
            for (const turn of turnSummaries(items, root)) {
                const user = items[turn.start];
                if (!turn.finished || !user || turn.collapsible.length === 0) {
                    continue;
                }
                seen.add(user.id);
                const isFolded = choices.get(user.id) ?? collapseByDefault;
                const { button, text } = headerFor(user.id);
                text.textContent = turnSummaryLine(turn, labels);
                button.setAttribute('aria-expanded', String(!isFolded));
                button.title = isFolded ? t('turnSummary.expand') : t('turnSummary.collapse');
                placed.set(turn.start, button);
                if (isFolded) {
                    for (const index of turn.collapsible) {
                        // A pending approval is never folded away.
                        const item = items[index];
                        if (!(item?.kind === 'permission' && item.outcome === undefined)) {
                            folded.add(index);
                        }
                    }
                }
            }
            for (const [id, header] of headers) {
                if (!seen.has(id)) {
                    header.button.remove();
                    headers.delete(id);
                }
            }
            return { headers: placed, folded };
        },
    };
}
