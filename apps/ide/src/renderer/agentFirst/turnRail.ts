import type { TranscriptItem } from '../../shared/agentSession.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import { MIN_RAIL_TURNS, marksSignature, nextMarkIndex, turnMarks, type TurnMark } from './turnRailModel.ts';

/**
 * #589 (D5): the turn navigator rail, a slim column beside the transcript
 * with one mark per turn the person started. Each mark's shape follows the
 * tone of the turn's metric delta (worse, better, neutral, not measured) and
 * its aria-label and tooltip say it in words. A click scrolls the transcript
 * to the turn's message and focuses it; the arrow keys (and Home/End) move
 * between marks, with one tab stop for the whole rail. Hidden with fewer than
 * two turns, and in a very narrow chat column (CSS container query).
 */

export interface TurnRailDeps {
    /** The rendered node of the user message with this id, if it is drawn. */
    nodeFor(itemId: string): HTMLElement | null;
}

export interface TurnRail {
    readonly element: HTMLElement;
    update(items: readonly TranscriptItem[]): void;
}

export function createTurnRail(deps: TurnRailDeps): TurnRail {
    const list = el('ol', { className: 'af-turn-rail-list' });
    const element = el('nav', { className: 'af-turn-rail', attrs: { hidden: '', 'aria-label': t('turnRail.label'), 'data-testid': 'af-turn-rail' } }, [list]);
    let marks: readonly TurnMark[] = [];
    let drawn = '';
    let active = 0;

    function buttons(): HTMLButtonElement[] {
        return [...list.querySelectorAll<HTMLButtonElement>('button.af-turn-mark')];
    }

    function setActive(index: number, focus: boolean): void {
        active = index;
        buttons().forEach((button, position) => {
            button.tabIndex = position === index ? 0 : -1;
            if (position === index && focus) {
                button.focus();
            }
        });
    }

    function jump(mark: TurnMark): void {
        const node = deps.nodeFor(mark.entry.itemId);
        if (!node) {
            return;
        }
        if (!node.hasAttribute('tabindex')) {
            // Focusable by script only: the message is not a tab stop of its own.
            node.tabIndex = -1;
        }
        node.scrollIntoView({ block: 'start' });
        node.focus({ preventScroll: true });
    }

    list.addEventListener('keydown', (event) => {
        const next = nextMarkIndex(active, event.key, marks.length);
        if (next !== null) {
            event.preventDefault();
            setActive(next, true);
        }
    });

    function update(items: readonly TranscriptItem[]): void {
        marks = turnMarks(items);
        element.hidden = marks.length < MIN_RAIL_TURNS;
        const signature = marksSignature(marks);
        if (signature === drawn) {
            return;
        }
        drawn = signature;
        // A redraw (a turn ended, its delta arrived) keeps the focus on the rail.
        const hadFocus = list.contains(document.activeElement);
        list.replaceChildren(...marks.map((mark, index) => {
            const button = el('button', {
                className: 'af-turn-mark',
                attrs: { type: 'button', 'data-tone': mark.entry.tone, 'aria-label': mark.label, title: mark.label, 'data-testid': 'af-turn-mark' },
            }, [el('span', { className: 'af-turn-mark-shape', attrs: { 'aria-hidden': 'true' } })]);
            button.addEventListener('click', () => {
                setActive(index, false);
                jump(mark);
            });
            return el('li', {}, [button]);
        }));
        setActive(Math.min(active, Math.max(0, marks.length - 1)), hadFocus && !element.hidden);
    }

    return { element, update };
}
