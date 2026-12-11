import { healthTrendSentence } from '../forecast/forecastHealth';
import type { ArchitectureSmell } from '../dependencies/architectureSmells';
import type { ForecastDataset, ForecastFile, ForecastKnowledge } from '../forecast/forecastModels';
import type {
    BriefingAnalysisLine, BriefingGraph, BriefingHeadline, BriefingInputs, BriefingItem, BriefingMovie, BriefingOptions, BriefingReason, ProjectBriefing,
} from './briefingModels';
import {
    anomalyKindText, anomalyPaths, authorName, CYCLE_WEIGHT, cycleLoopText, fileNodePath, frameWhenText, isRecentFrame, joinNames, KIND_ORDER,
    normalizePath, percent, plural, round1, sourcesOf, weakFixModel, briefingLevel, type Draft,
} from './briefingShared';
import { fileItems } from './fileItems';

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
    return forecast.files.filter((file) => (file.weather === 'storm' || file.weather === 'rain') && paths.includes(normalizePath(file.path)));
}

function cycleItems(inputs: BriefingInputs): Draft[] {
    const graph = inputs.graph;
    const cycles = (graph?.architectureSmells?.smells ?? []).filter((smell): smell is ArchitectureSmell => smell.kind === 'cycle');
    if (!graph) {
        return [];
    }
    const drafts = cycles.map((cycle): Draft => {
        const members = cycle.nodeIds.map((id) => fileNodePath(graph, id)).filter((path): path is string => !!path);
        const hot = hotMembers(members, inputs.forecast);
        const loop = cycle.loop && cycle.loop.length > 0 ? cycleLoopText(graph, cycle.loop) : members.join(', ');
        const reasons: BriefingReason[] = [
            { source: 'smells', label: 'cycle', weight: (CYCLE_WEIGHT[cycle.severity] ?? 1) + 1, text: `${cycle.nodeIds.length} modules depend on each other in a loop (${cycle.severity}): ${loop}` },
        ];
        if (hot.length > 0) {
            reasons.push({ source: 'forecast', label: 'busy members', weight: Math.min(3, hot.length), text: `${plural(hot.length, 'of its modules is', 'of its modules are')} in the forecast's storm or rain: ${hot.slice(0, 3).map((file) => `${normalizePath(file.path)} (${file.weather})`).join(', ')}` });
        }
        const first = cycle.loop?.[0] ? fileNodePath(graph, cycle.loop[0]) : members[0] ?? null;
        return {
            id: `cycle:${cycle.id}`,
            kind: 'cycle',
            title: `Dependency cycle of ${cycle.nodeIds.length} modules`,
            score: round1(reasons.reduce((sum, reason) => sum + reason.weight, 0) + (hot.length > 0 ? 1 : 0)),
            sources: sourcesOf(reasons),
            reasons,
            advice: hot.length > 0
                ? 'Its modules are changing anyway: this is a cheap week to break the loop (move the shared type out, or invert one import).'
                : 'Do not add imports between its modules; break the loop when one of them next changes.',
            path: first,
            related: members,
            xrMode: 'dependency-graph',
        };
    });
    return drafts.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, MAX_CYCLES);
}

const TRUCK_SCORE: readonly number[] = [6, 5, 3];

function truckReasons(knowledge: ForecastKnowledge, score: number): BriefingReason[] {
    const truck = knowledge.truckFactor;
    const names = truck.authors.map((index) => authorName(knowledge, index));
    const reasons: BriefingReason[] = [{
        source: 'knowledge',
        label: 'truck factor',
        weight: score,
        text: truck.value === 0
            ? `Truck factor 0: ${percent(truck.orphanedShare)} of the files already have no active owner`
            : `Truck factor ${truck.value}: if ${joinNames(names)} left, ${percent(truck.orphanedShare)} of the files would have no active owner`,
    }];
    if (knowledge.orphaned > 0) {
        reasons.push({ source: 'knowledge', label: 'orphaned files', weight: 0, text: `${knowledge.orphaned} of ${knowledge.files} files (${percent(knowledge.orphaned / knowledge.files)}) already have no active owner` });
    }
    return reasons;
}

