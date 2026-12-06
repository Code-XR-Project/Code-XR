import type { TranscriptItem } from '../../shared/agentSession.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import { compactionKey } from './contextModel.ts';

/**
 * #588: a context compaction as a divider in the transcript ("Context
 * compacted"), with the summary the agent kept collapsed under it when it
 * sent one, and the agent's error when the compaction failed.
 */
export function renderCompaction(item: Extract<TranscriptItem, { kind: 'compaction' }>): HTMLElement {
    const parts: Node[] = [el('div', { className: 'af-compaction-rule' }, [el('span', { className: 'af-compaction-label', text: t(compactionKey(item.status)) })])];
    if (item.summary) {
        parts.push(el('details', { className: 'af-compaction-summary', attrs: { 'data-testid': 'af-compaction-summary' } }, [
            el('summary', { text: t('chat.compaction.summary') }),
            el('div', { className: 'af-compaction-body', text: item.summary }),
        ]));
    }
    if (item.error) {
        parts.push(el('p', { className: 'af-compaction-error', text: item.error }));
    }
    return el('div', { className: 'af-compaction', attrs: { role: 'note', 'data-status': item.status, 'data-testid': 'af-compaction' } }, parts);
}
