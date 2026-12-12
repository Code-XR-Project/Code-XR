/**
 * #1004: alternative futures in the IDE, as they cross the IPC boundary.
 * The planning, the run, the comparison and the store are the shared core's
 * (`@codexr/core/futures/*`, #997); the main process runs one
 * `FuturesController` per repository with IDE ports (one normal Claude Code
 * chat per future, in the future's own worktree) and hands the renderer this
 * view of the session: no absolute path (worktrees, repository) ever crosses,
 * only ids, labels, numbers and repository-relative file paths.
 */

import type { FuturesComparison } from '@codexr/core/futures/futuresCompare';
import type { FutureStatus, FuturesSessionStatus } from '@codexr/core/futures/futuresModels';

export type { CriterionResult, FutureRow, FuturesComparison, FuturesSuggestion } from '@codexr/core/futures/futuresCompare';
export type { FutureStatus, FuturesSessionStatus } from '@codexr/core/futures/futuresModels';

/** One strategy as the start form edits it. */
export interface FutureStrategyInput {
    readonly label: string;
    readonly brief: string;
}

/** What the page sends to start a session; main validates every field. */
export interface FuturesStartInput {
    readonly task: string;
    readonly strategies: readonly FutureStrategyInput[];
    /** Run in each worktree after its agent finished; empty or null for none. */
    readonly testCommand: string | null;
}

/** One changed file of a future (repository-relative path). */
export interface FutureFileView {
    readonly path: string;
    readonly status: 'added' | 'modified' | 'deleted' | 'renamed';
    /** Change in cyclomatic complexity; null when the file was not measured. */
    readonly complexityDelta: number | null;
}

export interface FutureTestsView {
    readonly passed: boolean;
    readonly exitCode: number | null;
    readonly durationMs: number;
    readonly outputTail: string;
}

export interface FutureView {
    /** "A".."D". */
    readonly id: string;
    readonly label: string;
    readonly brief: string;
    readonly status: FutureStatus;
    /** What its agent is doing now ("Editing src/a.ts"), or null. */
    readonly activity: string | null;
    /** Its agent asks for a permission in its chat. */
    readonly waitingForPermission: boolean;
    /** The IDE chat that drives it (open it with `agentSessions`), when there is one. */
    readonly chatId: string | null;
    /** Its branch (`codexr/agent/...`), for the person's reference. */
    readonly branch: string | null;
    /** Its commit on that branch, shortened. */
    readonly commit: string | null;
    readonly summary: string | null;
    readonly error: string | null;
    readonly tests: FutureTestsView | null;
    readonly files: readonly FutureFileView[];
    readonly costUsd: number | null;
    readonly startedAt: number | null;
    readonly finishedAt: number | null;
}

export interface FuturesSessionView {
    readonly id: string;
    readonly task: string;
    readonly status: FuturesSessionStatus;
    readonly host: 'ide' | 'vscode';
    /** Short base commit and its branch. */
    readonly baseCommit: string;
    readonly baseBranch: string | null;
    readonly testCommand: string | null;
    /** The project had uncommitted changes the futures do not have. */
    readonly baseDirty: boolean;
    readonly adoptedFutureId: string | null;
    readonly futures: readonly FutureView[];
    readonly comparison: FuturesComparison;
    /** This IDE window runs it (Cancel all works); false for a stored session. */
    readonly live: boolean;
    readonly createdAt: number;
    readonly updatedAt: number;
}

export interface FuturesAvailability {
    readonly ok: boolean;
    /** Why a session cannot start here, when `ok` is false. */
    readonly reason: 'no-folder' | 'restricted' | 'not-git' | 'no-agent' | 'unavailable' | null;
    readonly message: string | null;
}

export interface FuturesBoardState {
    readonly availability: FuturesAvailability;
    /** The repository's latest session, or null. */
    readonly session: FuturesSessionView | null;
    /** The core's three default strategies, to prefill the start form. */
    readonly defaultStrategies: readonly FutureStrategyInput[];
}

export interface FuturesAdoptResult {
    readonly state: FuturesBoardState;
    /** The branch the future was merged into, and the merge commit (shortened). */
    readonly into: string | null;
    readonly commit: string | null;
}

export interface FuturesApi {
    state(): Promise<FuturesBoardState>;
    start(input: FuturesStartInput): Promise<FuturesBoardState>;
    cancel(): Promise<FuturesBoardState>;
    adopt(futureId: string): Promise<FuturesAdoptResult>;
    discard(): Promise<FuturesBoardState>;
    onDidChange(listener: (state: FuturesBoardState) => void): () => void;
}

export const FUTURES_IPC_CHANNELS = {
    futuresState: 'codexr:futures:state',
    futuresStart: 'codexr:futures:start',
    futuresCancel: 'codexr:futures:cancel',
    futuresAdopt: 'codexr:futures:adopt',
    futuresDiscard: 'codexr:futures:discard',
} as const;

export const FUTURES_IPC_EVENTS = {
    futuresChanged: 'codexr:futures:changed',
} as const;

/** The editor tab of the Futures board. */
export const FUTURES_TAB_ID = 'futures:project';

/** The analysis id of the XR scene's futures mode (the shared core's, #1002). */
export const FUTURES_SCENE_MODE = 'futures';

/** At least two futures, at most four (the core's FUTURES_MIN / FUTURES_MAX). */
export const FUTURES_MIN_STRATEGIES = 2;
export const FUTURES_MAX_STRATEGIES = 4;
export const FUTURES_MAX_TASK = 8000;
export const FUTURES_MAX_LABEL = 48;
export const FUTURES_MAX_BRIEF = 1200;
export const FUTURES_MAX_TEST_COMMAND = 500;
