/**
 * #521 (O19): the follow-up prompt built from the person's line comments on
 * an agent's changes. Each comment names `path:line`, says what the person
 * wants and quotes the hunk the line belongs to (or the line itself when it
 * is outside every hunk), so the agent gets the context without the person
 * retyping it. One prompt for all comments, which the host drafts in the
 * chat's composer (never sends).
 *
 * Pure and host-neutral, like `hunkReview`: no `vscode`, no Node, no DOM.
 * The prompt is English whatever the display language: it is addressed to
 * the agent, not shown as UI.
 */

import type { ReviewHunk } from './hunkReview';

export interface ReviewComment {
    /** Project-relative path, forward slashes. */
    readonly path: string;
    /** 1-based line of the file as it is now (the disk side of the diff). */
    readonly line: number;
    readonly comment: string;
    /** The hunk the line is in, quoted as a diff; null when the line is outside every hunk. */
    readonly hunk: Pick<ReviewHunk, 'baseLines' | 'diskLines'> | null;
    /** The commented line itself, quoted when there is no hunk (optional). */
    readonly lineText?: string | null;
}

/** Longest quote per comment; the rest is summarised as a count. */
export const MAX_QUOTED_LINES = 40;

const INTRO = 'I reviewed your changes and left comments on some lines. Please address each one:';

/** The follow-up prompt for these comments, sorted by path then line; '' when there are none with text. */
export function formatReviewComments(comments: readonly ReviewComment[]): string {
    const usable = comments
        .filter((entry) => entry.comment.trim() !== '')
        .slice()
        .sort((a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1));
    if (usable.length === 0) {
        return '';
    }
    const blocks = usable.map((entry, index) => {
        const head = `${index + 1}. ${entry.path}:${entry.line} — ${oneParagraph(entry.comment)}`;
        const quote = quoteFor(entry);
        return quote ? `${head}\n${indent(quote)}` : head;
    });
    return `${INTRO}\n\n${blocks.join('\n\n')}\n`;
}

/** The fenced quote of one comment: the hunk as a diff, else the line, else nothing. */
function quoteFor(entry: ReviewComment): string | null {
    let lines: string[];
    let language: string;
    if (entry.hunk && (entry.hunk.baseLines.length > 0 || entry.hunk.diskLines.length > 0)) {
        lines = [...entry.hunk.baseLines.map((line) => `-${stripCr(line)}`), ...entry.hunk.diskLines.map((line) => `+${stripCr(line)}`)];
        language = 'diff';
    } else if (typeof entry.lineText === 'string') {
        lines = [stripCr(entry.lineText)];
        language = '';
    } else {
        return null;
    }
    if (lines.length > MAX_QUOTED_LINES) {
        const hidden = lines.length - MAX_QUOTED_LINES;
        lines = [...lines.slice(0, MAX_QUOTED_LINES), `... (${hidden} more line${hidden === 1 ? '' : 's'})`];
    }
    const fence = fenceFor(lines);
    return `${fence}${language}\n${lines.join('\n')}\n${fence}`;
}

/** A backtick fence longer than any run of backticks in the quote. */
function fenceFor(lines: readonly string[]): string {
    let longest = 0;
    for (const line of lines) {
        for (const run of line.match(/`+/g) ?? []) {
            longest = Math.max(longest, run.length);
        }
    }
    return '`'.repeat(Math.max(3, longest + 1));
}

function indent(text: string): string {
    return text.split('\n').map((line) => (line === '' ? line : `   ${line}`)).join('\n');
}

/** A comment on one line of the list: its lines joined by spaces, blank ones dropped. */
function oneParagraph(text: string): string {
    return text.replace(/\r\n?/g, '\n').trim().split('\n').map((line) => line.trim()).filter((line) => line !== '').join(' ');
}

function stripCr(line: string): string {
    return line.endsWith('\r') ? line.slice(0, -1) : line;
}
