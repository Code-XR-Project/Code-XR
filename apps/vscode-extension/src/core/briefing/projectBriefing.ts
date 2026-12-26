import { isFeaturePaused } from '../analysis/launch/pausedFeatures';
import { headlineHealthTrend } from '../forecast/forecastHealth';
import type { ArchitectureSmell } from '../dependencies/architectureSmells';
import type { ForecastDataset, ForecastFile, ForecastKnowledge } from '../forecast/forecastModels';
import type {
    BriefingAnalysisLine, BriefingGraph, BriefingHeadline, BriefingInputs, BriefingItem, BriefingMovie, BriefingOptions, BriefingReason, ProjectBriefing,
} from './briefingModels';
import { anomalyFiles, backtestQuality, loopText, normalize, percent } from '../artefacts/readings';
import {
    anomalyKindText, authorName, CYCLE_WEIGHT, fileNodePath, frameWhenText, isRecentFrame, KIND_ORDER, round1, sourcesOf, briefingLevel, type Draft,
} from './briefingShared';
import { briefingLocaleOf, briefingStrings, type BriefingStrings } from './briefingLocale';
import { fileItems, makeReason } from './fileItems';

/**
 * The Project briefing (#646): the night's analyses merged into one ranked
 * "what to look at today" list. Pure and deterministic: the same inputs give
 * the same list, ties broken by kind and id. docs/briefing/README.md
 * explains the scoring; the weights follow the risk lens (#637) so the
 * briefing and the line-1 lens of a file never disagree on what a signal is
 * worth:
 *
 * - every file is scored from what the analyses say about it: forecast
 *   weather (storm 3, rain 2, cloud 1), knowledge (orphaned 2, one active
 *   owner 1, halved on a quiet file), smells (cycle 1-3 by severity, hub 2,
 *   SDP 1), unusual history (1-2, halved when not recent), and the metrics
 *   as an amplifier only (at most 2, never on their own);
 * - a file several analyses point at is ONE item with every reason, plus 1
 *   per extra analysis (convergence is the point of a briefing);
 * - cycles, the truck factor and recent history events are items of their own.
 */

const DEFAULT_LIMIT = 8;
const DEFAULT_RECENT_FRAMES = 5;
/** An item below this score is not worth a morning card. */
const MIN_SCORE = 3;
const MAX_CYCLES = 3;
const MAX_EVENTS = 3;

// ------------------------------------------------------------------ project-level items

function hotMembers(paths: readonly string[], forecast: ForecastDataset | null): ForecastFile[] {
    if (!forecast || forecast.status !== 'ready') {
        return [];
    }
    return forecast.files.filter((file) => (file.weather === 'storm' || file.weather === 'rain') && paths.includes(normalize(file.path)));
}

function cycleItems(inputs: BriefingInputs, t: BriefingStrings): Draft[] {
    const graph = inputs.graph;
    const cycles = (graph?.architectureSmells?.smells ?? []).filter((smell): smell is ArchitectureSmell => smell.kind === 'cycle');
    if (!graph) {
        return [];
    }
    const drafts = cycles.map((cycle): Draft => {
        const members = cycle.nodeIds.map((id) => fileNodePath(graph, id)).filter((path): path is string => !!path);
        const hot = hotMembers(members, inputs.forecast);
        const loop = cycle.loop && cycle.loop.length > 0 ? loopText(graph, cycle.loop) : members.join(', ');
        const reasons: BriefingReason[] = [
            makeReason(t, 'smells', 'cycle', (CYCLE_WEIGHT[cycle.severity] ?? 1) + 1, t.cycleReason(cycle.nodeIds.length, cycle.severity, loop)),
        ];
        if (hot.length > 0) {
            reasons.push(makeReason(t, 'forecast', 'busy members', Math.min(3, hot.length),
                t.busyMembers(hot.slice(0, 3).map((file) => ({ path: normalize(file.path), weather: file.weather })), hot.length)));
        }
        const first = cycle.loop?.[0] ? fileNodePath(graph, cycle.loop[0]) : members[0] ?? null;
        return {
            id: `cycle:${cycle.id}`,
            kind: 'cycle',
            title: t.cycleTitle(cycle.nodeIds.length),
            score: round1(reasons.reduce((sum, reason) => sum + reason.weight, 0) + (hot.length > 0 ? 1 : 0)),
            sources: sourcesOf(reasons),
            reasons,
            advice: hot.length > 0 ? t.advice.cycleHot : t.advice.cycleCold,
            path: first,
            related: members,
            xrMode: 'dependency-graph',
        };
    });
    return drafts.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, MAX_CYCLES);
}

