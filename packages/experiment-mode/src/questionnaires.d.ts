/** Experiment mode: declarations of questionnaires.js (see the module comment there). */

import type { ExperimentProtocol, QuestionnaireId } from './protocol';

export interface QuestionnaireItem {
    readonly id: string;
    readonly kind: 'likert' | 'slider' | 'choice' | 'comment';
    /** Short name (NASA-TLX subscales). */
    readonly label?: string;
    readonly text: string;
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    /** Labels of the two ends of the scale. */
    readonly anchors?: readonly [string, string];
    readonly options?: readonly string[];
    readonly optional?: boolean;
}

export interface QuestionnaireDefinition {
    readonly id: QuestionnaireId;
    readonly title: string;
    readonly intro: string;
    readonly items: readonly QuestionnaireItem[];
}

export declare function questionnaireDefinition(id: QuestionnaireId, protocol: ExperimentProtocol): QuestionnaireDefinition;
export declare function susScore(responses: Readonly<Record<string, unknown>>): number | null;
export declare function rawTlxScore(responses: Readonly<Record<string, unknown>>): number | null;
export declare function questionnaireComplete(definition: QuestionnaireDefinition, responses: Readonly<Record<string, unknown>>): boolean;
export declare function questionnaireScore(id: QuestionnaireId, responses: Readonly<Record<string, unknown>>): number | null;
