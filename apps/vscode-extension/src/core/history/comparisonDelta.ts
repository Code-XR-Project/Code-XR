import { combineMetric } from '../analysis/utils/combinedMetric';
import type { ComparisonDeltaSummary, HistoryTarget } from './historicalComparisonModels';
import { entriesHaveMetricChanges, isComparable } from './historicalEntryChanges';

/** What changed between the two sides of a comparison, and by how much each metric on an axis. */
export function buildDelta(
    left: Record<string, unknown>[],
    right: Record<string, unknown>[],
    targetType: HistoryTarget['kind'],
    selectedMetrics: string[],
): ComparisonDeltaSummary {
    const leftByKey = new Map(left.map((entry) => [String(entry.comparisonKey || ''), entry]));
    const rightByKey = new Map(right.map((entry) => [String(entry.comparisonKey || ''), entry]));
    let added = 0;
    let removed = 0;
    let modified = 0;
    let unchanged = 0;

    for (const [key, leftEntry] of leftByKey) {
        const rightEntry = rightByKey.get(key);
        if (!rightEntry) {
            removed += 1;
        } else if (entriesHaveMetricChanges(leftEntry, rightEntry, targetType)) {
            modified += 1;
        } else {
            unchanged += 1;
        }
    }
    for (const key of rightByKey.keys()) {
        if (!leftByKey.has(key)) {
            added += 1;
        }
    }

    // The axes of bars, cylinders and pies are names: they have no difference to show.
    const isText = (metric: string) => {
        const types = new Set([...left, ...right].map((entry) => typeof entry[metric]));
        return types.has('string') && !types.has('number');
    };
    const metrics = Array.from(new Set(selectedMetrics))
        .filter((metric) => !isText(metric))
        .map((metric) => {
            const leftValue = combineMetric(left, metric) ?? 0;
            const rightValue = combineMetric(right, metric) ?? 0;
            return {
                metric,
                left: leftValue,
                right: rightValue,
                delta: rightValue - leftValue,
            };
        })
        .filter((metric) => left.length === 0 || right.length === 0 || isComparable(metric));
    return { added, removed, modified, unchanged, metrics };
}

/** The entries of both sides whose code changed. */
export function modifiedKeysOf(
    left: Record<string, unknown>[],
    right: Record<string, unknown>[],
    targetType: HistoryTarget['kind'],
): string[] {
    const leftByKey = new Map(left.map((entry) => [String(entry.comparisonKey || ''), entry]));
    const rightByKey = new Map(right.map((entry) => [String(entry.comparisonKey || ''), entry]));
    return [...leftByKey].filter(([key, leftEntry]) => {
        const rightEntry = rightByKey.get(key);
        return rightEntry !== undefined && entriesHaveMetricChanges(leftEntry, rightEntry, targetType);
    }).map(([key]) => key);
}
