import type { ArchitectureSmell } from '../dependencies/architectureSmells';
import type { ForecastDataset, ForecastFile, ForecastKnowledge } from '../forecast/forecastModels';
import type { EvolutionAnomaly } from '../history/evolutionAnomalies';
import type { BriefingGraph, BriefingInputs, BriefingMovie, BriefingReason, BriefingRecord, BriefingSource } from './briefingModels';
import type { BriefingReasonKey, BriefingStrings } from './briefingLocale';
import { anomalyFiles, backtestQuality, normalize, numeric, percent } from '../artefacts/readings';
import {
    anomalyKindText, authorName, CYCLE_WEIGHT, fileNodePath, frameWhenText, isRecentFrame, round1, singleOwnerIsNews, sourcesOf, SOURCE_ORDER, type Draft,
} from './briefingShared';

/** A reason with its stable key and its label in the catalogue's locale. */
export function makeReason(t: BriefingStrings, source: BriefingSource, key: BriefingReasonKey, weight: number, text: string): BriefingReason {
    return { source, key, label: t.reasonLabels[key], weight, text };
}

/**
 * The file items of the Project briefing (#646): every reason any analysis
 * gives about a file, collected under its relative path, so a file several
 * analyses point at becomes ONE item (docs/briefing/README.md, "Scoring").
 */

/** Every reason found for each file, keyed by its relative path. */
class FileSignals {
    readonly byPath = new Map<string, BriefingReason[]>();

    add(path: string, reason: BriefingReason): void {
        if (!path || reason.weight <= 0) {
            return;
        }
        const list = this.byPath.get(path) ?? [];
        list.push(reason);
        this.byPath.set(path, list);
    }
}

function forecastReason(file: ForecastFile, total: number, weak: boolean, t: BriefingStrings): BriefingReason | null {
    if (file.weather === 'storm') {
        return makeReason(t, 'forecast', 'storm', weak ? 2 : 3, t.storm(percent(file.pFix), file.rankFix, total));
    }
    if (file.weather === 'rain') {
        return makeReason(t, 'forecast', 'rain', 2, t.rain(percent(file.pChange), file.rankChange, total));
    }
    if (file.weather === 'cloud') {
        return makeReason(t, 'forecast', 'cloud', 1, t.cloud(percent(file.pChange)));
    }
    return null;
}

function knowledgeReason(knowledge: ForecastKnowledge, file: ForecastFile, t: BriefingStrings): BriefingReason | null {
    const k = file.knowledge;
    if (!k) {
        return null;
    }
    // Lost knowledge hurts where the code keeps changing: a quiet file counts half.
    const factor = file.weather === 'clear' ? 0.5 : 1;
    if (k.orphaned) {
        const owners = k.owners.filter((owner) => owner.significant).map((owner) => authorName(knowledge, owner.author, t));
        return makeReason(t, 'knowledge', 'orphaned', 2 * factor, t.orphaned(owners));
    }
    if (k.activeOwners === 1) {
        const owner = k.owners.find((candidate) => candidate.significant && knowledge.authors[candidate.author]?.active) ?? k.owners[0];
        return owner
            ? makeReason(t, 'knowledge', 'one owner', factor, t.oneOwner(authorName(knowledge, owner.author, t), percent(owner.share)))
            : null;
    }
    return null;
}

function addForecastSignals(signals: FileSignals, forecast: ForecastDataset | null, t: BriefingStrings): void {
    if (!forecast || forecast.status !== 'ready') {
        return;
    }
    const weak = backtestQuality(forecast.models?.fix.backtest) === 'weaker';
    const singleOwnerNews = forecast.knowledge ? singleOwnerIsNews(forecast.knowledge) : false;
    for (const file of forecast.files) {
        const path = normalize(file.path);
        const weather = forecastReason(file, forecast.files.length, weak, t);
        if (weather) {
            signals.add(path, weather);
        }
        const knowledge = forecast.knowledge ? knowledgeReason(forecast.knowledge, file, t) : null;
        if (knowledge && (knowledge.key === 'orphaned' || singleOwnerNews)) {
            signals.add(path, knowledge);
        }
    }
}

function smellReason(smell: ArchitectureSmell, id: string, t: BriefingStrings): BriefingReason | null {
    if (smell.kind === 'cycle') {
        return makeReason(t, 'smells', 'in a cycle', CYCLE_WEIGHT[smell.severity] ?? 1, t.inCycle(smell.nodeIds.length, smell.severity));
    }
    if (smell.kind === 'hub') {
        // A hub smell lists its dependents too: only the hub itself is the hub.
        const fanIn = smell.metrics['fanIn'];
        return smell.id === `hub:${id}`
            ? makeReason(t, 'smells', 'hub', 2, t.hub(typeof fanIn === 'number' ? fanIn : null))
            : null;
    }
    return makeReason(t, 'smells', 'unstable dependency', 1, t.sdp);
}

function addSmellSignals(signals: FileSignals, graph: BriefingGraph | null, t: BriefingStrings): void {
    if (!graph) {
        return;
    }
    const seen = new Set<string>();
    for (const smell of graph.architectureSmells?.smells ?? []) {
        for (const id of smell.nodeIds) {
            const path = fileNodePath(graph, id);
            const reason = path ? smellReason(smell, id, t) : null;
            // One reason of each kind per file: the worst smell comes first in the report.
            const key = `${smell.kind}|${path}`;
            if (path && reason && !seen.has(key)) {
                seen.add(key);
                signals.add(path, reason);
            }
        }
    }
}

