/** Experiment mode: declarations of counterbalance.js (see the module comment there). */

import type { ExperimentProtocol } from './protocol';

export interface StudyBlockPlan {
    readonly conditionId: string;
    readonly taskSetIds: readonly string[];
}

export interface StudyGroup {
    /** 0-based; G1 is index 0. */
    readonly index: number;
    /** For the researcher, e.g. "G2: baseline/A → xr/B". */
    readonly label: string;
    readonly blocks: readonly StudyBlockPlan[];
}

export declare function balancedLatinSquare(n: number): number[][];
export declare function cyclicLatinSquare(n: number): number[][];
export declare function studyGroups(protocol: ExperimentProtocol): StudyGroup[];
export declare function groupForOrdinal(protocol: ExperimentProtocol, ordinal: number): StudyGroup;
export declare function nextGroup(protocol: ExperimentProtocol, usedGroupIndexes: readonly number[]): StudyGroup;
export declare function seededShuffle<T>(items: readonly T[], seed: string): T[];
export declare function participantIdProblem(id: string, existing?: readonly string[]): 'empty' | 'format' | 'needsDigit' | 'taken' | null;
export declare function suggestParticipantId(existing: readonly string[]): string;
