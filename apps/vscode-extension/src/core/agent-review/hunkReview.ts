/**
 * #521 (O19): hunk-by-hunk review of an agent's edits. A file the agent
 * changed has a review base (what it was before, or what the person last
 * kept) and its content on disk; this splits base -> disk into hunks and
 * builds the two texts a per-hunk decision needs:
 *
 * - Undo some hunks: the disk with those hunks put back as they were in the
 *   base (`revertHunks`); the host writes it to disk.
 * - Keep some hunks: the base with those hunks applied (`keepHunks`); the host
 *   records it as the file's new review base, so the kept hunks stop showing.
 *
 * Pure and host-neutral on purpose: no `vscode`, no Node, no DOM, so the
 * Code-XR IDE runs it both in its sidecar (which writes) and in its sandboxed
 * renderer (which shows the hunks), and the VS Code extension's chat can reuse
 * it. Lines are split on "\n" only, so a "\r" stays part of its line and a
 * CRLF file (or a file with mixed endings) comes back byte for byte; the last
 * line's newline, or its absence, is kept the same way.
 *
 * Hunk ids are derived from the hunk's position and content: the host that
 * showed the hunks and the host that applies the decision compute them from
 * their own copies of the two texts, and an id that no longer matches means
 * the file changed in between (`StaleHunkError`) instead of a wrong write.
 */

export interface ReviewHunk {
    /** Stable for the same base and disk texts; see `hunkId`. */
    readonly id: string;
    /** First base line the hunk replaces, 0-based (for a pure insertion: the line it goes before). */
    readonly baseStart: number;
    /** The base lines it replaces (empty for a pure insertion). */
    readonly baseLines: readonly string[];
    /** First line of the hunk on disk, 0-based (for a pure deletion: the line that follows it). */
    readonly diskStart: number;
    /** The lines that took their place on disk (empty for a pure deletion). */
    readonly diskLines: readonly string[];
}

/** An id that is not one of the file's hunks any more: the file changed since they were computed. */
export class StaleHunkError extends Error {
    constructor(message = 'The file changed since its changes were shown. Look at them again before keeping or undoing a part.') {
        super(message);
        this.name = 'StaleHunkError';
    }
}

/** Above this many cells the differing middle is one hunk instead of an exact diff. */
const MAX_CELLS = 4_000_000;

/** The lines of a text, split on "\n" only ("\r" stays on its line). */
export function reviewLines(text: string): string[] {
    return text.split('\n');
}

/** The hunks that turn `base` into `disk`, in order. Consecutive hunks are always separated by at least one unchanged line. */
export function splitHunks(base: string, disk: string): ReviewHunk[] {
    const a = reviewLines(base);
    const b = reviewLines(disk);
    const { start, endA, endB } = commonEnds(a, b);
    const n = endA - start;
    const m = endB - start;
    if (n === 0 && m === 0) {
        return [];
    }
    if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_CELLS) {
        return [makeHunk(start, a.slice(start, endA), start, b.slice(start, endB))];
    }
    return walkHunks(a.slice(start, endA), b.slice(start, endB), start);
}

/** Where the common prefix ends and the common suffix starts, on both sides. */
function commonEnds(a: readonly string[], b: readonly string[]): { start: number; endA: number; endB: number } {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) {
        start += 1;
    }
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA -= 1;
        endB -= 1;
    }
    return { start, endA, endB };
}

/** Longest common subsequence lengths of every suffix pair, filled from the end so the walk goes forwards. */
function lcsTable(a: readonly string[], b: readonly string[]): Uint32Array {
    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i -= 1) {
        for (let j = b.length - 1; j >= 0; j -= 1) {
            table[i * width + j] = a[i] === b[j]
                ? (table[(i + 1) * width + j + 1] ?? 0) + 1
                : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
        }
    }
    return table;
}

/** The hunks of two differing middles (`offset`: their first line in the whole texts). */
function walkHunks(a: readonly string[], b: readonly string[], offset: number): ReviewHunk[] {
    const table = lcsTable(a, b);
    const width = b.length + 1;
    const hunks: ReviewHunk[] = [];
    let i = 0;
    let j = 0;
    let open: OpenHunk | null = null;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
            open = closeHunk(hunks, open);
            i += 1;
            j += 1;
            continue;
        }
        open ??= { baseStart: offset + i, diskStart: offset + j, baseLines: [], diskLines: [] };
        const takeDisk = j < b.length && (i >= a.length || (table[i * width + j + 1] ?? 0) >= (table[(i + 1) * width + j] ?? 0));
        if (takeDisk) {
            open.diskLines.push(b[j] ?? '');
            j += 1;
        } else {
            open.baseLines.push(a[i] ?? '');
            i += 1;
        }
    }
    closeHunk(hunks, open);
    return hunks;
}