/** The busiest files (by change probability) these authors mainly own. */
function busiestOwnedBy(forecast: ForecastDataset, authors: readonly number[]): string[] {
    return forecast.files
        .filter((file) => file.knowledge && authors.includes(file.knowledge.main))
        .sort((a, b) => b.pChange - a.pChange || a.path.localeCompare(b.path))
        .slice(0, 3)
        .map((file) => normalizePath(file.path));
}

function truckTitle(knowledge: ForecastKnowledge): string {
    const truck = knowledge.truckFactor;
    return truck.value === 0 ? 'Nobody active owns most files' : `Truck factor ${truck.value}: ${joinNames(truck.authors.map((index) => authorName(knowledge, index)))}`;
}

function authorItems(inputs: BriefingInputs): Draft[] {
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
        title: truckTitle(knowledge),
        score,
        sources: ['knowledge'],
        reasons: truckReasons(knowledge, score),
        advice: `Spread the knowledge where it matters: pair a second person on the busiest files they own${busiest.length > 0 ? ` (${busiest.join(', ')})` : ''}.`,
        path: busiest[0] ?? null,
        related: busiest,
        xrMode: 'forecast',
    }];
}

const EVENT_SCORE: Readonly<Record<string, number>> = { extreme: 5, strong: 4, notable: 2 };

function eventItems(inputs: BriefingInputs, recentFrames: number): Draft[] {
    const movie = inputs.movie;
    if (!movie) {
        return [];
    }
    return movie.anomalies
        .filter((anomaly) => isRecentFrame(movie, anomaly.frameIndex, recentFrames))
        .map((anomaly): Draft => {
            const files = anomalyPaths(anomaly, inputs.records);
            const frame = movie.frames[anomaly.frameIndex];
            const subject = (frame?.source?.description ?? '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '');
            const when = frameWhenText(movie, anomaly.frameIndex);
            return {
                id: `event:${anomaly.frameIndex}:${anomaly.kind}`,
                kind: 'event',
                title: `${anomalyKindText(anomaly.kind)} at ${when}`,
                score: EVENT_SCORE[anomaly.level] ?? 2,
                sources: ['history'],
                reasons: [{ source: 'history', label: anomaly.level, weight: EVENT_SCORE[anomaly.level] ?? 2, text: `${anomaly.explanation} (z=${anomaly.severity})${subject ? `, in "${subject}"` : ''}` }],
                advice: 'Recent bursts are where regressions hide: skim that commit\'s diff and check its files have tests.',
                path: files[0] ?? null,
                related: files.slice(0, 8),
                xrMode: 'evolution',
            };
        })
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, MAX_EVENTS);
}

// ------------------------------------------------------------------ headline and analyses

function forecastLine(forecast: ForecastDataset | null): BriefingAnalysisLine {
    if (forecast?.status !== 'ready') {
        return { source: 'forecast', available: false, text: forecast?.message ?? 'Not computed yet: open the Forecast mode in the XR scene once' };
    }
    const weather = (name: string): number => forecast.files.filter((file) => file.weather === name).length;
    const weak = weakFixModel(forecast) ? ' (the bug-fix model is weak on this history)' : '';
    return { source: 'forecast', available: true, text: `${plural(weather('storm'), 'storm')} and ${weather('rain')} rain among ${forecast.files.length} files, learned from ${forecast.history.commits} commits${weak}` };
}

function knowledgeLine(forecast: ForecastDataset | null): BriefingAnalysisLine {
    const ready = forecast?.status === 'ready';
    const knowledge = ready ? forecast?.knowledge : undefined;
    if (!knowledge) {
        return { source: 'knowledge', available: false, text: ready ? 'The forecast predates the Knowledge layer: recompute it' : 'Comes with the Code Forecast' };
    }
    return { source: 'knowledge', available: true, text: `Truck factor ${knowledge.truckFactor.value}; ${plural(knowledge.orphaned, 'orphaned file')}, ${knowledge.singleOwner} with a single active owner` };
}

