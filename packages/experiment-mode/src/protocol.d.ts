/** Experiment mode: declarations of protocol.js (see the module comment there). */

export type AnswerType = 'choice' | 'number' | 'text' | 'list' | 'open';
export type StudyDesign = 'within' | 'between';
export type StudyLanguage = 'en' | 'es';
export type QuestionnaireId = 'nasa-tlx' | 'sus' | 'preference';
export type ConditionFeature = 'scene' | 'agent';

export type TaskAnswer =
    /** One of the options; `correct` is the right one. */
    | { readonly type: 'choice'; readonly options: readonly string[]; readonly correct?: string }
    /** A number; right when within `tolerance` (default 0) of `correct`. */
    | { readonly type: 'number'; readonly correct?: number; readonly tolerance?: number; readonly unit?: string }
    /** Free text; right when it matches one of `correct` (case, spaces and a leading ./ ignored). */
    | { readonly type: 'text'; readonly correct?: readonly string[] }
    /** Several items, one per line; scored by F1 against `correct`, right when the sets are equal. */
    | { readonly type: 'list'; readonly correct?: readonly string[] }
    /** No ground truth (a think-aloud or an opinion); never scored. */
    | { readonly type: 'open' };

export interface ExperimentTask {
    readonly id: string;
    /** The task set it belongs to. */
    readonly set: string;
    readonly title: string;
    readonly prompt: string;
    readonly answer: TaskAnswer;
    /** Seconds before the task times out; none means no limit. */
    readonly timeLimitSec?: number;
    /** Ask "How sure are you?" (1-5) with the answer. Default true. */
    readonly askConfidence?: boolean;
    /** Researcher notes: how the ground truth was obtained. Never shown to participants. */
    readonly groundTruthSource?: string;
}

export interface ExperimentCondition {
    readonly id: string;
    readonly title: string;
    /** Shown to the participant before the block starts. */
    readonly description?: string;
    /** Features turned off in this condition (the host hides or blocks them); all on by default. */
    readonly features?: Partial<Record<ConditionFeature, boolean>>;
}

export interface ExperimentProtocol {
    readonly schema: 'codexr-experiment-protocol';
    readonly schemaVersion: 1;
    readonly id: string;
    readonly version: string;
    readonly title: string;
    /** Language of the participant's screens (the protocol's own texts are written in it). */
    readonly language: StudyLanguage;
    readonly design: StudyDesign;
    readonly conditions: readonly ExperimentCondition[];
    readonly taskSets: readonly { readonly id: string; readonly title: string }[];
    readonly tasks: readonly ExperimentTask[];
    /** Order of the tasks inside a block: as listed, or shuffled with a seed from the participant id. Default fixed. */
    readonly taskOrder?: 'fixed' | 'shuffled';
    readonly questionnaires?: { readonly afterBlock?: readonly QuestionnaireId[]; readonly afterSession?: readonly QuestionnaireId[] };
    readonly consent: {
        readonly title: string;
        readonly paragraphs: readonly string[];
        /** Each must be ticked before anything is recorded. */
        readonly statements: readonly string[];
        /** Who to contact (researcher, supervisor); shown under the consent text. */
        readonly contact?: string;
    };
    /** Shown once, after consent and before the first block. */
    readonly introduction?: string;
    /** Researcher notes kept with the data (hypotheses, ethics approval reference...). Never shown to participants. */
    readonly notes?: string;
}

export type ProtocolValidation =
    | { readonly ok: true; readonly protocol: ExperimentProtocol }
    | { readonly ok: false; readonly errors: readonly string[] };

export declare const PROTOCOL_SCHEMA: 'codexr-experiment-protocol';
export declare const PROTOCOL_SCHEMA_VERSION: 1;
export declare const ANSWER_TYPES: readonly AnswerType[];
export declare const DESIGNS: readonly StudyDesign[];
export declare const LANGUAGES: readonly StudyLanguage[];
export declare const KNOWN_QUESTIONNAIRES: readonly QuestionnaireId[];
export declare const CONDITION_FEATURES: readonly ConditionFeature[];
export declare function validateProtocol(raw: unknown): ProtocolValidation;
export declare function parseProtocol(text: string): ProtocolValidation;
export declare function tasksOfSet(protocol: ExperimentProtocol, setId: string): ExperimentTask[];
export declare function conditionAllows(protocol: ExperimentProtocol, conditionId: string, feature: ConditionFeature): boolean;
