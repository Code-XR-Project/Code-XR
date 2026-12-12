/** Experiment mode: declarations of export.js (see the module comment there). */

import type { SessionState } from './session';

export type ExportFileName = 'sessions.json' | 'tasks.csv' | 'blocks.csv' | 'questionnaires.csv' | 'events.csv' | 'codebook.md' | 'summary.md';
export type ExportBundle = Readonly<Record<ExportFileName, string>>;

export interface BlockMeasures {
    readonly conditionId: string;
    readonly taskSets: string;
    readonly tasks: number;
    readonly answered: number;
    readonly correct: number;
    readonly accuracy: number | null;
    readonly meanScore: number | null;
    readonly totalActiveMs: number | null;
    readonly medianActiveMs: number | null;
    readonly agentPrompts: number;
    readonly sceneVisibleMs: number;
    readonly violations: number;
    readonly sus: number | null;
    readonly tlx: number | null;
    readonly complete: boolean;
}

export declare const TASK_COLUMNS: readonly string[];
export declare const BLOCK_COLUMNS: readonly string[];
export declare const QUESTIONNAIRE_COLUMNS: readonly string[];
export declare const EVENT_COLUMNS: readonly string[];
export declare function csvCell(value: unknown): string;
export declare function exportableSessions(sessions: readonly SessionState[]): SessionState[];
export declare function tasksCsv(sessions: readonly SessionState[]): string;
export declare function blockMeasures(session: SessionState, blockIndex: number): BlockMeasures;
export declare function blocksCsv(sessions: readonly SessionState[]): string;
export declare function questionnairesCsv(sessions: readonly SessionState[]): string;
export declare function eventsCsv(sessions: readonly SessionState[]): string;
export declare function codebookMarkdown(): string;
export declare function summaryMarkdown(sessions: readonly SessionState[]): string;
export declare function exportBundle(sessions: readonly SessionState[]): ExportBundle;
