import type { BranchMetricsReport } from '../metrics/branchMetricsDelta';

/**
 * Alternative futures (#997): before a big change, the agent implements it
 * in several ways at once, each in its own disposable git worktree, and
 * Code-XR compares the results by their measured impact so the person adopts
 * one. These are the records both hosts and the analysis server share; a
 * session is stored as JSON in the repository's git common directory
 * (futuresStore.ts). Pure types and constants, no I/O.
 */

export const FUTURES_SESSION_VERSION = 1;
/** At least two alternatives (otherwise there is nothing to compare), at most four (CPU, tokens, a readable table). */
export const FUTURES_MIN = 2;
export const FUTURES_MAX = 4;
/** The longest task description accepted, in characters. */
export const FUTURES_MAX_TASK_LENGTH = 8000;

/** How one alternative should approach the task. */
export interface FutureStrategy {
    /** Lowercase slug, unique within a session. */
    readonly id: string;
    /** Short human name ("Minimal change"). */
    readonly label: string;
    /** The instruction added to the task for this alternative. */
    readonly brief: string;
}

/**
 * - `pending`: planned, not started;
 * - `preparing`: its worktree is being created;
 * - `running`: the agent is working;
 * - `measuring`: committing the result, measuring it and running the tests;
 * - `ready`: measured, can be adopted;
 * - `failed`: the agent or a step failed (`error` says why);
 * - `cancelled`: stopped by the person;
 * - `adopted`: merged into the person's branch;
 * - `discarded`: its worktree and branch were removed.
 */
export type FutureStatus = 'pending' | 'preparing' | 'running' | 'measuring' | 'ready' | 'failed' | 'cancelled' | 'adopted' | 'discarded';

export interface FutureTestRun {
    readonly command: string;
    readonly passed: boolean;
    /** Null when the command could not start or was stopped by the timeout. */
    readonly exitCode: number | null;
    readonly durationMs: number;
    /** The last lines of its output, at most a few KB. */
    readonly outputTail: string;
}

export interface FutureRecord {
    /** "A", "B", "C" or "D": how the person refers to it. */
    readonly id: string;
    readonly strategy: FutureStrategy;
    readonly status: FutureStatus;
    /** The disposable branch (`codexr/agent/...`); null before the worktree exists. */
    readonly branch: string | null;
    /** Top of its worktree. */
    readonly worktreePath: string | null;
    /** Where the agent runs (the worktree plus the project's sub-folder). */
    readonly cwd: string | null;
    /** The agent's own session id (a Claude Code session), to reopen the chat. */
    readonly agentSessionId: string | null;
    /** The host's chat that drives it, when the host has chats (the IDE). */
    readonly chatId: string | null;
    /** The agent's last message, shortened. */
    readonly summary: string | null;
    /** The commit holding the agent's work on its branch; null when it changed nothing. */
    readonly commit: string | null;
    readonly report: BranchMetricsReport | null;
    readonly tests: FutureTestRun | null;
    /** What the agent was last seen doing ("Editing src/a.ts"). */
    readonly activity: string | null;
    readonly costUsd: number | null;
    readonly error: string | null;
    /** Milliseconds since the epoch. */
    readonly startedAt: number | null;
    readonly finishedAt: number | null;
}

/**
 * - `running`: at least one future is still working;
 * - `ready`: every future finished (some may have failed);
 * - `adopted`: one future was merged and every worktree removed;
 * - `discarded`: every worktree removed, nothing merged.
 */
export type FuturesSessionStatus = 'running' | 'ready' | 'adopted' | 'discarded';

export type FuturesHost = 'ide' | 'vscode';

export interface FuturesSession {
    readonly version: typeof FUTURES_SESSION_VERSION;
    /** `f` + time + random, a safe folder and file name. */
    readonly id: string;
    readonly task: string;
    readonly host: FuturesHost;
    readonly status: FuturesSessionStatus;
    /** Top of the main work tree. */
    readonly repoRoot: string;
    /** The folder the person opened (may be a sub-folder of repoRoot). */
    readonly projectRoot: string;
    /** Every future starts from this commit (HEAD when the session began). */
    readonly baseCommit: string;
    /** The branch checked out when the session began; null on a detached HEAD. */
    readonly baseBranch: string | null;
    /** Run in each worktree after the agent finished; null for none. */
    readonly testCommand: string | null;
    readonly futures: readonly FutureRecord[];
    readonly adoptedFutureId: string | null;
    /** The main tree had uncommitted changes, which the futures do not have. */
    readonly baseDirty: boolean;
    readonly createdAt: number;
    readonly updatedAt: number;
}

/** Whether a future can still change (the orchestrator is working on it). */
export function isFutureActive(status: FutureStatus): boolean {
    return status === 'pending' || status === 'preparing' || status === 'running' || status === 'measuring';
}

/** Whether a future finished with a result that can be adopted. */
export function isFutureAdoptable(future: FutureRecord): boolean {
    return future.status === 'ready' && future.branch !== null && future.commit !== null;
}

/**
 * Whether a future's result belongs in the comparison: ready or adopted, or
 * discarded after it was measured (#1063: adopting one future discards the
 * others, and the comparison that led to the choice must stay readable).
 */
export function isFutureComparable(future: FutureRecord): boolean {
    if (future.status === 'adopted' || isFutureAdoptable(future)) {
        return true;
    }
    return future.status === 'discarded' && future.commit !== null && future.report !== null;
}

/** The session status that follows from its futures (an adopted or discarded session stays so). */
export function deriveSessionStatus(session: Pick<FuturesSession, 'status' | 'futures'>): FuturesSessionStatus {
    if (session.status === 'adopted' || session.status === 'discarded') {
        return session.status;
    }
    return session.futures.some((future) => isFutureActive(future.status)) ? 'running' : 'ready';
}
