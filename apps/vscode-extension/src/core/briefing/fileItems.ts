import type { ArchitectureSmell } from '../dependencies/architectureSmells';
import type { ForecastDataset, ForecastFile, ForecastKnowledge } from '../forecast/forecastModels';
import type { EvolutionAnomaly } from '../history/evolutionAnomalies';
import type { BriefingGraph, BriefingInputs, BriefingMovie, BriefingReason, BriefingRecord } from './briefingModels';
import {
    anomalyKindText, anomalyPaths, authorName, CYCLE_WEIGHT, fileNodePath, frameWhenText, isRecentFrame, joinNames, normalizePath, numeric,
    percent, plural, round1, singleOwnerIsNews, sourcesOf, SOURCE_ORDER, weakFixModel, type Draft,
} from './briefingShared';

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

function forecastReason(file: ForecastFile, total: number, weak: boolean): BriefingReason | null {
    if (file.weather === 'storm') {
        return { source: 'forecast', label: 'storm', weight: weak ? 2 : 3, text: `Code Forecast storm: ${percent(file.pFix)} chance of a bug fix in the next window (rank ${file.rankFix} of ${total})` };
    }
    if (file.weather === 'rain') {
        return { source: 'forecast', label: 'rain', weight: 2, text: `Code Forecast rain: ${percent(file.pChange)} chance of changing again soon (rank ${file.rankChange} of ${total})` };
    }
    if (file.weather === 'cloud') {
        return { source: 'forecast', label: 'cloud', weight: 1, text: `Code Forecast cloud: above-average change probability (${percent(file.pChange)})` };
    }
    return null;
}

function knowledgeReason(knowledge: ForecastKnowledge, file: ForecastFile): BriefingReason | null {
    const k = file.knowledge;
    if (!k) {
        return null;
    }
    // Lost knowledge hurts where the code keeps changing: a quiet file counts half.
    const factor = file.weather === 'clear' ? 0.5 : 1;
    if (k.orphaned) {
        const owners = k.owners.filter((owner) => owner.significant).map((owner) => authorName(knowledge, owner.author));
        return { source: 'knowledge', label: 'orphaned', weight: 2 * factor, text: `Nobody active knows it: its owner${owners.length > 1 ? 's' : ''} (${joinNames(owners)}) made no recent commit` };
    }
    if (k.activeOwners === 1) {
        const owner = k.owners.find((candidate) => candidate.significant && knowledge.authors[candidate.author]?.active) ?? k.owners[0];
        return owner
            ? { source: 'knowledge', label: 'one owner', weight: factor, text: `Only one active person knows it: ${authorName(knowledge, owner.author)}, ${percent(owner.share)} of its recent commits` }
            : null;
    }
    return null;
}

function addForecastSignals(signals: FileSignals, forecast: ForecastDataset | null): void {
    if (!forecast || forecast.status !== 'ready') {
        return;
    }
    const weak = weakFixModel(forecast);
    const singleOwnerNews = forecast.knowledge ? singleOwnerIsNews(forecast.knowledge) : false;
    for (const file of forecast.files) {
        const path = normalizePath(file.path);
        const weather = forecastReason(file, forecast.files.length, weak);
        if (weather) {
            signals.add(path, weather);
        }
        const knowledge = forecast.knowledge ? knowledgeReason(forecast.knowledge, file) : null;
        if (knowledge && (knowledge.label === 'orphaned' || singleOwnerNews)) {
            signals.add(path, knowledge);
        }
    }
}

function smellReason(smell: ArchitectureSmell, id: string): BriefingReason | null {
    if (smell.kind === 'cycle') {
        return { source: 'smells', label: 'in a cycle', weight: CYCLE_WEIGHT[smell.severity] ?? 1, text: `Inside a dependency cycle of ${smell.nodeIds.length} modules (${smell.severity})` };
    }
    if (smell.kind === 'hub') {
        // A hub smell lists its dependents too: only the hub itself is the hub.
        const fanIn = smell.metrics['fanIn'];
        return smell.id === `hub:${id}`
            ? { source: 'smells', label: 'hub', weight: 2, text: `An architecture hub${typeof fanIn === 'number' ? `: ${fanIn} modules depend on it` : ''}, so a change ripples` }
            : null;
    }
    return { source: 'smells', label: 'unstable dependency', weight: 1, text: 'Part of a Stable Dependencies Principle violation' };
}

