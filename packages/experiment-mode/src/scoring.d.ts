/** Experiment mode: declarations of scoring.js (see the module comment there). */

import type { TaskAnswer } from './protocol';

export interface AnswerScore {
    /** Null when the task has no ground truth. */
    readonly correct: boolean | null;
    /** 0-1; null when the task has no ground truth. */
    readonly score: number | null;
}

export declare function normalizeAnswer(text: string): string;
export declare function listItems(text: string): string[];
export declare function scoreAnswer(answer: TaskAnswer, given: string): AnswerScore;
