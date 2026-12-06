/**
 * #538 (O35): searching agent chats by title and transcript text.
 *
 * Matching is case- and accent-insensitive ("Canción" matches "cancion") and
 * treats any run of whitespace as one space, so a phrase copied from a
 * wrapped paragraph still matches. Every match is reported in indices of the
 * ORIGINAL text, so a host can highlight it exactly, and a match deep inside
 * a long message becomes a short one-line snippet around it.
 *
 * Pure and host-neutral: no `vscode`, no Node, no DOM and no runtime imports.
 * The types are structural, so the Code-XR IDE runs the transcript search in
 * its sidecar over the stored chats (the renderer never reads them all) and
 * highlights titles with the same functions in its renderer, and the VS Code
 * extension's agents view can reuse it.
 */

/** A half-open range `[start, end)` of UTF-16 indices into a text. */
export interface TextRange {
    readonly start: number;
    readonly end: number;
}

/** A short, one-line excerpt of a text with the match inside it (`match` indexes `text`). */
export interface TranscriptSnippet {
    readonly text: string;
    readonly match: TextRange;
}

/** The longest query a host should search for; longer input is cut. */
export const MAX_QUERY_LENGTH = 200;
/** How much transcript text one chat contributes to a search, at most (the rest is not read). */
export const DEFAULT_MAX_CHAT_CHARS = 1_000_000;
const SNIPPET_RADIUS = 40;
const ELLIPSIS = '…';
const MARKS = /\p{M}/gu;
const SPACE = /\s/u;

interface Folded {
    /** Lower-cased, accents removed, whitespace runs collapsed to one space. */
    readonly text: string;
    /** For each unit of `text`: where its source character starts in the original. */
    readonly starts: readonly number[];
    /** For each unit of `text`: where its source character (and any mark it absorbed) ends in the original. */
    readonly ends: number[];
}

function foldChar(char: string): string {
    const code = char.charCodeAt(0);
    if (char.length === 1 && code < 0x80) {
        return code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 0x20) : char;
    }
    return char.normalize('NFD').replace(MARKS, '').toLowerCase();
}

/** A whitespace run is one space; a lone combining mark folds to nothing (it belongs to the character before it). */
function foldUnit(char: string, space: boolean, lastSpace: boolean): string {
    if (space) {
        return lastSpace ? '' : ' ';
    }
    return foldChar(char);
}

/** Folds a text for matching and remembers where each folded unit came from. */
function fold(text: string, limit = Number.POSITIVE_INFINITY): Folded {
    const parts: string[] = [];
    const starts: number[] = [];
    const ends: number[] = [];
    const length = Math.min(text.length, limit);
    let lastSpace = false;
    let index = 0;
    while (index < length) {
        const char = String.fromCodePoint(text.codePointAt(index) ?? 0);
        const next = index + char.length;
        const space = SPACE.test(char);
        const folded = foldUnit(char, space, lastSpace);
        if (folded === '' && ends.length > 0) {
            // Absorbed: the previous unit now ends after this character.
            ends[ends.length - 1] = next;
        }
        // UTF-16 units, not code points: `starts`/`ends` index the folded string's units.
        for (let unit = 0; unit < folded.length; unit += 1) {
            parts.push(folded[unit] ?? '');
            starts.push(index);
            ends.push(next);
        }
        lastSpace = space || (lastSpace && folded === '');
        index = next;
    }
    return { text: parts.join(''), starts, ends };
}

/**
 * The form a query is matched in: folded like the texts and trimmed. Empty
 * means "no filter". Cut to `MAX_QUERY_LENGTH` characters first.
 */
export function normalizeQuery(query: string): string {
    return fold(query.slice(0, MAX_QUERY_LENGTH)).text.trim();
}

function rangeOf(folded: Folded, at: number, length: number): TextRange {
    return { start: folded.starts[at] ?? 0, end: folded.ends[at + length - 1] ?? 0 };
}

/**
 * Every place `query` occurs in `text`, at most `limit`, without overlaps,
 * as ranges of the original text. None for an empty query.
 */
export function findMatches(text: string, query: string, limit = 20): TextRange[] {
    const needle = normalizeQuery(query);
    if (needle === '' || limit <= 0) {
        return [];
    }
    const folded = fold(text);
    const ranges: TextRange[] = [];
    let from = 0;
    while (ranges.length < limit) {
        const at = folded.text.indexOf(needle, from);
        if (at < 0) {
            break;
        }
        ranges.push(rangeOf(folded, at, needle.length));
        from = at + needle.length;
    }
    return ranges;
}

/** Whether `text` contains `query` (folded); an empty query matches everything. */
export function textMatches(text: string, query: string): boolean {
    const needle = normalizeQuery(query);
    return needle === '' || fold(text).text.includes(needle);
}

/** The first match of an already normalized needle, reading at most `limit` characters of `text`. */
function firstMatch(text: string, needle: string, limit: number): TextRange | null {
    const folded = fold(text, limit);
    const at = folded.text.indexOf(needle);
    return at < 0 ? null : rangeOf(folded, at, needle.length);
}