const TRUCK_SCORE: readonly number[] = [6, 5, 3];

function truckReasons(knowledge: ForecastKnowledge, score: number, t: BriefingStrings): BriefingReason[] {
    const truck = knowledge.truckFactor;
    const names = truck.authors.map((index) => authorName(knowledge, index, t));
    const reasons: BriefingReason[] = [makeReason(t, 'knowledge', 'truck factor', score,
        truck.value === 0 ? t.truckZero(percent(truck.orphanedShare)) : t.truckReason(truck.value, names, percent(truck.orphanedShare)))];
    if (knowledge.orphaned > 0) {
        reasons.push(makeReason(t, 'knowledge', 'orphaned files', 0, t.orphanedFiles(knowledge.orphaned, knowledge.files, percent(knowledge.orphaned / knowledge.files))));
    }
    return reasons;
}

/** The busiest files (by change probability) these authors mainly own. */
function busiestOwnedBy(forecast: ForecastDataset, authors: readonly number[]): string[] {
    return forecast.files
        .filter((file) => file.knowledge && authors.includes(file.knowledge.main))
        .sort((a, b) => b.pChange - a.pChange || a.path.localeCompare(b.path))
        .slice(0, 3)
        .map((file) => normalize(file.path));
}

function truckTitle(knowledge: ForecastKnowledge, t: BriefingStrings): string {
    const truck = knowledge.truckFactor;
    return truck.value === 0 ? t.truckTitleZero : t.truckTitle(truck.value, truck.authors.map((index) => authorName(knowledge, index, t)));
}

function authorItems(inputs: BriefingInputs, t: BriefingStrings): Draft[] {
    const forecast = inputs.forecast;
    const knowledge = forecast?.status === 'ready' ? forecast.knowledge : undefined;
    if (!forecast || !knowledge || knowledge.files === 0) {
        return [];
    }
    const score = TRUCK_SCORE[knowledge.truckFactor.value];
    if (score === undefined) {
        return [];
    }
    const truck = knowledge.truckFactor;
    const busiest = busiestOwnedBy(forecast, truck.authors);
    return [{
        id: 'author:truck-factor',
        kind: 'author',
        title: truckTitle(knowledge, t),
        score,
        sources: ['knowledge'],
        reasons: truckReasons(knowledge, score, t),
        advice: t.advice.truck(busiest),
        path: busiest[0] ?? null,
        related: busiest,
        xrMode: 'forecast',
    }];
}

const EVENT_SCORE: Readonly<Record<string, number>> = { extreme: 5, strong: 4, notable: 2 };

