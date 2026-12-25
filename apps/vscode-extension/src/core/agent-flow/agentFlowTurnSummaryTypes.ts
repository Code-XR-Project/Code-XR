/**
 * The shape of a turn summary (#1127, docs/agent-flow/turn-summary.md), the
 * optional `summary` of an `AgentFlowTurn`. Types only, zero imports;
 * re-exported by agentFlowModels.ts, computed by agentFlowTurnSummary.ts.
 */

/** A test run's result: `none` while it runs or when nothing says. */
export type AgentFlowTestResult = 'pass' | 'fail' | 'none' | 'unknown';

/** One test command a turn ran (an execute step `isTestCommand` recognises). */
export interface AgentFlowTurnTestRun {
    seq: number;
    command: string;
    result: AgentFlowTestResult;
}

/** One changed file of a turn summary. */
export interface AgentFlowTurnFileChange {
    /** Index into `files` (a moved file: its new path). */
    file: number;
    change: 'created' | 'edited' | 'deleted' | 'moved';
    /** A moved file: index of the path it came from. */
    from?: number;
    /** Diff lines of the turn's single-file writes to it, when known. */
    added?: number;
    removed?: number;
    /** Function floors built, taken down and rewritten (names capped), when the file's functions are known. */
    floors?: {
        added: string[];
        removed: string[];
        changed: string[];
        counts: { added: number; removed: number; changed: number };
    };
}

/** The summary card of a turn: the net change it made, its tests and its time. */
export interface AgentFlowTurnSummary {
    /** The turn has ended (endedAt set, or a later turn started). */
    closed: boolean;
    /** File indexes, net over the turn (a file created and removed again is in none). */
    created: number[];
    edited: number[];
    deleted: number[];
    /** [from, to] file indexes. */
    moved: Array<[number, number]>;
    /** One row per changed file: created, moved, edited, deleted. */
    files: AgentFlowTurnFileChange[];
    /** Floor totals over the changed files whose functions are known, null when none are. */
    floors: { added: number; removed: number; changed: number } | null;
    /** Sum of the write steps' diff counts, null when no write knew them. */
    linesAdded: number | null;
    linesRemoved: number | null;
    /** Test runs, oldest first (the latest few when there were many: `testRuns` counts them all). */
    tests: AgentFlowTurnTestRun[];
    testRuns: number;
    /** The last finished test run's result, `none` without one. */
    testResult: AgentFlowTestResult;
    /** Failed steps of the turn (any kind). */
    failures: number;
    steps: number;
    durationMs: number;
}