/**
 * A one-line excerpt of `text` around `match`: about `radius` characters on
 * each side, cut at a word where one is near, whitespace collapsed, with an
 * ellipsis where the text goes on. `match` is translated into the excerpt.
 */
export function makeSnippet(text: string, match: TextRange, radius = SNIPPET_RADIUS): TranscriptSnippet {
    const { from, to } = snippetWindow(text, match, radius);
    const collapsed = collapseSpaces(text, from, to, match, from > 0 ? ELLIPSIS : '');
    const trimmed = collapsed.text.replace(/\s+$/u, '');
    return {
        text: to < text.length ? `${trimmed}${ELLIPSIS}` : trimmed,
        match: { start: collapsed.start, end: Math.min(collapsed.end, trimmed.length) },
    };
}

/** Where a snippet starts and ends in the text: `radius` around the match, moved to a word boundary when one is near. */
function snippetWindow(text: string, match: TextRange, radius: number): { from: number; to: number } {
    let from = Math.max(0, match.start - radius);
    let to = Math.min(text.length, match.end + radius);
    if (from > 0) {
        const space = text.slice(from, match.start).search(SPACE);
        if (space >= 0 && space < radius / 2) {
            from += space + 1;
        }
    }
    if (to < text.length) {
        const space = text.slice(match.end, to).lastIndexOf(' ');
        if (space > radius / 2) {
            to = match.end + space;
        }
    }
    return { from, to };
}

/** `text[from, to)` with whitespace runs as one space after `prefix`, and where `match` falls in it. */
function collapseSpaces(text: string, from: number, to: number, match: TextRange, prefix: string): { text: string; start: number; end: number } {
    let out = prefix;
    let start = prefix.length;
    let end = -1;
    let previousSpace = from === 0;
    for (let index = from; index < to; index += 1) {
        if (index === match.start) {
            start = out.length;
        }
        if (index === match.end) {
            end = out.length;
        }
        const char = text[index] ?? '';
        const space = SPACE.test(char);
        if (!space || !previousSpace) {
            out += space ? ' ' : char;
        }
        previousSpace = space;
    }
    return { text: out, start, end: end < 0 ? out.length : end };
}

/** What a search reads of a transcript item (the IDE's `TranscriptItem` fits). */
export interface SearchableTranscriptItem {
    readonly kind: string;
    readonly text?: string;
    readonly title?: string;
}

/** What a search reads of a chat. */
export interface SearchableChat {
    readonly id: string;
    readonly title: string;
    readonly items: readonly SearchableTranscriptItem[];
}

export interface ChatSearchHit {
    readonly sessionId: string;
    /** Where the query occurs in the title (empty when only the transcript matched). */
    readonly titleMatches: readonly TextRange[];
    /** The first place it occurs in the transcript, or null when only the title matched. */
    readonly snippet: TranscriptSnippet | null;
}

/**
 * The text of an item a search reads: the person's and the agent's messages,
 * notices, and the one-line title of tool calls and approvals. The agent's
 * thinking is left out: it is not what the person saw as the answer.
 */
export function searchableText(item: SearchableTranscriptItem): string {
    switch (item.kind) {
        case 'user':
        case 'assistant':
        case 'notice':
            return item.text ?? '';
        case 'tool':
        case 'permission':
            return item.title ?? '';
        default:
            return '';
    }
}

/**
 * Searches one chat: its title, then its transcript in order, reading at most
 * `maxChars` characters of transcript. Null when the query occurs in neither
 * (or is empty).
 */
export function searchChat(chat: SearchableChat, query: string, maxChars = DEFAULT_MAX_CHAT_CHARS): ChatSearchHit | null {
    const needle = normalizeQuery(query);
    if (needle === '') {
        return null;
    }
    const titleMatches = findMatches(chat.title, query);
    let budget = maxChars;
    for (const item of chat.items) {
        if (budget <= 0) {
            break;
        }
        const text = searchableText(item);
        if (text === '') {
            continue;
        }
        const match = firstMatch(text, needle, budget);
        budget -= text.length;
        if (match) {
            return { sessionId: chat.id, titleMatches, snippet: makeSnippet(text, match) };
        }
    }
    return titleMatches.length > 0 ? { sessionId: chat.id, titleMatches, snippet: null } : null;
}

/**
 * Splits a text into plain and highlighted parts along `ranges` (sorted, not
 * overlapping, as `findMatches` returns them), for a host that draws marks
 * as elements instead of markup.
 */
export function highlightParts(text: string, ranges: readonly TextRange[]): { readonly text: string; readonly match: boolean }[] {
    const parts: { text: string; match: boolean }[] = [];
    let at = 0;
    for (const range of ranges) {
        const start = Math.max(at, Math.min(range.start, text.length));
        const end = Math.max(start, Math.min(range.end, text.length));
        if (start > at) {
            parts.push({ text: text.slice(at, start), match: false });
        }
        if (end > start) {
            parts.push({ text: text.slice(start, end), match: true });
        }
        at = end;
    }
    if (at < text.length) {
        parts.push({ text: text.slice(at), match: false });
    }
    return parts;
}