function eventItems(inputs: BriefingInputs, recentFrames: number, t: BriefingStrings): Draft[] {
    const movie = inputs.movie;
    if (!movie) {
        return [];
    }
    return movie.anomalies
        .filter((anomaly) => isRecentFrame(movie, anomaly.frameIndex, recentFrames))
        .map((anomaly): Draft => {
            const files = anomalyFiles(anomaly, inputs.records);
            const frame = movie.frames[anomaly.frameIndex];
            const subject = (frame?.source?.description ?? '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '');
            const when = frameWhenText(movie, anomaly.frameIndex, t);
            const kind = anomalyKindText(anomaly.kind, t);
            return {
                id: `event:${anomaly.frameIndex}:${anomaly.kind}`,
                kind: 'event',
                title: t.eventTitle(kind, when),
                score: EVENT_SCORE[anomaly.level] ?? 2,
                sources: ['history'],
                reasons: [makeReason(t, 'history', anomaly.level, EVENT_SCORE[anomaly.level] ?? 2,
                    t.eventReason({ kind, files: files.length, z: anomaly.severity, explanation: anomaly.explanation, subject }))],
                advice: t.advice.event,
                path: files[0] ?? null,
                related: files.slice(0, 8),
                xrMode: 'evolution',
            };
        })
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, MAX_EVENTS);
}

// ------------------------------------------------------------------ headline and analyses

function forecastLine(forecast: ForecastDataset | null, t: BriefingStrings): BriefingAnalysisLine {
    if (forecast?.status !== 'ready') {
        return { source: 'forecast', available: false, text: t.forecastMissing(forecast?.message ?? null) };
    }
    const weather = (name: string): number => forecast.files.filter((file) => file.weather === name).length;
    return { source: 'forecast', available: true, text: t.forecastLine(weather('storm'), weather('rain'), forecast.files.length, forecast.history.commits, backtestQuality(forecast.models?.fix.backtest) === 'weaker') };
}

function knowledgeLine(forecast: ForecastDataset | null, t: BriefingStrings): BriefingAnalysisLine {
    const ready = forecast?.status === 'ready';
    const knowledge = ready ? forecast?.knowledge : undefined;
    if (!knowledge) {
        return { source: 'knowledge', available: false, text: t.knowledgeMissing(ready) };
    }
    return { source: 'knowledge', available: true, text: t.knowledgeLine(knowledge.truckFactor.value, knowledge.orphaned, knowledge.singleOwner) };
}

function smellsLine(graph: BriefingGraph | null, t: BriefingStrings): BriefingAnalysisLine {
    const smells = graph?.architectureSmells?.summary;
    if (!smells) {
        return { source: 'smells', available: false, text: t.smellsMissing(!!graph) };
    }
    return { source: 'smells', available: true, text: t.smellsLine(smells.cycles, smells.modulesInCycles, smells.hubs, smells.sdpViolations) };
}

function historyLine(movie: BriefingMovie | null, recentFrames: number, t: BriefingStrings): BriefingAnalysisLine {
    if (!movie || movie.frames.length === 0) {
        return { source: 'history', available: false, text: t.historyMissing };
    }
    const recent = movie.anomalies.filter((anomaly) => isRecentFrame(movie, anomaly.frameIndex, recentFrames)).length;
    return { source: 'history', available: true, text: t.historyLine(movie.anomalies.length, movie.frames.length, recent, recentFrames) };
}

function analysisLines(inputs: BriefingInputs, recentFrames: number, t: BriefingStrings): BriefingAnalysisLine[] {
    // #1113: while Code Forecast is paused its two lines (forecast, knowledge) are left out, not reported missing.
    const forecastLines = isFeaturePaused('forecast') && !inputs.forecast ? [] : [forecastLine(inputs.forecast, t), knowledgeLine(inputs.forecast, t)];
    return [...forecastLines, smellsLine(inputs.graph, t), historyLine(inputs.movie, recentFrames, t)];
}

function missingOf(inputs: BriefingInputs, t: BriefingStrings): string[] {
    return [
        inputs.forecast || isFeaturePaused('forecast') ? '' : t.missing.forecast, // #1113: paused, not missing
        inputs.graph ? '' : t.missing.graph,
        inputs.movie ? '' : t.missing.movie,
    ].filter(Boolean);
}

