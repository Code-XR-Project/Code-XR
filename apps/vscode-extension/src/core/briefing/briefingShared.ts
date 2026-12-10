import type { ForecastDataset, ForecastKnowledge } from '../forecast/forecastModels';
import type { EvolutionAnomaly } from '../history/evolutionAnomalies';
import type { BriefingGraph, BriefingItem, BriefingItemKind, BriefingLevel, BriefingMovie, BriefingReason, BriefingRecord, BriefingSource, BriefingXrMode } from './briefingModels';

/**
 * Helpers the Project briefing (#646) shares between its file items
 * (fileItems.ts), its project-level items (projectBriefing.ts), the text and
 * the page: path spelling, plural words, the labels of the sources and modes.
 */

export const SOURCE_ORDER: readonly BriefingSource[] = ['forecast', 'knowledge', 'smells', 'history', 'metrics'];
export const KIND_ORDER: readonly BriefingItemKind[] = ['file', 'cycle', 'author', 'event'];

export const percent = (value: number): string => `${Math.round(value * 100)}%`;
export const plural = (count: number, word: string, many = `${word}s`): string => `${count} ${count === 1 ? word : many}`;
export const round1 = (value: number): number => Math.round(value * 10) / 10;

export const normalizePath = (value: string | undefined): string => (value ?? '').replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');

export function briefingLevel(score: number): BriefingLevel {
    return score >= 6 ? 'HIGH' : score >= 3 ? 'MEDIUM' : 'LOW';
}

export function joinNames(names: readonly string[]): string {
    return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function numeric(record: BriefingRecord | undefined, key: string): number | null {
    const value = record?.[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Whether the bug-fix model lost to its naive baseline (the risk lens' "weaker" verdict). */
export function weakFixModel(forecast: ForecastDataset): boolean {
    const backtest = forecast.models?.fix.backtest;
    if (!backtest || typeof backtest.auc !== 'number') {
        return false;
    }
    const beats = backtest.auc >= (backtest.baseline.auc ?? 0.5) + 0.02 && backtest.precisionAt10 >= backtest.baseline.precisionAt10;
    return !beats && backtest.auc < 0.6;
}

export function authorName(knowledge: ForecastKnowledge, index: number): string {
    const author = knowledge.authors[index];
    return author ? `${author.name} (${author.initials})` : 'an unknown author';
}

/**
 * Whether "one active owner" says something about a file: not when most of
 * the project has a single active owner (a one-person project), where the
 * truck-factor item already says it once instead of on every card.
 */
export function singleOwnerIsNews(knowledge: ForecastKnowledge): boolean {
    return knowledge.singleOwner <= knowledge.files / 2;
}

/** A node's display path: its relative path for a project file, else its label or id. */
export function nodePathOf(graph: BriefingGraph, id: string): string {
    const node = graph.nodes.find((candidate) => candidate.id === id);
    return node?.relativePath ? normalizePath(node.relativePath) : node?.label ?? id;
}

export function fileNodePath(graph: BriefingGraph, id: string): string | null {
    const node = graph.nodes.find((candidate) => candidate.id === id);
    return node?.relativePath ? normalizePath(node.relativePath) : null;
}

/** A cycle's loop as paths, closed once. */
export function cycleLoopText(graph: BriefingGraph, loop: readonly string[]): string {
    const closed = loop.length > 1 && loop[loop.length - 1] === loop[0] ? loop : [...loop, loop[0]];
    return closed.map((id) => nodePathOf(graph, id)).join(' -> ');
}

export const CYCLE_WEIGHT: Readonly<Record<string, number>> = { high: 3, medium: 2, low: 1 };

/** An anomaly's files as relative paths of the analysis (the movie anchors them; data.json does not). */
export function anomalyPaths(anomaly: EvolutionAnomaly, records: readonly BriefingRecord[]): string[] {
    return anomaly.files.map((file) => {
        const spelled = file.replace(/\\/g, '/');
        const match = records.find((record) => normalizePath(spelled) === record.relativePath || spelled.endsWith(`/${record.relativePath}`));
        return match ? match.relativePath : normalizePath(spelled);
    });
}

export function isRecentFrame(movie: BriefingMovie, frameIndex: number, recentFrames: number): boolean {
    return frameIndex >= movie.frames.length - recentFrames;
}

export function frameWhenText(movie: BriefingMovie, frameIndex: number): string {
    const frame = movie.frames[frameIndex];
    return [frame?.date, frame?.label].filter(Boolean).join(' ') || `snapshot ${frameIndex + 1}`;
}

export const KIND_WORDS: Readonly<Record<string, string>> = {
    'churn-burst': 'Churn burst',
    'complexity-spike': 'Complexity spike',
    'file-growth': 'File growth',
    'file-count-jump': 'File-count jump',
    'mass-delete': 'Mass delete',
    'mass-rename': 'Mass rename',
};

export function anomalyKindText(kind: string): string {
    return KIND_WORDS[kind] ?? kind;
}

export function sourcesOf(reasons: readonly BriefingReason[]): BriefingSource[] {
    const weightOf = (source: BriefingSource): number => reasons.filter((reason) => reason.source === source).reduce((sum, reason) => sum + reason.weight, 0);
    return SOURCE_ORDER.filter((source) => weightOf(source) > 0)
        .sort((a, b) => weightOf(b) - weightOf(a) || SOURCE_ORDER.indexOf(a) - SOURCE_ORDER.indexOf(b));
}

export type Draft = Omit<BriefingItem, 'rank' | 'level'>;

/** The source of an item's mode, as the scene names it. */
export const XR_MODE_LABELS: Readonly<Record<BriefingXrMode, string>> = {
    forecast: 'Code Forecast',
    'dependency-graph': 'Dependency graph',
    evolution: 'Project evolution',
};

export const SOURCE_LABELS: Readonly<Record<BriefingSource, string>> = {
    forecast: 'Forecast',
    knowledge: 'Knowledge',
    smells: 'Architecture',
    history: 'History',
    metrics: 'Metrics',
};

