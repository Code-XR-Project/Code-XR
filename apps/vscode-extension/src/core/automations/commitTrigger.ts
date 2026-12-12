/**
 * #950 (M10): which HEAD moves count as a commit. A host watches the
 * repository's HEAD and hands each move here with the parents of both
 * commits; only a new commit on top of the old HEAD (a commit, a merge, an
 * amend) fires the commit and metric automations. Switching branches,
 * resetting, pulling someone else's history or the first look at a
 * repository do not: the person did not just commit.
 */

export type HeadChange =
    /** HEAD did not move (or there is no HEAD yet). */
    | 'none'
    /** The first HEAD the host saw: nothing to compare with. */
    | 'initial'
    /** A new commit whose first parent is the old HEAD. */
    | 'commit'
    /** A merge commit with the old HEAD among its parents. */
    | 'merge'
    /** `commit --amend` (or a rewrite of the last commit): same parents as the old HEAD. */
    | 'amend'
    /** Anything else: a checkout, a reset, a rebase, a fast-forward pull. */
    | 'switch';

export interface HeadMove {
    readonly previous: string | null;
    readonly current: string | null;
    /** Parents of `current`, first parent first. */
    readonly currentParents: readonly string[];
    /** Parents of `previous` (for an amend); empty when unknown. */
    readonly previousParents?: readonly string[];
}

export function classifyHeadChange(move: HeadMove): HeadChange {
    const { previous, current, currentParents } = move;
    if (!current || current === previous) {
        return 'none';
    }
    if (!previous) {
        return 'initial';
    }
    if (currentParents[0] === previous) {
        return currentParents.length > 1 ? 'merge' : 'commit';
    }
    if (currentParents.length > 1 && currentParents.includes(previous)) {
        return 'merge';
    }
    return sameParents(move.previousParents ?? [], currentParents) ? 'amend' : 'switch';
}

function sameParents(before: readonly string[], after: readonly string[]): boolean {
    return before.length > 0 && before.length === after.length && before.every((parent, index) => parent === after[index]);
}

/** Whether a HEAD change fires commit and metric automations. */
export function firesCommitTriggers(change: HeadChange): boolean {
    return change === 'commit' || change === 'merge' || change === 'amend';
}

/** The commit a run names: `1a2b3c4 Subject line`. */
export function commitLabel(sha: string, subject: string): string {
    const line = subject.split(/\r?\n/)[0]?.trim() ?? '';
    return line ? `${sha.slice(0, 7)} ${line.slice(0, 120)}` : sha.slice(0, 7);
}
