/**
 * The health timeline of Code Forecast (#654): how the project's truck
 * factor, orphaned files, single-owner files and storm count moved over its
 * history, one point per forecast window (docs/forecast/README.md, "Health
 * timeline").
 *
 * It replays the forecast's own mining, so there is no second Git walk:
 *
 *   knowledge  the Knowledge layer (#640) at the end of window t, from the
 *              commits up to that point only: each file's change log is cut
 *              at the window's last commit, so a later commit never leaks
 *              into an earlier point.
 *   storms     the fix model of that time: trained on windows 0..t-1 (labels
 *              up to window t, all known at its end), scored on the files at
 *              the end of t, weather by the same rule as today's city. The
 *              first two windows have nothing to train on: null.
 *
 * The last point is computed on the city's own files, so it matches the
 * dataset's `knowledge` block. Pure: vscode-free, shared by both hosts.
 */
import type { ForecastCommit, ForecastHealth, ForecastHealthWindow, ForecastWeather } from './forecastModels';
import { samplesFor, type ForecastFileState, type ForecastMining, type ForecastSampleRow } from './forecastMiner';
import { buildForecastKnowledge, type KnowledgeOptions } from './forecastKnowledge';
import type { ForecastLearner } from './forecastBuilder';

type WeatherRule = (
    file: { pChange: number; pFix: number; rankChange: number; rankFix: number },
    context: { meanChange: number; meanFix: number; fileCount: number },
) => ForecastWeather;

export interface HealthTimelineInput {
    commits: ReadonlyArray<ForecastCommit>;
    mining: ForecastMining;
    /** The city's files at the end of the last window (the dataset's own rows). */
    present?: ReadonlyArray<ForecastSampleRow>;
    knowledge?: KnowledgeOptions;
    /** The forecast's chosen fix learner and weather rule; without them `storms` stays null. */
    fixLearner?: ForecastLearner;
    weather?: WeatherRule;
}

/** Index of the last commit of window t. */
export function windowEndIndex(plan: { windows: number; windowSize: number; warmup: number }, commitCount: number, t: number): number {
    return t >= plan.windows - 1 ? commitCount - 1 : plan.warmup + (t + 1) * plan.windowSize - 1;
}

/** A file's change log as it stood at commit `end`. */
function stateAt(state: ForecastFileState, end: number): Pick<ForecastFileState, 'creator' | 'touchIndex' | 'touchWho'> {
    let cut = state.touchIndex.length;
    while (cut > 0 && state.touchIndex[cut - 1] > end) { cut -= 1; }
    return cut === state.touchIndex.length
        ? state
        : { creator: state.creator, touchIndex: state.touchIndex.slice(0, cut), touchWho: state.touchWho.slice(0, cut) };
}

