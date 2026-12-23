import { reviewLines, splitHunks } from '@codexr/core/agent-review/hunkReview';

/**
 * Line diff for agent edits (epic #189, A8): the hunks a proposed change is
 * made of, so the person can accept or reject each one. Pure, used by the
 * renderer's review and by tests.
 */

export interface Hunk {
    /** First replaced line of the original, 0-based. */
    readonly originalStart: number;
    /** How many original lines the hunk replaces (0 for a pure insertion). */
    readonly originalCount: number;
    /** First line of the hunk in the proposed text, 0-based. */
    readonly modifiedStart: number;
    /** The lines that take their place (empty for a pure deletion). */
    readonly lines: readonly string[];
}

/** The hunks that turn `original` into `proposed`, in order: the ones the per-hunk review of the shared core finds. */
export function diffLines(original: string, proposed: string): Hunk[] {
    return splitHunks(original, proposed).map((hunk) => ({
        originalStart: hunk.baseStart,
        originalCount: hunk.baseLines.length,
        modifiedStart: hunk.diskStart,
        lines: hunk.diskLines,
    }));
}

/** The original with only the `accepted` hunks (by index) applied. */
export function applyHunks(original: string, hunks: readonly Hunk[], accepted: ReadonlySet<number>): string {
    const lines = reviewLines(original);
    const out: string[] = [];
    let cursor = 0;
    hunks.forEach((hunk, index) => {
        out.push(...lines.slice(cursor, hunk.originalStart));
        if (accepted.has(index)) {
            out.push(...hunk.lines);
        } else {
            out.push(...lines.slice(hunk.originalStart, hunk.originalStart + hunk.originalCount));
        }
        cursor = hunk.originalStart + hunk.originalCount;
    });
    out.push(...lines.slice(cursor));
    return out.join('\n');
}

/** Gives `proposed` the original's line endings, so a CRLF file stays CRLF. */
export function matchLineEndings(original: string, proposed: string): string {
    const lf = proposed.replace(/\r\n/g, '\n');
    return original.includes('\r\n') ? lf.replace(/\n/g, '\r\n') : lf;
}