/** Per file: the strongest anomaly it took part in, and how many. */
function strongestAnomalies(movie: BriefingMovie, records: readonly BriefingRecord[]): Map<string, { anomaly: EvolutionAnomaly; count: number }> {
    const strongest = new Map<string, { anomaly: EvolutionAnomaly; count: number }>();
    for (const anomaly of movie.anomalies) {
        for (const path of anomalyFiles(anomaly, records)) {
            const previous = strongest.get(path);
            const count = (previous?.count ?? 0) + 1;
            strongest.set(path, { anomaly: previous && previous.anomaly.severity >= anomaly.severity ? previous.anomaly : anomaly, count });
        }
    }
    return strongest;
}

function addHistorySignals(signals: FileSignals, movie: BriefingMovie | null, records: readonly BriefingRecord[], recentFrames: number, t: BriefingStrings): void {
    if (!movie) {
        return;
    }
    for (const [path, { anomaly, count }] of strongestAnomalies(movie, records)) {
        const recent = isRecentFrame(movie, anomaly.frameIndex, recentFrames);
        signals.add(path, makeReason(t, 'history', recent ? 'recent burst' : 'unusual history', (anomaly.level === 'notable' ? 1 : 2) * (recent ? 1 : 0.5),
            t.historyFile(count, anomalyKindText(anomaly.kind, t), frameWhenText(movie, anomaly.frameIndex, t), anomaly.severity)));
    }
}

function complexityReason(record: BriefingRecord, t: BriefingStrings): BriefingReason | null {
    const maxComplexity = numeric(record, 'maxComplexity') ?? 0;
    if (maxComplexity >= 20 || (numeric(record, 'criticalComplexityFunctions') ?? 0) > 0) {
        return makeReason(t, 'metrics', 'complex', 2, t.complexHigh(maxComplexity));
    }
    return maxComplexity >= 10 ? makeReason(t, 'metrics', 'complex', 1, t.complexSome(maxComplexity)) : null;
}

/** The metrics only amplify a file another analysis flagged, and add at most 2. */
function metricReasons(record: BriefingRecord | undefined, t: BriefingStrings): BriefingReason[] {
    if (!record) {
        return [];
    }
    const maintainability = numeric(record, 'averageMaintainabilityIndex') ?? 100;
    const lines = numeric(record, 'totalLines') ?? 0;
    const reasons = [
        complexityReason(record, t),
        // A file with no function (types, constants) reads a meaningless maintainability index.
        maintainability < 50 && (numeric(record, 'functionCount') ?? 1) > 0 ? makeReason(t, 'metrics', 'hard to maintain', 1, t.hardToMaintain(maintainability)) : null,
        lines > 600 ? makeReason(t, 'metrics', 'large', 1, t.large(lines)) : null,
    ].filter((reason): reason is BriefingReason => reason !== null);
    let budget = 2;
    return reasons.map((reason) => {
        const weight = Math.min(reason.weight, budget);
        budget -= weight;
        return { ...reason, weight };
    }).filter((reason) => reason.weight > 0);
}

const byWeight = (a: BriefingReason, b: BriefingReason): number => b.weight - a.weight || SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source);

/** The advice of a file: the first of its reasons, in this order, that has one. */
const ADVICE_ORDER: ReadonlyArray<[BriefingReasonKey, keyof BriefingStrings['advice']]> = [
    ['storm', 'storm'], ['orphaned', 'orphaned'], ['in a cycle', 'cycle'], ['one owner', 'oneOwner'], ['hub', 'hub'], ['rain', 'churn'], ['recent burst', 'churn'],
];

function fileAdvice(reasons: readonly BriefingReason[], t: BriefingStrings): string {
    const keys = new Set(reasons.map((reason) => reason.key));
    const found = ADVICE_ORDER.find(([key]) => keys.has(key));
    return found ? t.advice[found[1]] as string : t.advice.fallback;
}

export function fileItems(inputs: BriefingInputs, recentFrames: number, t: BriefingStrings): Draft[] {
    const signals = new FileSignals();
    addForecastSignals(signals, inputs.forecast, t);
    addSmellSignals(signals, inputs.graph, t);
    addHistorySignals(signals, inputs.movie, inputs.records, recentFrames, t);
    const records = new Map(inputs.records.map((record) => [normalize(record.relativePath), record]));
    const drafts: Draft[] = [];
    for (const [path, found] of signals.byPath) {
        const reasons = [...found, ...metricReasons(records.get(path), t)].sort(byWeight);
        const sources = sourcesOf(reasons);
        const analyses = sources.filter((source) => source !== 'metrics').length;
        // Convergence: each extra analysis pointing at the same file adds 1.
        const score = round1(reasons.reduce((sum, reason) => sum + reason.weight, 0) + Math.max(0, analyses - 1));
        const forecastLabel = reasons.find((reason) => reason.source === 'forecast')?.key;
        drafts.push({
            id: `file:${path}`,
            kind: 'file',
            title: path,
            score,
            sources,
            reasons,
            advice: fileAdvice(reasons, t),
            path,
            related: [],
            xrMode: forecastLabel || sources.includes('knowledge') ? 'forecast' : sources[0] === 'smells' ? 'dependency-graph' : sources[0] === 'history' ? 'evolution' : null,
        });
    }
    return drafts;
}
