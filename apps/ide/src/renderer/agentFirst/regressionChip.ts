import { regressionPrompt } from '@codexr/core/agent-prompts/regressionPrompt';
import type { TurnMetricDeltaView } from '../../shared/agentSession.ts';
import type { MetricThresholds } from '../../shared/problems.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el, icon } from '../dom.ts';
import { regressionChipLabel, regressionChipTitle, turnRegressions } from './changesModel.ts';

const WARNING_ICON = 'M12 3l10 18H2zM12 10v5M12 18v.5';

/**
 * #527 (O25): the warning chip under a turn whose changes pushed functions
 * over a Problems limit, with "Ask to simplify". The button drafts the core's
 * prompt (the offending functions, before and after) with `draft`; it is
 * never sent. Null when no function crossed a limit.
 */
export function renderRegressionChip(delta: TurnMetricDeltaView, thresholds: MetricThresholds | null, draft: (text: string) => void): HTMLElement | null {
    const regressions = turnRegressions(delta, thresholds);
    if (regressions.length === 0 || !thresholds) {
        return null;
    }
    const ask = el('button', { className: 'af-link-button', text: t('regression.ask'), attrs: { type: 'button', title: t('regression.askTitle'), 'data-testid': 'af-regression-ask' } });
    ask.addEventListener('click', () => draft(regressionPrompt(regressions, thresholds)));
    return el('div', { className: 'af-regression-chip', attrs: { role: 'status', title: regressionChipTitle(regressions), 'data-testid': 'af-regression-chip' } }, [
        icon(WARNING_ICON, 'af-regression-icon'),
        el('span', { text: regressionChipLabel(regressions) }),
        ask,
    ]);
}
