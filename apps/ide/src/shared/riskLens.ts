/**
 * #641: the risk lens (#637) as it crosses the IPC boundary: one file's
 * Code-XR risk, computed in the main process from the shared assessment
 * (`@codexr/core/agent-context/riskLens`) and shown by the renderer as a
 * CodeLens on line 1 and a quick pick.
 */
import { isFeaturePaused } from './pausedFeatures.ts';
export interface RiskLensFinding {
    /** Codicon and a few words: "$(sync) In a dependency cycle". */
    readonly label: string;
    /** The full reason. */
    readonly why: string;
}

export interface RiskLensInfo {
    /** The file, relative to the analysed folder. */
    readonly path: string;
    readonly level: 'HIGH' | 'MEDIUM' | 'LOW';
    /** "$(zap) High risk · Storm: 41% bug-fix · in a dependency cycle · why?" */
    readonly title: string;
    readonly tooltip: string;
    readonly findings: readonly RiskLensFinding[];
    /** "Before editing" precautions. */
    readonly advice: readonly string[];
    /** What the analysis does not have yet. */
    readonly missing: readonly string[];
    /** "Ask agent about this risk": the whole briefing, for the chat composer. */
    readonly prompt: string;
    /** The briefing in Markdown. */
    readonly markdown: string;
}

/**
 * The analysis a reveal opens first: the Code Forecast (#637, the risk lens),
 * the dependency graph or the project evolution (#646, the briefing's cycle
 * items and history events).
 */
export const REVEAL_SCENE_MODES = ['forecast', 'dependency-graph', 'evolution'] as const;
export type RevealSceneMode = (typeof REVEAL_SCENE_MODES)[number];

/** The options `revealInScene` accepts from the renderer. */
export interface RevealInSceneRequestOptions {
    readonly mode?: RevealSceneMode;
    /** #646: with `mode: 'forecast'`, start the Briefing tour instead of focusing the file (the briefing's "Tour in XR"). */
    readonly tour?: true;
    /** #1013: with `mode: 'forecast'`, the team ghosts: the Team layer, its replay or the newcomer tour (no file needed). */
    readonly team?: TeamSceneAction;
}

export const TEAM_SCENE_ACTIONS = ['show', 'replay', 'tour'] as const;
export type TeamSceneAction = (typeof TEAM_SCENE_ACTIONS)[number];

export function isRevealSceneMode(value: unknown): value is RevealSceneMode {
    return typeof value === 'string' && (REVEAL_SCENE_MODES as readonly string[]).includes(value);
}

/** Validates the options of a reveal that came over IPC (anything else is dropped; `tour` and `team` only with the forecast). */
export function toRevealOptions(value: unknown): RevealInSceneRequestOptions {
    const record = value && typeof value === 'object' ? value as { mode?: unknown; tour?: unknown; team?: unknown } : {};
    const mode = record.mode;
    if (!isRevealSceneMode(mode)) {
        return {};
    }
    // #1113: Code Forecast is paused: the file is shown in the analysis that is open, and a tour or team request is dropped.
    if (mode === 'forecast' && isFeaturePaused('forecast')) {
        return {};
    }
    const team = TEAM_SCENE_ACTIONS.find((action) => action === record.team);
    if (mode === 'forecast' && team) {
        return { mode, team };
    }
    return mode === 'forecast' && record.tour === true ? { mode, tour: true } : { mode };
}

/** Validates a risk lens answer read back in the renderer (a defensive copy of the fields it uses). */
export function isRiskLensInfo(value: unknown): value is RiskLensInfo {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record['path'] === 'string' && typeof record['title'] === 'string' && typeof record['prompt'] === 'string'
        && Array.isArray(record['findings']) && Array.isArray(record['advice']);
}