function stormsAt(input: HealthTimelineInput, t: number, rows: ReadonlyArray<ForecastSampleRow>): number | null {
    const { fixLearner, weather, mining } = input;
    if (!fixLearner || !weather || t < 2 || !rows.length) {
        return null;
    }
    const train = samplesFor(mining, Array.from({ length: t }, (_, w) => w), 'fix');
    if (!train.y.some(Boolean)) {
        return null;
    }
    const model = fixLearner.fit(train.rows, train.y);
    const scores = rows.map((row) => model.predict(row));
    const order = scores.map((score, index) => ({ score, index, path: rows[index].path }))
        .sort((a, b) => (b.score - a.score) || (a.path < b.path ? -1 : 1));
    const rankOf = new Array<number>(rows.length);
    order.forEach((entry, position) => { rankOf[entry.index] = position + 1; });
    const meanFix = scores.reduce((sum, value) => sum + value, 0) / scores.length;
    const context = { meanChange: 1, meanFix, fileCount: rows.length };
    return scores.filter((pFix, index) => weather({ pChange: 0, pFix, rankChange: Number.MAX_SAFE_INTEGER, rankFix: rankOf[index] }, context) === 'storm').length;
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

function healthWindow(input: HealthTimelineInput, t: number): ForecastHealthWindow {
    const { commits, mining } = input;
    const last = t === mining.windows - 1;
    const rows = last && input.present ? input.present : (mining.snapshots[t] ?? []);
    const end = windowEndIndex(mining, commits.length, t);
    const start = Math.min(end, mining.warmup + t * mining.windowSize);
    const knowledge = buildForecastKnowledge({
        commits: last ? commits : commits.slice(0, end + 1),
        plan: { windows: t + 1, windowSize: mining.windowSize, warmup: mining.warmup },
        files: rows.map((row) => stateAt(row.state, end)),
        options: input.knowledge,
    }).knowledge;
    return {
        window: t,
        startAt: commits[start] ? commits[start].time * 1000 : null,
        endAt: commits[end] ? commits[end].time * 1000 : null,
        endCommit: commits[end]?.hash ?? null,
        files: rows.length,
        truckFactor: knowledge.truckFactor.value,
        truckFactorClassic: knowledge.truckFactor.classic.value,
        orphaned: knowledge.orphaned,
        singleOwner: knowledge.singleOwner,
        singleOwnerShare: rows.length ? round3(knowledge.singleOwner / rows.length) : 0,
        storms: stormsAt(input, t, rows),
    };
}

/** One point per forecast window, oldest first. */
export function buildHealthTimeline(input: HealthTimelineInput): ForecastHealth {
    const windows: ForecastHealthWindow[] = [];
    for (let t = 0; t < input.mining.windows; t += 1) {
        windows.push(healthWindow(input, t));
    }
    return { model: 'replay-v1', windows, trend: healthTrendSentence({ model: 'replay-v1', windows }) };
}

// ------------------------------------------------------------------ reading it

export type HealthMetric = 'truckFactor' | 'orphaned' | 'singleOwner' | 'storms';

export const HEALTH_METRIC_LABELS: Readonly<Record<HealthMetric, string>> = Object.freeze({
    truckFactor: 'Truck factor',
    orphaned: 'Orphaned files',
    singleOwner: 'Single-owner files',
    storms: 'Storms',
});

/** Whether a rise in the metric is bad news (every one but the truck factor). */
const RISING_IS_WORSE: Readonly<Record<HealthMetric, boolean>> = Object.freeze({
    truckFactor: false, orphaned: true, singleOwner: true, storms: true,
});

export interface HealthTrend {
    metric: HealthMetric;
    label: string;
    from: number;
    to: number;
    /** Windows between the two points. */
    windows: number;
    direction: 'better' | 'worse' | 'same';
}

/** The change of one metric over the last `span` windows (fewer when the history is shorter); null without two known points. */
export function healthTrend(health: ForecastHealth | null | undefined, metric: HealthMetric, span: number = 6): HealthTrend | null {
    const points = (health?.windows ?? []).filter((point) => typeof point[metric] === 'number');
    if (points.length < 2) {
        return null;
    }
    const last = points[points.length - 1];
    const first = points[Math.max(0, points.length - 1 - Math.max(1, Math.floor(span)))];
    const from = first[metric] as number;
    const to = last[metric] as number;
    const rising = to > from;
    const direction = to === from ? 'same' : rising === RISING_IS_WORSE[metric] ? 'worse' : 'better';
    return { metric, label: HEALTH_METRIC_LABELS[metric], from, to, windows: last.window - first.window, direction };
}

/** How much a trend matters for the headline: the truck factor first, then the relative change. */
function trendWeight(trend: HealthTrend): number {
    if (trend.direction === 'same') { return 0; }
    const relative = Math.abs(trend.to - trend.from) / Math.max(1, Math.min(trend.from, trend.to));
    return (trend.metric === 'truckFactor' ? 10 : 0) + relative;
}

/**
 * The headline trend: "Truck factor went 3 -> 1 in the last 6 windows". The
 * truck factor when it moved, else the metric that moved most; "held at" when
 * nothing moved; null without a timeline.
 */
export function healthTrendSentence(health: ForecastHealth | null | undefined, span: number = 6): string | null {
    const best = headlineHealthTrend(health, span);
    if (!best) {
        return null;
    }
    const windows = `the last ${best.windows} window${best.windows === 1 ? '' : 's'}`;
    if (best.direction === 'same') {
        return `${best.label} held at ${best.to} over ${windows}`;
    }
    return `${best.label} went ${best.from} -> ${best.to} in ${windows} (${best.direction})`;
}

/** The trend the headline names: the truck factor when it moved, else the metric that moved most; null without a timeline. */
export function headlineHealthTrend(health: ForecastHealth | null | undefined, span: number = 6): HealthTrend | null {
    const trends = (['truckFactor', 'orphaned', 'singleOwner', 'storms'] as const)
        .map((metric) => healthTrend(health, metric, span))
        .filter((trend): trend is HealthTrend => trend !== null);
    return trends.length ? trends.slice().sort((a, b) => trendWeight(b) - trendWeight(a))[0] : null;
}

// ------------------------------------------------------------------ anomalies

/** The parts of an evolution movie (#622) the timeline reads. */
export interface HealthMovie {
    readonly frames: ReadonlyArray<{ readonly date?: string; readonly source?: { readonly timestamp?: number; readonly commitSha?: string } }>;
    readonly anomalies: ReadonlyArray<{ readonly frameIndex: number; readonly kind: string; readonly level: string; readonly explanation: string; readonly commit?: string }>;
}

/** A frame's time (ms): the commit timestamp when the movie has it, else its day (end of day, UTC). */
function frameTime(frame: HealthMovie['frames'][number] | undefined): number | null {
    if (typeof frame?.source?.timestamp === 'number') {
        return frame.source.timestamp * 1000;
    }
    const day = frame?.date ? Date.parse(`${frame.date}T23:59:59Z`) : NaN;
    return Number.isFinite(day) ? day : null;
}

/** The window a moment falls in: the first whose end is not before it, the last for anything later; -1 before the first. */
export function healthWindowAt(health: ForecastHealth | null | undefined, time: number | null): number {
    const windows = health?.windows ?? [];
    if (time === null || !windows.length || (windows[0].startAt !== null && time < windows[0].startAt)) {
        return -1;
    }
    const found = windows.find((point) => point.endAt !== null && time <= point.endAt);
    return found ? found.window : windows[windows.length - 1].window;
}

export interface HealthTimelineAnomaly {
    window: number;
    frameIndex: number;
    kind: string;
    level: string;
    explanation: string;
}

/** The movie's anomalies placed on the timeline's windows (those before its first window are left out). */
export function placeAnomalies(health: ForecastHealth | null | undefined, movie: HealthMovie | null | undefined): HealthTimelineAnomaly[] {
    if (!health || !movie) {
        return [];
    }
    return movie.anomalies
        .map((anomaly) => ({
            window: healthWindowAt(health, frameTime(movie.frames[anomaly.frameIndex])),
            frameIndex: anomaly.frameIndex,
            kind: anomaly.kind,
            level: anomaly.level,
            explanation: anomaly.explanation,
        }))
        .filter((entry) => entry.window >= 0);
}
