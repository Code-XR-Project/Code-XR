import type { ForecastDataset, ForecastHealthWindow } from '../forecast/forecastModels';
import { healthTrend, healthTrendSentence, placeAnomalies, type HealthMetric, type HealthMovie } from '../forecast/forecastHealth';

/**
 * The health timeline for agents (#654): `get_health_timeline` reports how
 * the truck factor, orphaned and single-owner files and the storm count moved
 * over the forecast's windows, with the evolution movie's unusual events
 * (#622) placed on them. A pure text builder over the forecast dataset.
 */

export const NO_HEALTH = 'The Code Forecast was computed before the health timeline existed: recompute it (Recompute in the Forecast panel) to see how the project\'s health moved.';

const METRICS: readonly HealthMetric[] = ['truckFactor', 'orphaned', 'singleOwner', 'storms'];

function day(time: number | null): string {
    return time === null ? '?' : new Date(time).toISOString().slice(0, 10);
}

function row(point: ForecastHealthWindow, events: number): string {
    const storms = point.storms === null ? '-' : String(point.storms);
    return `| W${point.window + 1} | ${day(point.startAt)} .. ${day(point.endAt)} | ${point.files} | ${point.truckFactor} (${point.truckFactorClassic}) | ${point.orphaned} | ${point.singleOwner} | ${storms} | ${events} |`;
}

function trendLines(dataset: ForecastDataset, span: number): string[] {
    return METRICS.map((metric) => healthTrend(dataset.health, metric, span))
        .filter((trend) => trend !== null)
        .map((trend) => `- ${trend.label}: ${trend.from} -> ${trend.to} over the last ${trend.windows} windows (${trend.direction}).`);
}

/** get_health_timeline: the series per window, the trends over the last `span` windows, and the anomalies per window. */
export function healthTimelineReport(dataset: ForecastDataset, movie: HealthMovie | null, span: number = 6): string {
    const health = dataset.health;
    if (dataset.status !== 'ready') {
        return `Code Forecast of ${dataset.rootName}: ${dataset.message ?? 'not enough history'}`;
    }
    if (!health?.windows.length) {
        return NO_HEALTH;
    }
    const anomalies = placeAnomalies(health, movie);
    const perWindow = (window: number) => anomalies.filter((entry) => entry.window === window).length;
    const sizes = `${dataset.history.windowSize} commits each`;
    const lines = [
        `Health timeline of ${dataset.rootName}: ${health.windows.length} windows of history (${sizes}), oldest first, replayed from the forecast's own Git history.`,
        `Headline: ${healthTrendSentence(health, span) ?? 'no trend yet'}.`,
        '',
        'Trends:',
        ...trendLines(dataset, span),
        '',
        '| Window | Dates | Files | Truck factor (all-time) | Orphaned | Single owner | Storms | Unusual events |',
        '|---|---|---|---|---|---|---|---|',
        ...health.windows.map((point) => row(point, perWindow(point.window))),
        '',
        'Truck factor: active people who would have to leave before more than half of the files have no active owner. Orphaned: no active significant author. Storms: files the fix model of that time ranked top-10 at twice the average risk (- for the first two windows, which have nothing to train on).',
    ];
    if (movie) {
        lines.push('', anomalies.length ? 'Unusual events (project evolution):' : 'The project-evolution movie has no unusual event inside these windows.');
        anomalies.slice(-12).forEach((entry) => lines.push(`- W${entry.window + 1}, frame ${entry.frameIndex + 1}: ${entry.kind} (${entry.level}), ${entry.explanation}`));
    } else {
        lines.push('', 'The project-evolution movie is not made yet: its unusual events would be placed on these windows.');
    }
    return lines.join('\n');
}