function headlineOf(items: readonly BriefingItem[], analyses: number, t: BriefingStrings): BriefingHeadline {
    const high = items.filter((item) => item.level === 'HIGH').length;
    const top = items[0];
    const lead = top ? t.lead(top.title, top.reasons.slice(0, 3).map((reason) => reason.label)) : '';
    if (analyses === 0) {
        return { health: 'calm', title: t.noAnalysisTitle, summary: isFeaturePaused('forecast') ? t.noAnalysisSummaryNoForecast : t.noAnalysisSummary };
    }
    if (high > 0) {
        return { health: 'act', title: t.actTitle(high), summary: `${lead}${items.length > high ? t.more(items.length - high) : ''}` };
    }
    if (items.length > 0) {
        return { health: 'watch', title: t.watchTitle(items.length), summary: lead };
    }
    return { health: 'calm', title: t.calmTitle, summary: t.calmSummary };
}

/** #654: the headline trend, from the forecast's health timeline, and whether it is good news. */
function trendOf(forecast: ForecastDataset | null, t: BriefingStrings): Pick<BriefingHeadline, 'trend' | 'trendDirection'> {
    const best = forecast?.status === 'ready' ? headlineHealthTrend(forecast.health) : null;
    return best ? { trend: t.trend(best), trendDirection: best.direction } : { trend: null, trendDirection: null };
}

function compareDrafts(a: Draft, b: Draft): number {
    return b.score - a.score || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.id.localeCompare(b.id);
}

/** A MEDIUM or worse project-level item always gets a place: the best cycle, the truck factor, the strongest recent event. */
const RESERVED_SCORE = 4;
/** Below this many items the list is strictly by score. */
const DIVERSE_LIMIT = 5;

/**
 * The top `limit` drafts by score, except that the best draft of each
 * non-file kind scoring RESERVED_SCORE or more replaces the lowest file when
 * it did not make the cut (with a limit of 5 or more): a briefing of eight files would hide the cycle or
 * the truck factor that explains them. Re-sorted by score afterwards.
 */
function diversify(sorted: readonly Draft[], limit: number): Draft[] {
    const picked = sorted.slice(0, limit);
    if (limit < DIVERSE_LIMIT) {
        return picked;
    }
    for (const kind of KIND_ORDER.filter((candidate) => candidate !== 'file')) {
        const best = sorted.find((draft) => draft.kind === kind);
        if (!best || best.score < RESERVED_SCORE || picked.includes(best)) {
            continue;
        }
        const lastFile = picked.map((draft) => draft.kind).lastIndexOf('file');
        if (lastFile >= 0) {
            picked.splice(lastFile, 1, best);
        }
    }
    return picked.sort(compareDrafts);
}

/** The briefing: every analysis optional, the top `limit` items with a headline. */
export function buildProjectBriefing(inputs: BriefingInputs, options: BriefingOptions = {}): ProjectBriefing {
    const limit = Math.min(30, Math.max(1, Math.trunc(options.limit ?? DEFAULT_LIMIT)));
    const recentFrames = Math.max(1, Math.trunc(options.recentFrames ?? DEFAULT_RECENT_FRAMES));
    const locale = briefingLocaleOf(options.locale);
    const t = briefingStrings(locale);
    const drafts = [
        ...fileItems(inputs, recentFrames, t),
        ...cycleItems(inputs, t),
        ...authorItems(inputs, t),
        ...eventItems(inputs, recentFrames, t),
    ].filter((draft) => draft.score >= MIN_SCORE).sort(compareDrafts);
    const items = diversify(drafts, limit).map((draft, index): BriefingItem => ({ ...draft, rank: index + 1, level: briefingLevel(draft.score) }));
    const analyses = analysisLines(inputs, recentFrames, t);
    return {
        locale,
        projectName: inputs.forecast?.rootName ?? '',
        head: inputs.forecast?.history.head ? inputs.forecast.history.head.slice(0, 7) : null,
        headline: { ...headlineOf(items, analyses.filter((line) => line.available).length, t), ...trendOf(inputs.forecast, t) },
        items,
        candidates: drafts.length,
        analyses,
        missing: missingOf(inputs, t),
    };
}
