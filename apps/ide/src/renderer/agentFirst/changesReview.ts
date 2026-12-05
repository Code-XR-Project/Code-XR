import { hunkAtDiskLine, hunkDiskRange, reviewLines, splitHunks, type ReviewHunk } from '@codexr/core/agent-review/hunkReview';
import { formatReviewComments, type ReviewComment } from '@codexr/core/agent-review/reviewComments';
import { t } from '../../shared/i18n/i18n.ts';
import type { ChangedFileView } from '../../shared/agentSession.ts';

/**
 * #521 (O19): the logic of the Changes tab's per-hunk review and line
 * comments, without DOM so it is unit-tested in Node. The hunks come from the
 * core (core/agent-review, shared with the VS Code extension), computed on the
 * same two texts the diff shows; the sidecar recomputes them on its own copy
 * and refuses ids that no longer match. The comments are kept per chat tab
 * until "Send comments" drafts them, as one prompt, in the chat's composer.
 */

export interface DiffSides {
    readonly oldText: string | null;
    readonly newText: string | null;
}

/** The hunks of a file the tab can review part by part (text on both sides), else null (per-file Keep/Undo only). */
export function reviewableHunks(file: Pick<ChangedFileView, 'binary' | 'status'>, sides: DiffSides): ReviewHunk[] | null {
    if (file.binary || file.status !== 'modified' || sides.oldText === null || sides.newText === null) {
        return null;
    }
    return splitHunks(sides.oldText, sides.newText);
}

/** The label of a hunk in the list: where it is on disk and how many lines it adds and removes. */
export function hunkLabel(hunk: ReviewHunk): string {
    const [first, last] = hunkDiskRange(hunk);
    const where = hunk.diskLines.length === 0
        ? t('changes.hunk.removedAt', { line: first })
        : first === last ? t('changes.hunk.line', { line: first }) : t('changes.hunk.lines', { first, last });
    return `${where}  +${hunk.diskLines.length} -${hunk.baseLines.length}`;
}

/** The line a hunk's comment goes on: its first disk line. */
export function hunkCommentLine(hunk: ReviewHunk): number {
    return hunk.diskStart + 1;
}

/** An error from keep-hunks or undo-hunks that means "the file changed since you looked" (the tab reloads it). */
export function isStaleHunkError(message: string): boolean {
    return /changed since its changes were shown/.test(message);
}

export interface LineComment {
    readonly id: number;
    readonly path: string;
    /** 1-based line of the disk side. */
    readonly line: number;
    readonly text: string;
    /** Quoted in the prompt: the hunk the line was in when the comment was written (null outside every hunk). */
    readonly hunk: Pick<ReviewHunk, 'baseLines' | 'diskLines'> | null;
    readonly lineText: string | null;
}

export interface ReviewComments {
    /** Adds a comment (or replaces the text of the one already on that line of that file). */
    set(path: string, line: number, text: string, sides: DiffSides): LineComment;
    remove(id: number): void;
    get(path: string, line: number): LineComment | null;
    forPath(path: string): readonly LineComment[];
    readonly count: number;
    /** The follow-up prompt with every comment ('' when there is none). */
    prompt(): string;
    clear(): void;
}

export function createReviewComments(): ReviewComments {
    let next = 1;
    let comments: LineComment[] = [];
    return {
        set(path, line, text, sides) {
            const disk = sides.newText ?? '';
            const hunks = sides.oldText !== null && sides.newText !== null ? splitHunks(sides.oldText, sides.newText) : [];
            const hunk = hunkAtDiskLine(hunks, line);
            const lineText = reviewLines(disk)[line - 1] ?? null;
            const existing = comments.find((entry) => entry.path === path && entry.line === line);
            const comment: LineComment = {
                id: existing?.id ?? next++,
                path,
                line,
                text,
                hunk: hunk ? { baseLines: hunk.baseLines, diskLines: hunk.diskLines } : null,
                lineText,
            };
            comments = existing ? comments.map((entry) => (entry === existing ? comment : entry)) : [...comments, comment];
            return comment;
        },
        remove(id) {
            comments = comments.filter((entry) => entry.id !== id);
        },
        get(path, line) {
            return comments.find((entry) => entry.path === path && entry.line === line) ?? null;
        },
        forPath(path) {
            return comments.filter((entry) => entry.path === path).sort((a, b) => a.line - b.line);
        },
        get count() {
            return comments.length;
        },
        prompt() {
            return formatReviewComments(comments.map((entry): ReviewComment => ({ path: entry.path, line: entry.line, comment: entry.text, hunk: entry.hunk, lineText: entry.lineText })));
        },
        clear() {
            comments = [];
        },
    };
}

/** Whether a key press in a comment box saves it: Cmd+Enter on macOS, Ctrl+Enter elsewhere. */
export function isSaveKey(event: { readonly key: string; readonly ctrlKey: boolean; readonly metaKey: boolean }, platform: string): boolean {
    return event.key === 'Enter' && (platform === 'darwin' ? event.metaKey : event.ctrlKey);
}
