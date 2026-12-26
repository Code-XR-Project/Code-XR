import { normalize } from '../artefacts/readings';
import type { ForecastKnowledge } from '../forecast/forecastModels';
import type { BriefingGraph, BriefingItem, BriefingItemKind, BriefingLevel, BriefingMovie, BriefingReason, BriefingSource } from './briefingModels';
import type { BriefingStrings } from './briefingLocale';

/**
 * Helpers the Project briefing (#646) shares between its file items
 * (fileItems.ts), its project-level items (projectBriefing.ts), the text and
 * the page: orders, plural words, names. What it shares with the agent queries
 * is in core/artefacts/readings.ts.
 */

export const SOURCE_ORDER: readonly BriefingSource[] = ['forecast', 'knowledge', 'smells', 'history', 'metrics'];
export const KIND_ORDER: readonly BriefingItemKind[] = ['file', 'cycle', 'author', 'event'];

export const plural = (count: number, word: string, many = `${word}s`): string => `${count} ${count === 1 ? word : many}`;
export const round1 = (value: number): number => Math.round(value * 10) / 10;

export function briefingLevel(score: number): BriefingLevel {
    return score >= 6 ? 'HIGH' : score >= 3 ? 'MEDIUM' : 'LOW';
}

export function authorName(knowledge: ForecastKnowledge, index: number, t: BriefingStrings): string {
    const author = knowledge.authors[index];
    return author ? `${author.name} (${author.initials})` : t.unknownAuthor;
}

/**
 * Whether "one active owner" says something about a file: not when most of
 * the project has a single active owner (a one-person project), where the
 * truck-factor item already says it once instead of on every card.
 */
export function singleOwnerIsNews(knowledge: ForecastKnowledge): boolean {
    return knowledge.singleOwner <= knowledge.files / 2;
}

export function fileNodePath(graph: BriefingGraph, id: string): string | null {
    const node = graph.nodes.find((candidate) => candidate.id === id);
    return node?.relativePath ? normalize(node.relativePath) : null;
}

export const CYCLE_WEIGHT: Readonly<Record<string, number>> = { high: 3, medium: 2, low: 1 };

export function isRecentFrame(movie: BriefingMovie, frameIndex: number, recentFrames: number): boolean {
    return frameIndex >= movie.frames.length - recentFrames;
}

export function frameWhenText(movie: BriefingMovie, frameIndex: number, t: BriefingStrings): string {
    const frame = movie.frames[frameIndex];
    return [frame?.date, frame?.label].filter(Boolean).join(' ') || t.snapshot(frameIndex + 1);
}

export function anomalyKindText(kind: string, t: BriefingStrings): string {
    return t.anomalyKinds[kind] ?? kind;
}

export function sourcesOf(reasons: readonly BriefingReason[]): BriefingSource[] {
    const weightOf = (source: BriefingSource): number => reasons.filter((reason) => reason.source === source).reduce((sum, reason) => sum + reason.weight, 0);
    return SOURCE_ORDER.filter((source) => weightOf(source) > 0)
        .sort((a, b) => weightOf(b) - weightOf(a) || SOURCE_ORDER.indexOf(a) - SOURCE_ORDER.indexOf(b));
}

export type Draft = Omit<BriefingItem, 'rank' | 'level'>;