interface OpenHunk { baseStart: number; diskStart: number; baseLines: string[]; diskLines: string[] }

/** Ends the hunk being collected, if any (returns null, the new state of "the open hunk"). */
function closeHunk(hunks: ReviewHunk[], open: OpenHunk | null): null {
    if (open) {
        hunks.push(makeHunk(open.baseStart, open.baseLines, open.diskStart, open.diskLines));
    }
    return null;
}

/**
 * The disk text with the hunks in `ids` put back as they were in the base
 * (what "Undo" on those hunks writes). Throws `StaleHunkError` for an id that
 * is not a hunk of base -> disk.
 */
export function revertHunks(base: string, disk: string, ids: Iterable<string>): string {
    const hunks = splitHunks(base, disk);
    const chosen = pickHunks(hunks, ids);
    const lines = reviewLines(disk);
    const out: string[] = [];
    let cursor = 0;
    for (const hunk of hunks) {
        if (!chosen.has(hunk.id)) {
            continue;
        }
        out.push(...lines.slice(cursor, hunk.diskStart), ...hunk.baseLines);
        cursor = hunk.diskStart + hunk.diskLines.length;
    }
    out.push(...lines.slice(cursor));
    return out.join('\n');
}

/**
 * The base text with the hunks in `ids` applied (the file's new review base
 * after "Keep" on those hunks: they stop differing, the others still do).
 * Throws `StaleHunkError` for an id that is not a hunk of base -> disk.
 */
export function keepHunks(base: string, disk: string, ids: Iterable<string>): string {
    const hunks = splitHunks(base, disk);
    const chosen = pickHunks(hunks, ids);
    const lines = reviewLines(base);
    const out: string[] = [];
    let cursor = 0;
    for (const hunk of hunks) {
        if (!chosen.has(hunk.id)) {
            continue;
        }
        out.push(...lines.slice(cursor, hunk.baseStart), ...hunk.diskLines);
        cursor = hunk.baseStart + hunk.baseLines.length;
    }
    out.push(...lines.slice(cursor));
    return out.join('\n');
}

/** The hunk that covers a 1-based line of the disk text (a pure deletion covers the line that follows it), or null. */
export function hunkAtDiskLine(hunks: readonly ReviewHunk[], line: number): ReviewHunk | null {
    const index = line - 1;
    for (const hunk of hunks) {
        const end = hunk.diskStart + Math.max(1, hunk.diskLines.length);
        if (index >= hunk.diskStart && index < end) {
            return hunk;
        }
    }
    return null;
}

/** The 1-based disk lines a hunk covers, for labels: `[first, last]` (equal for one line or a pure deletion). */
export function hunkDiskRange(hunk: ReviewHunk): readonly [number, number] {
    const first = hunk.diskStart + 1;
    return [first, first + Math.max(0, hunk.diskLines.length - 1)];
}

/** `<base start>+<count>:<disk start>+<count>:<hash of both sides>`, numbers in base 36. */
export function hunkId(baseStart: number, baseLines: readonly string[], diskStart: number, diskLines: readonly string[]): string {
    let hash = 0x811c9dc5;
    const feed = (text: string): void => {
        for (let index = 0; index < text.length; index += 1) {
            hash ^= text.charCodeAt(index);
            hash = Math.imul(hash, 0x01000193);
        }
    };
    for (const line of baseLines) {
        feed(`-${line}\n`);
    }
    for (const line of diskLines) {
        feed(`+${line}\n`);
    }
    const counts = [baseStart, baseLines.length, diskStart, diskLines.length].map((value) => value.toString(36));
    return `${counts[0] ?? ''}+${counts[1] ?? ''}:${counts[2] ?? ''}+${counts[3] ?? ''}:${(hash >>> 0).toString(36)}`;
}

function makeHunk(baseStart: number, baseLines: readonly string[], diskStart: number, diskLines: readonly string[]): ReviewHunk {
    return { id: hunkId(baseStart, baseLines, diskStart, diskLines), baseStart, baseLines, diskStart, diskLines };
}

function pickHunks(hunks: readonly ReviewHunk[], ids: Iterable<string>): Set<string> {
    const known = new Set(hunks.map((hunk) => hunk.id));
    const chosen = new Set<string>();
    for (const id of ids) {
        if (!known.has(id)) {
            throw new StaleHunkError();
        }
        chosen.add(id);
    }
    return chosen;
}