function addSmellSignals(signals: FileSignals, graph: BriefingGraph | null): void {
    if (!graph) {
        return;
    }
    const seen = new Set<string>();
    for (const smell of graph.architectureSmells?.smells ?? []) {
        for (const id of smell.nodeIds) {
            const path = fileNodePath(graph, id);
            const reason = path ? smellReason(smell, id) : null;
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
        for (const path of anomalyPaths(anomaly, records)) {
            const previous = strongest.get(path);
            const count = (previous?.count ?? 0) + 1;
            strongest.set(path, { anomaly: previous && previous.anomaly.severity >= anomaly.severity ? previous.anomaly : anomaly, count });
        }
    }
    return strongest;
}

function addHistorySignals(signals: FileSignals, movie: BriefingMovie | null, records: readonly BriefingRecord[], recentFrames: number): void {
    if (!movie) {
        return;
    }
    for (const [path, { anomaly, count }] of strongestAnomalies(movie, records)) {
        const recent = isRecentFrame(movie, anomaly.frameIndex, recentFrames);
        signals.add(path, {
            source: 'history',
            label: recent ? 'recent burst' : 'unusual history',
            weight: (anomaly.level === 'notable' ? 1 : 2) * (recent ? 1 : 0.5),
            text: `Took part in ${plural(count, 'unusual history event')} (strongest: ${anomalyKindText(anomaly.kind).toLowerCase()} at ${frameWhenText(movie, anomaly.frameIndex)}, z=${anomaly.severity})`,
        });
    }
}

function complexityReason(record: BriefingRecord): BriefingReason | null {
    const maxComplexity = numeric(record, 'maxComplexity') ?? 0;
    if (maxComplexity >= 20 || (numeric(record, 'criticalComplexityFunctions') ?? 0) > 0) {
        return { source: 'metrics', label: 'complex', weight: 2, text: `Its most complex function has cyclomatic complexity ${maxComplexity}` };
    }
    return maxComplexity >= 10 ? { source: 'metrics', label: 'complex', weight: 1, text: `It has complex functions (max cyclomatic complexity ${maxComplexity})` } : null;
}

/** The metrics only amplify a file another analysis flagged, and add at most 2. */
function metricReasons(record: BriefingRecord | undefined): BriefingReason[] {
    if (!record) {
        return [];
    }
    const maintainability = numeric(record, 'averageMaintainabilityIndex') ?? 100;
    const lines = numeric(record, 'totalLines') ?? 0;
    const reasons = [
        complexityReason(record),
        // A file with no function (types, constants) reads a meaningless maintainability index.
        maintainability < 50 && (numeric(record, 'functionCount') ?? 1) > 0
            ? { source: 'metrics', label: 'hard to maintain', weight: 1, text: `Its maintainability index is low (${maintainability} of 100)` } as BriefingReason : null,
        lines > 600 ? { source: 'metrics', label: 'large', weight: 1, text: `It is large (${lines} lines)` } as BriefingReason : null,
    ].filter((reason): reason is BriefingReason => reason !== null);
    let budget = 2;
    return reasons.map((reason) => {
        const weight = Math.min(reason.weight, budget);
        budget -= weight;
        return { ...reason, weight };
    }).filter((reason) => reason.weight > 0);
}

const byWeight = (a: BriefingReason, b: BriefingReason): number => b.weight - a.weight || SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source);

function fileAdvice(reasons: readonly BriefingReason[]): string {
    const labels = new Set(reasons.map((reason) => reason.label));
    if (labels.has('storm')) {
        return 'It attracts bug fixes: read its recent fix commits and make sure its tests run before anyone edits it today.';
    }
    if (labels.has('orphaned')) {
        return 'Nobody active knows it: have someone read it and its tests now, before a change forces it.';
    }
    if (labels.has('in a cycle')) {
        return 'Do not add imports inside its cycle; look for the dependency to invert.';
    }
    if (labels.has('one owner')) {
        return 'Only one person knows it: pair a second reviewer on its next change.';
    }
    if (labels.has('hub')) {
        return 'Many modules depend on it: keep its exported API stable and review changes to it carefully.';
    }
    if (labels.has('rain') || labels.has('recent burst')) {
        return 'It keeps changing: keep diffs focused to avoid conflicts, and check the latest burst for regressions.';
    }
    return 'Have a look at it before it grows.';
}

export function fileItems(inputs: BriefingInputs, recentFrames: number): Draft[] {
    const signals = new FileSignals();
    addForecastSignals(signals, inputs.forecast);
    addSmellSignals(signals, inputs.graph);
    addHistorySignals(signals, inputs.movie, inputs.records, recentFrames);
    const records = new Map(inputs.records.map((record) => [normalizePath(record.relativePath), record]));
    const drafts: Draft[] = [];
    for (const [path, found] of signals.byPath) {
        const reasons = [...found, ...metricReasons(records.get(path))].sort(byWeight);
        const sources = sourcesOf(reasons);
        const analyses = sources.filter((source) => source !== 'metrics').length;
        // Convergence: each extra analysis pointing at the same file adds 1.
        const score = round1(reasons.reduce((sum, reason) => sum + reason.weight, 0) + Math.max(0, analyses - 1));
        const forecastLabel = reasons.find((reason) => reason.source === 'forecast')?.label;
        drafts.push({
            id: `file:${path}`,
            kind: 'file',
            title: path,
            score,
            sources,
            reasons,
            advice: fileAdvice(reasons),
            path,
            related: [],
            xrMode: forecastLabel || sources.includes('knowledge') ? 'forecast' : sources[0] === 'smells' ? 'dependency-graph' : sources[0] === 'history' ? 'evolution' : null,
        });
    }
    return drafts;
}
