/**
 * One value for a metric over many rows (the files of a folder, the functions
 * of a file). Counts add up; an average, a ratio or a maximum does not: the
 * mean complexity of a folder is not the sum of the means of its files.
 * Averages weigh each file by its functions and line ratios by its lines, as
 * the LivePanel does. `combineMetric` of the historical comparison runtime
 * (liveRefreshAndRegistration.js) is the browser twin of this function.
 */

const LINE_RATIO = /^(comment|code|blank)Ratio$/;
const MEAN = /^average|^cyclomaticComplexityNumber$|Density$|^maintainabilityIndex$|^halsteadDifficulty$/;

type Row = Readonly<Record<string, unknown>>;

function weightOf(row: Row, metric: string): number {
    if (metric === 'heat') {
        return 1;
    }
    const weight = row[LINE_RATIO.test(metric) ? 'totalLines' : 'functionCount'];
    return typeof weight === 'number' && Number.isFinite(weight) ? weight : 1;
}

/** The order of the files changes the last digits of a sum: the same files must give the same value. */
const settled = (value: number): number => Number(value.toFixed(9));

/** The metric over `rows`, or null when no row has it. */
export function combineMetric(rows: readonly Row[], metric: string): number | null {
    const found = rows
        .map((row) => ({ value: row[metric], weight: weightOf(row, metric) }))
        .filter((entry): entry is { value: number; weight: number } => typeof entry.value === 'number' && Number.isFinite(entry.value));
    if (found.length === 0) {
        return null;
    }
    if (metric.startsWith('max')) {
        return found.reduce((max, { value }) => Math.max(max, value), -Infinity);
    }
    // A file without functions has no maintainability or complexity: its 0 is "no data".
    const measured = found.filter(({ weight }) => weight > 0);
    if (metric.startsWith('min')) {
        return measured.length ? measured.reduce((min, { value }) => Math.min(min, value), Infinity) : 0;
    }
    if (metric === 'heat' || LINE_RATIO.test(metric) || MEAN.test(metric)) {
        const total = measured.reduce((sum, { weight }) => sum + weight, 0);
        return total > 0 ? settled(measured.reduce((sum, { value, weight }) => sum + value * weight, 0) / total) : 0;
    }
    return settled(found.reduce((sum, { value }) => sum + value, 0));
}
