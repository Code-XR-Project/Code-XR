import { t } from '../../shared/i18n/i18n.ts';
import type { AnalysisAction, AnalysisInfo, CodeXrViewApi } from '../../shared/codexr.ts';
import { closeIcon, el, icon } from '../dom.ts';
import { keepFocus } from '../keepFocus.ts';
import type { CodeXrSection } from './codexrView.ts';
import { analysisActionDone, analysisDescription, analysisDetail, closeAnalysisQuestion } from './sceneModel.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #399 (CI7): the Active analyses section of the Code-XR view: every
 * analysis session that is not closed, with its state, opened in the
 * browser or closed (after a confirmation). It shows the lists the main
 * process pushes; nothing polls but the "5 min" labels.
 */

const OPEN_ICON = 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6';
const TICK_MS = 30_000;

export function createAnalysesSection(
    section: CodeXrSection,
    api: CodeXrViewApi,
    hooks: { onStatus(message: string): void; onError(message: string): void; confirm(message: string): Promise<boolean> },
): void {
    const list = el('ul', { className: 'codexr-list', attrs: { 'data-testid': 'analyses-list' } });
    const empty = el('p', { className: 'muted small codexr-empty', attrs: { 'data-testid': 'analyses-empty' }, text: t('codexr.noAnalysis') });
    section.body.replaceChildren(list, empty);

    let analyses: readonly AnalysisInfo[] = [];

    async function act(analysis: AnalysisInfo, action: AnalysisAction): Promise<void> {
        if (action === 'close' && !await hooks.confirm(closeAnalysisQuestion(analysis))) {
            return;
        }
        api.analysisAction(analysis.id, action).then(() => {
            const done = analysisActionDone(action, analysis);
            if (done) { hooks.onStatus(done); }
        }, (reason: unknown) => hooks.onError(errorText(reason)));
    }

    function row(analysis: AnalysisInfo, now: number): HTMLElement {
        const detail = analysisDetail(analysis, now);
        const actions = el('div', { className: 'codexr-row-actions' });
        if (analysis.serverId) {
            const open = el('button', { className: 'icon-button', attrs: { type: 'button', title: t('codexr.openInBrowser'), 'aria-label': t('codexr.openNamedInBrowser', { name: analysis.name }), 'data-testid': 'analysis-open' } }, [icon(OPEN_ICON)]);
            open.addEventListener('click', () => act(analysis, 'open-browser'));
            actions.append(open);
        }
        const close = el('button', { className: 'icon-button', attrs: { type: 'button', title: t('codexr.closeAnalysis'), 'aria-label': t('codexr.closeNamedAnalysis', { name: analysis.name }), 'data-testid': 'analysis-close' } }, [closeIcon()]);
        close.addEventListener('click', () => act(analysis, 'close'));
        actions.append(close);
        return el('li', { className: 'codexr-server', attrs: { 'data-testid': 'analysis-row', 'data-status': analysis.status, 'data-session': analysis.id, 'data-focus': analysis.id } }, [
            el('div', { className: 'codexr-row' }, [
                el('div', { className: 'codexr-row-text codexr-row-static', attrs: { title: `${analysis.targetPath}\n${analysisDescription(analysis)}\n${detail}` } }, [
                    el('span', { className: 'codexr-row-name', text: analysis.name }),
                    el('span', { className: 'codexr-row-detail muted', text: analysisDescription(analysis) }),
                    el('span', { className: `codexr-row-detail ${analysis.status === 'error' ? 'codexr-row-error' : 'muted'}`, text: detail, attrs: { 'data-testid': 'analysis-state' } }),
                ]),
                actions,
            ]),
        ]);
    }

    function render(): void {
        const now = Date.now();
        const rows = analyses.map((analysis) => row(analysis, now));
        keepFocus(list, () => list.replaceChildren(...rows));
        list.hidden = analyses.length === 0;
        empty.hidden = analyses.length > 0;
        section.setBadge(analyses.length > 0 ? String(analyses.length) : '');
    }

    function show(next: readonly AnalysisInfo[]): void {
        analyses = next;
        render();
    }

    api.onDidChangeAnalyses(show);
    api.analyses().then(show, (reason: unknown) => hooks.onError(t('codexr.couldNotListAnalyses', { error: errorText(reason) })));
    setInterval(() => {
        if (analyses.length > 0 && !document.hidden) {
            render();
        }
    }, TICK_MS);
    render();
}
