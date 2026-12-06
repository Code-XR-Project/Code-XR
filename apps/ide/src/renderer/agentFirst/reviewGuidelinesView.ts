import type { ReviewGuideline } from '@codexr/core/agent-review/reviewGuidelines';
import { t } from '../../shared/i18n/i18n.ts';
import { el, fileIcon } from '../dom.ts';
import { findReviewGuidelines, type GuidelineDirEntry } from './reviewGuidelinesModel.ts';

/**
 * #590 (D6): the "Review guidelines" section of the Changes review: the
 * project's REVIEW.md files that apply to the changed files, nearest first,
 * each with an Open button. Hidden when none applies.
 */

export interface ReviewGuidelinesDeps {
    listDirectory(path: string): Promise<readonly GuidelineDirEntry[]>;
    openFile(path: string): void;
}

export interface ReviewGuidelinesView {
    readonly element: HTMLElement;
    update(changedPaths: readonly string[]): Promise<void>;
}

export function coversText(guideline: ReviewGuideline): string {
    return guideline.covers.length === 1 ? t('changes.guidelines.coversOne') : t('changes.guidelines.coversMany', { count: guideline.covers.length });
}

export function createReviewGuidelinesView(deps: ReviewGuidelinesDeps): ReviewGuidelinesView {
    const list = el('ul', { className: 'af-guidelines-list' });
    const element = el('section', { className: 'af-guidelines', attrs: { hidden: '', 'aria-label': t('changes.guidelines.title'), 'data-testid': 'af-review-guidelines' } }, [
        el('h3', { className: 'af-guidelines-title', text: t('changes.guidelines.title') }),
        el('p', { className: 'af-guidelines-note muted', text: t('changes.guidelines.note') }),
        list,
    ]);
    let generation = 0;
    let drawn = '';

    async function update(changedPaths: readonly string[]): Promise<void> {
        const mine = ++generation;
        let guidelines: ReviewGuideline[] = [];
        try {
            guidelines = await findReviewGuidelines(changedPaths, deps.listDirectory);
        } catch {
            guidelines = [];
        }
        if (mine !== generation) {
            return;
        }
        element.hidden = guidelines.length === 0;
        const signature = guidelines.map((guideline) => `${guideline.path}:${guideline.covers.length}`).join('|');
        if (signature === drawn) {
            return;
        }
        drawn = signature;
        list.replaceChildren(...guidelines.map((guideline) => {
            const open = el('button', {
                className: 'af-link-button',
                text: t('changes.guidelines.open'),
                attrs: { type: 'button', title: t('changes.guidelines.openTitle', { path: guideline.path }), 'aria-label': t('changes.guidelines.openTitle', { path: guideline.path }), 'data-testid': 'af-review-guideline-open' },
            });
            open.addEventListener('click', () => deps.openFile(guideline.path));
            return el('li', { className: 'af-guideline', attrs: { 'data-path': guideline.path } }, [
                fileIcon('REVIEW.md', 'file'),
                el('span', { className: 'af-guideline-path', text: guideline.path, attrs: { title: guideline.covers.join('\n') } }),
                el('span', { className: 'af-guideline-covers muted', text: coversText(guideline) }),
                open,
            ]);
        }));
    }

    return { element, update };
}
