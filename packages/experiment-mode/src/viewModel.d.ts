/** Experiment mode: declarations of viewModel.js (see the module comment there). */

import type { ExperimentProtocol, StudyDesign } from './protocol';
import type { QuestionnaireDefinition } from './questionnaires';
import type { SessionAction, SessionPhase, SessionState } from './session';

export interface ParticipantViewModel {
    readonly mode: 'session';
    readonly key: string;
    /** The key without the pause: a rebuild at the same place keeps the answers being filled in. */
    readonly place: string;
    readonly language: 'en' | 'es';
    readonly phase: SessionPhase;
    readonly recording: boolean;
    readonly paused: boolean;
    readonly aborted: boolean;
    readonly participantId: string;
    readonly title: string;
    readonly consent: ExperimentProtocol['consent'];
    readonly introduction: string | null;
    /** The block's condition turns the Code-XR views off. */
    readonly sceneOff: boolean;
    readonly block: { readonly n: number; readonly total: number; readonly title: string; readonly description: string | null } | null;
    readonly task: {
        readonly id: string;
        readonly n: number;
        readonly total: number;
        readonly title: string;
        readonly prompt: string;
        readonly answer: { readonly type: 'choice'; readonly options: readonly string[] } | { readonly type: 'number'; readonly unit: string | null } | { readonly type: 'text' | 'list' | 'open' };
        readonly askConfidence: boolean;
        readonly remainingMs: number | null;
    } | null;
    readonly questionnaire: QuestionnaireDefinition | null;
}

export interface SessionSummary {
    readonly id: string;
    readonly participantId: string;
    readonly protocolId: string;
    readonly protocolVersion: string;
    readonly groupIndex: number;
    readonly groupLabel: string;
    readonly date: string;
    readonly status: 'complete' | 'incomplete' | 'inProgress';
    readonly tasksDone: number;
    readonly tasksTotal: number;
}

export interface SetupViewModel {
    readonly mode: 'setup';
    readonly key: string;
    readonly place: null;
    readonly language: 'en' | 'es';
    readonly protocol: { readonly id: string; readonly version: string; readonly title: string; readonly design: StudyDesign; readonly conditions: readonly string[]; readonly tasks: number; readonly language: 'en' | 'es' } | null;
    readonly protocolSource: string | null;
    readonly protocolErrors: readonly string[];
    readonly groups: readonly { readonly index: number; readonly label: string }[];
    readonly nextGroupIndex: number | null;
    readonly suggestedId: string;
    readonly sessions: readonly SessionSummary[];
    readonly existingIds: readonly string[];
    readonly exampleLanguage: 'en' | 'es';
}

export type ExperimentViewModel = ParticipantViewModel | SetupViewModel;

/** What the view asks its host to do. */
export type ExperimentViewMessage =
    | { readonly type: 'action'; readonly action: SessionAction }
    | { readonly type: 'start'; readonly participantId: string; readonly groupIndex: number | null }
    | { readonly type: 'loadProtocol' }
    | { readonly type: 'saveProtocol' }
    | { readonly type: 'useExample'; readonly language: 'en' | 'es' }
    | { readonly type: 'export' }
    | { readonly type: 'deleteSession'; readonly id: string }
    | { readonly type: 'close' };

export declare function participantViewModel(state: SessionState, now: number): ParticipantViewModel;
export declare function sessionSummary(state: SessionState): SessionSummary;
export declare function setupViewModel(input: { language: 'en' | 'es'; protocol: ExperimentProtocol | null; protocolSource: string | null; protocolErrors: readonly string[]; sessions: readonly SessionSummary[]; suggestedId: string; nextGroupIndex: number | null; exampleLanguage: 'en' | 'es' }): SetupViewModel;
export declare function toViewMessage(raw: unknown): ExperimentViewMessage | null;
