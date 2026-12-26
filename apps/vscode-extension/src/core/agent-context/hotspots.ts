import type { FileMetrics } from './analysisFiles';

/** The files that are complex and change often, for a person to look at first (#1148, #1221). Pure. */

export const metricOf = (record: FileMetrics, metric: string): number => (typeof record[metric] === 'number' ? record[metric] as number : 0);

export interface Hotspots {
    readonly files: readonly FileMetrics[];
    /** False when no file has recent commits: then the complexity alone ranks them. */
    readonly changing: boolean;
}

/**
 * The hardest function's complexity times the recent commits (the backend
 * counts them for the `heat` metric). Without recent commits, the complexity
 * alone.
 */
export function rankHotspots(records: readonly FileMetrics[], limit: number): Hotspots {
    const changing = records.some((record) => metricOf(record, 'recentCommits') > 0);
    const score = (record: FileMetrics): number => metricOf(record, 'maxComplexity') * (changing ? metricOf(record, 'recentCommits') : 1);
    const files = records.filter((record) => score(record) > 0)
        .sort((a, b) => score(b) - score(a) || metricOf(b, 'maxComplexity') - metricOf(a, 'maxComplexity') || a.relativePath.localeCompare(b.relativePath))
        .slice(0, limit);
    return { files, changing };
}