function smellsLine(graph: BriefingGraph | null): BriefingAnalysisLine {
    const smells = graph?.architectureSmells?.summary;
    if (!smells) {
        return { source: 'smells', available: false, text: graph ? 'The dependency graph carries no smells' : 'The dependency graph is still computing' };
    }
    return { source: 'smells', available: true, text: `${plural(smells.cycles, 'cycle')} (${smells.modulesInCycles} modules), ${plural(smells.hubs, 'hub')}, ${plural(smells.sdpViolations, 'SDP violation')}` };
}

function historyLine(movie: BriefingMovie | null, recentFrames: number): BriefingAnalysisLine {
    if (!movie || movie.frames.length === 0) {
        return { source: 'history', available: false, text: 'The project-evolution movie is not made yet' };
    }
    const recent = movie.anomalies.filter((anomaly) => isRecentFrame(movie, anomaly.frameIndex, recentFrames)).length;
    return { source: 'history', available: true, text: `${plural(movie.anomalies.length, 'unusual event')} over ${movie.frames.length} snapshots, ${recent} in the last ${recentFrames}` };
}

function analysisLines(inputs: BriefingInputs, recentFrames: number): BriefingAnalysisLine[] {
    return [forecastLine(inputs.forecast), knowledgeLine(inputs.forecast), smellsLine(inputs.graph), historyLine(inputs.movie, recentFrames)];
}

function missingOf(inputs: BriefingInputs): string[] {
    return [
        inputs.forecast ? '' : 'Code Forecast and Knowledge (open the Forecast mode once)',
        inputs.graph ? '' : 'architecture smells (dependency graph still computing)',
        inputs.movie ? '' : 'evolution anomalies (movie not made yet)',
    ].filter(Boolean);
}

function headlineOf(items: readonly BriefingItem[], analyses: number): BriefingHeadline {
    const high = items.filter((item) => item.level === 'HIGH').length;
    const top = items[0];
    const lead = top ? `Start with ${top.title}: ${top.reasons.slice(0, 3).map((reason) => reason.label).join(', ')}.` : '';
    if (analyses === 0) {
        return { health: 'calm', title: 'No analysis to brief from yet', summary: 'Only the metrics are there: open the Code Forecast, the Dependency graph or the Project evolution in the XR scene once.' };
    }
    if (high > 0) {
        return { health: 'act', title: `${plural(high, 'thing needs', 'things need')} attention today`, summary: `${lead}${items.length > high ? ` ${items.length - high} more to keep an eye on.` : ''}` };
    }
    if (items.length > 0) {
        return { health: 'watch', title: `${plural(items.length, 'thing')} to keep an eye on`, summary: lead };
    }
    return { health: 'calm', title: 'Nothing stands out today', summary: 'No storm, cycle, knowledge gap or recent burst crosses the briefing\'s bar.' };
}

/** #654: the headline trend, from the forecast's health timeline. */
function trendOf(forecast: ForecastDataset | null): string | null {
    return forecast?.status === 'ready' ? healthTrendSentence(forecast.health) : null;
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
    const drafts = [
        ...fileItems(inputs, recentFrames),
        ...cycleItems(inputs),
        ...authorItems(inputs),
        ...eventItems(inputs, recentFrames),
    ].filter((draft) => draft.score >= MIN_SCORE).sort(compareDrafts);
    const items = diversify(drafts, limit).map((draft, index): BriefingItem => ({ ...draft, rank: index + 1, level: briefingLevel(draft.score) }));
    const analyses = analysisLines(inputs, recentFrames);
    return {
        projectName: inputs.forecast?.rootName ?? '',
        head: inputs.forecast?.history.head ? inputs.forecast.history.head.slice(0, 7) : null,
        headline: { ...headlineOf(items, analyses.filter((line) => line.available).length), trend: trendOf(inputs.forecast) },
        items,
        candidates: drafts.length,
        analyses,
        missing: missingOf(inputs),
    };
}
