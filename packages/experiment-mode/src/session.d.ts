/** Experiment mode: declarations of session.js (see the module comment there). */

import type { ConditionFeature, ExperimentProtocol, QuestionnaireId, TaskAnswer } from './protocol';
import type { StudyGroup } from './counterbalance';

export type SessionPhase =
    | 'consent' | 'declined' | 'intro' | 'block-intro' | 'task' | 'questionnaire' | 'final-questionnaire' | 'done' | 'withdrawn';

/** Environment events a host reports while a session runs. */
export type EnvKind =
    | 'agent.prompt' | 'agent.turnEnd' | 'scene.opened' | 'scene.shown' | 'scene.hidden'
    | 'xr.entered' | 'xr.exited' | 'file.opened' | 'test.run' | 'condition.violation';

export interface TaskCounters {
    /** Prompts sent to an AI agent while the task was on screen (their text is never kept). */
    readonly agentPrompts: number;
    readonly agentPromptChars: number;
    readonly agentTurns: number;
    /** Code-XR analyses (scenes) opened. */
    readonly sceneOpens: number;
    /** Time the XR scene was visible on screen. */
    readonly sceneVisibleMs: number;
    /** Immersive sessions (headset) entered. */
    readonly xrEntries: number;
    readonly fileOpens: number;
    readonly testRuns: number;
    /** Uses of a feature the condition turns off. */
    readonly violations: number;
}

export interface TaskRecord {
    readonly taskId: string;
    readonly blockIndex: number;
    /** 1-based position inside its block. */
    readonly order: number;
    readonly conditionId: string;
    readonly set: string;
    readonly status: 'active' | 'answered' | 'skipped' | 'timeout' | 'aborted';
    /** Milliseconds since consent. */
    readonly shownAt: number;
    readonly endedAt: number | null;
    readonly durationMs: number | null;
    /** Duration without pauses. */
    readonly activeMs: number | null;
    readonly pausedMs: number;
    readonly answer: string | null;
    readonly confidence: number | null;
    readonly correct: boolean | null;
    readonly score: number | null;
    readonly counters: TaskCounters;
}

export interface QuestionnaireEntry {
    readonly responses: Readonly<Record<string, unknown>>;
    readonly score: number | null;
    readonly at: number;
}

export interface SessionBlock {
    readonly conditionId: string;
    readonly taskSetIds: readonly string[];
    readonly taskIds: readonly string[];
    readonly startedAt: number | null;
    readonly endedAt: number | null;
    readonly questionnaires: Readonly<Partial<Record<QuestionnaireId, QuestionnaireEntry>>>;
}

export interface SessionEvent {
    /** Milliseconds since consent. */
    readonly t: number;
    readonly kind: string;
    readonly block: number | null;
    readonly task: string | null;
    readonly data?: Readonly<Record<string, unknown>>;
}

export interface SessionState {
    readonly format: 'codexr-experiment-session';
    readonly formatVersion: 1;
    readonly id: string;
    /** The protocol as it was run. */
    readonly protocol: ExperimentProtocol;
    readonly participantId: string;
    readonly group: { readonly index: number; readonly label: string };
    readonly host: string;
    readonly hostVersion: string | null;
    /** Date only (YYYY-MM-DD). */
    readonly createdAt: string;
    readonly phase: SessionPhase;
    readonly consent: { readonly accepted: boolean; readonly statements: number } | null;
    /** Host epoch ms the relative times count from (consent, once given). */
    readonly clockStart: number;
    readonly blocks: readonly SessionBlock[];
    readonly cursor: { readonly block: number; readonly task: number; readonly questionnaire: number };
    readonly tasks: Readonly<Record<string, TaskRecord>>;
    readonly sessionQuestionnaires: Readonly<Partial<Record<QuestionnaireId, QuestionnaireEntry>>>;
    readonly paused: { readonly since: number } | null;
    readonly pausedTotalMs: number;
    readonly sceneVisibleSince: number | null;
    readonly aborted: boolean;
    readonly events: readonly SessionEvent[];
}

export type SessionAction =
    | { readonly type: 'consent'; readonly accepted: boolean; readonly statementsAccepted: number }
    | { readonly type: 'continue' }
    | { readonly type: 'answer'; readonly value: string; readonly confidence?: number | null }
    | { readonly type: 'skip' }
    | { readonly type: 'timeout' }
    | { readonly type: 'questionnaire'; readonly id: QuestionnaireId; readonly responses: Readonly<Record<string, unknown>> }
    | { readonly type: 'pause' }
    | { readonly type: 'resume' }
    | { readonly type: 'env'; readonly kind: EnvKind; readonly data?: Readonly<Record<string, unknown>> }
    | { readonly type: 'withdraw' }
    | { readonly type: 'abort' };

export declare const SESSION_FORMAT: 'codexr-experiment-session';
export declare const SESSION_FORMAT_VERSION: 1;
export declare const ENV_FIELDS: Readonly<Record<EnvKind, readonly string[]>>;
export declare function createSession(options: { id: string; protocol: ExperimentProtocol; participantId: string; group: StudyGroup; host: string; hostVersion?: string; now: number }): SessionState;
export declare function isRecording(state: SessionState): boolean;
export declare function shouldPersist(state: SessionState): boolean;
export declare function currentConditionId(state: SessionState): string | null;
export declare function featureAllowed(state: SessionState, feature: ConditionFeature): boolean;
export declare function currentTask(state: SessionState): TaskRecord | null;
export declare function hasGroundTruth(answer: TaskAnswer): boolean;
export declare function reduceSession(state: SessionState, action: SessionAction, now: number): SessionState;
export declare function remainingMs(state: SessionState, now: number): number | null;
export declare function currentQuestionnaire(state: SessionState): QuestionnaireId | null;
