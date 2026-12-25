/**
 * The lines of a file a step wrote or read, as the trace events carry them
 * for the function floors (agentFlowFloors.ts).
 */

/**
 * One hunk of an edit, in the file's line numbers before (`old*`) and after
 * (`new*`) the step, 1-based, as a unified diff states it (context included).
 * `added` lists the runs of lines it introduced and `removedAt` where it took
 * lines out (both in the new numbering); without them the whole new range
 * counts as written.
 */
export interface AgentTraceHunk {
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    added?: Array<[number, number]>;
    removedAt?: number[];
    /** Runs of lines the edit left alone, as [old line, new line, count]. */
    kept?: Array<[number, number, number]>;
    /** Functions the added lines define, as [name, line] (new numbering): best effort, any language. */
    addedDefs?: Array<[string, number]>;
    /** Functions the removed lines defined, as [name, removal point] (new numbering). */
    removedDefs?: Array<[string, number]>;
}

/**
 * Which lines of a file a step wrote (`hunks`) or looked at (`start`..`end`, a Read
 * with an offset): they light the floors. Without them the whole building is lit.
 */
export interface AgentTraceLineTouch {
    path: string;
    hunks?: AgentTraceHunk[];
    start?: number;
    end?: number;
    /** Identifiers on the removed lines (capped): a function whose signature was added is new unless named here (then it was rewritten). */
    removedIdentifiers?: string[];
}
