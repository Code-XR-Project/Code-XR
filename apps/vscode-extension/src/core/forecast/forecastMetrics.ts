/**
 * Ranking metrics for the back-test: a developer reads the top of the list,
 * so precision and recall at 10 say how useful the list is, and the AUC how
 * well the model orders every file. Ties are broken by path so the same
 * scores always rank the same way.
 */

export interface ScoredItem {
    id: string;
    score: number;
    label: number;
}

export function rankItems<T extends { id: string; score: number }>(items: ReadonlyArray<T>): T[] {
    return items.slice().sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function precisionAtK(items: ReadonlyArray<ScoredItem>, k: number): number {
    const top = rankItems(items).slice(0, k);
    return top.length ? top.reduce((sum, item) => sum + item.label, 0) / top.length : 0;
}

export function recallAtK(items: ReadonlyArray<ScoredItem>, k: number): number {
    const positives = items.reduce((sum, item) => sum + item.label, 0);
    if (!positives) {
        return 0;
    }
    return rankItems(items).slice(0, k).reduce((sum, item) => sum + item.label, 0) / positives;
}

/**
 * Area under the ROC curve via the Mann-Whitney statistic, tied scores
 * sharing their average rank. Null when one class is missing.
 */
export function areaUnderCurve(items: ReadonlyArray<ScoredItem>): number | null {
    const positives = items.reduce((sum, item) => sum + item.label, 0);
    const negatives = items.length - positives;
    if (!positives || !negatives) {
        return null;
    }
    const sorted = items.slice().sort((a, b) => a.score - b.score);
    let rankSum = 0;
    let i = 0;
    while (i < sorted.length) {
        let j = i;
        while (j + 1 < sorted.length && sorted[j + 1].score === sorted[i].score) { j += 1; }
        const averageRank = (i + j) / 2 + 1;
        for (let k = i; k <= j; k += 1) {
            if (sorted[k].label) { rankSum += averageRank; }
        }
        i = j + 1;
    }
    return (rankSum - positives * (positives + 1) / 2) / (positives * negatives);
}
