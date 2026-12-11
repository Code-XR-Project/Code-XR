import type { ArchitectureSmellsReport } from '../dependencies/architectureSmells';
import type { ForecastDataset } from '../forecast/forecastModels';
import type { EvolutionAnomaly } from '../history/evolutionAnomalies';
import type { BriefingLocale, BriefingReasonKey, BriefingTrendDirection } from './briefingLocale';

/**
 * The Project briefing (#646): one ranked morning list merging the night's
 * analyses (Code Forecast #618/#626, its Knowledge layer #640, the
 * architecture smells #624, the evolution anomalies #622). These are the
 * shapes it reads and returns; projectBriefing.ts builds it.
 *
 * The inputs are structural on purpose: the agent-context readers
 * (core/agent-context/analysisFiles.ts) return objects that fit them, so the
 * hosts read an analysis once with those readers and hand the result here,
 * and this folder imports nothing from agent-context (agent-context imports
 * it, for `get_project_briefing`). Erasable TypeScript only: the Code-XR IDE
 * strips the types.
 */

/** One data.json record, as far as the briefing reads it. */
export interface BriefingRecord {
    readonly relativePath: string;
    readonly [metric: string]: unknown;
}

export interface BriefingGraphNode {
    readonly id: string;
    readonly relativePath?: string;
    readonly label?: string;
    readonly metrics?: Readonly<Record<string, number | string>>;
}

export interface BriefingGraph {
    readonly nodes: readonly BriefingGraphNode[];
    readonly architectureSmells?: ArchitectureSmellsReport;
}

export interface BriefingMovieFrame {
    readonly label?: string;
    readonly date?: string;
    readonly source?: { readonly commitSha?: string; readonly description?: string };
}

export interface BriefingMovie {
    readonly frames: readonly BriefingMovieFrame[];
    readonly anomalies: readonly EvolutionAnomaly[];
}

/** What the briefing merges; every analysis is optional (null while it does not exist). */
export interface BriefingInputs {
    readonly records: readonly BriefingRecord[];
    readonly forecast: ForecastDataset | null;
    readonly graph: BriefingGraph | null;
    readonly movie: BriefingMovie | null;
}

export interface BriefingOptions {
    /** How many items to return (default 8, clamped to 1..30). */
    readonly limit?: number;
    /** Snapshots at the end of the evolution movie that count as "recent" (default 5). */
    readonly recentFrames?: number;
    /** The language of every word a person reads (N29); default 'en'. Paths and identifiers stay as they are. */
    readonly locale?: BriefingLocale;
}

/** The analysis a reason comes from. */
export type BriefingSource = 'forecast' | 'knowledge' | 'smells' | 'history' | 'metrics';

/** What an item is about. */
export type BriefingItemKind = 'file' | 'cycle' | 'author' | 'event';

export type BriefingLevel = 'HIGH' | 'MEDIUM' | 'LOW';

/** The Code-XR scene mode an item is best seen in. */
export type BriefingXrMode = 'forecast' | 'dependency-graph' | 'evolution';

export interface BriefingReason {
    readonly source: BriefingSource;
    /** The reason's stable id, the same in every locale ("storm", "in a cycle"): what the ranking and the advice read. */
    readonly key: BriefingReasonKey;
    /** Two or three words for a chip ("storm", "in a cycle", "one owner"), in the briefing's locale. */
    readonly label: string;
    /** One sentence, no trailing period. */
    readonly text: string;
    readonly weight: number;
}

export interface BriefingItem {
    /** Stable within one briefing: `file:<path>`, `cycle:<smell id>`, `author:truck-factor`, `event:<frame>:<kind>`. */
    readonly id: string;
    readonly kind: BriefingItemKind;
    /** 1-based, after sorting. */
    readonly rank: number;
    /** A file path, or a short name for the other kinds. */
    readonly title: string;
    readonly score: number;
    readonly level: BriefingLevel;
    /** The distinct analyses that point at this item, strongest first. */
    readonly sources: readonly BriefingSource[];
    /** Heaviest first. */
    readonly reasons: readonly BriefingReason[];
    /** What to do about it today, one sentence. */
    readonly advice: string;
    /** The file "Open" opens, or null. */
    readonly path: string | null;
    /** Other files the item involves (a cycle's members, an event's files). */
    readonly related: readonly string[];
    readonly xrMode: BriefingXrMode | null;
}

export type BriefingHealth = 'calm' | 'watch' | 'act';

/** One line per analysis: what it found, or why it is not there. */
export interface BriefingAnalysisLine {
    readonly source: BriefingSource;
    readonly available: boolean;
    readonly text: string;
}

export interface BriefingHeadline {
    readonly health: BriefingHealth;
    /** "3 things need attention today". */
    readonly title: string;
    /** One sentence naming the strongest items. */
    readonly summary: string;
    /** #654: how the project's health moved ("Truck factor went 3 -> 1 in the last 6 windows (worse)"), when the forecast has a health timeline. */
    readonly trend?: string | null;
    /** Whether that trend is good or bad news (null without one): the page colours it, the tour card too. */
    readonly trendDirection?: BriefingTrendDirection | null;
}

export interface ProjectBriefing {
    /** The language the briefing was written in (N29). */
    readonly locale: BriefingLocale;
    readonly projectName: string;
    /** The forecast's head commit (short), when known. */
    readonly head: string | null;
    readonly headline: BriefingHeadline;
    readonly items: readonly BriefingItem[];
    /** How many items scored before the limit cut. */
    readonly candidates: number;
    readonly analyses: readonly BriefingAnalysisLine[];
    /** The analyses that are missing, in words ("Code Forecast (open the Forecast mode once)"). */
    readonly missing: readonly string[];
}
