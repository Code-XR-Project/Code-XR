import type { SubagentView } from '../../shared/agentSession.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import { activeSubagents, subagentStateKey, subagentTone } from './subagentsModel.ts';
import { errorText } from '../../shared/errorText.ts';

export interface SubagentStripDeps {
    /** Stops one subagent's work (`session/cancel` for the child), the main agent keeps going. */
    readonly cancel: (subagentSessionId: string) => Promise<void>;
    readonly onStatus: (message: string) => void;
}

export interface SubagentStrip {
    readonly element: HTMLElement;
    update(children: readonly SubagentView[] | undefined): void;
}

/**
 * #587: the compact "Subagents" strip above the composer: one row per child
 * session the agent announced, with its name, its state as text and, only
 * when the child advertised `cancel`, a Stop button for that child alone.
 * Hidden while the agent has none. Redrawn only when the list changed, so a
 * focused Stop button is not replaced under the keyboard by a streaming reply.
 */
export function createSubagentStrip(deps: SubagentStripDeps): SubagentStrip {
    const summary = el('summary', { className: 'af-subagents-summary' });
    const list = el('ul', { className: 'af-subagents-list', attrs: { 'aria-label': t('chat.subagentsGroup') } });
    const element = el('details', { className: 'af-subagents', attrs: { open: '', hidden: '', 'data-testid': 'af-subagents' } }, [summary, list]);
    let drawn: readonly SubagentView[] | undefined;

    function row(child: SubagentView, index: number): HTMLElement {
        // #605: a child announced without a title still has its task in the description.
        const name = child.title ?? child.description ?? t('chat.subagent.untitled', { n: index + 1 });
        const stateText = t(subagentStateKey(child));
        const children: Node[] = [
            el('span', { className: 'af-subagent-name', text: name, attrs: child.description && child.description !== name ? { title: child.description } : {} }),
            el('span', { className: 'af-subagent-state', text: stateText, attrs: { 'data-tone': subagentTone(child), 'data-testid': 'af-subagent-state' } }),
        ];
        if (child.canCancel && (child.state === 'running' || child.state === 'requires_action')) {
            const stop = el('button', {
                className: 'af-link-button af-subagent-stop',
                text: t('chat.subagent.stop'),
                attrs: { type: 'button', title: t('chat.subagent.stopTitle'), 'aria-label': t('chat.subagent.stopLabel', { name }), 'data-testid': 'af-subagent-stop' },
            });
            stop.addEventListener('click', () => {
                stop.disabled = true;
                deps.cancel(child.sessionId).catch((error: unknown) => {
                    stop.disabled = false;
                    deps.onStatus(errorText(error));
                });
            });
            children.push(stop);
        }
        return el('li', { className: 'af-subagent', attrs: { 'data-testid': 'af-subagent', 'data-subagent': child.sessionId } }, children);
    }

    return {
        element,
        update(children) {
            if (children === drawn) {
                return;
            }
            drawn = children;
            const rows = children ?? [];
            element.hidden = rows.length === 0;
            summary.textContent = t('chat.subagents', { active: activeSubagents(rows), total: rows.length });
            list.replaceChildren(...rows.map((child, index) => row(child, index)));
        },
    };
}
