/**
 * #952 (M12): the "Worked for 2m 14s · 12 steps · 3 files" summary of each
 * agent turn, shared by the Code-XR IDE's chat (the header that groups and
 * collapses a finished turn) and the Markdown export of a chat (the same
 * line under the agent's heading).
 *
 * A turn starts at a `user` item and ends at the first `turn-end` after it
 * (finished) or, when the agent never sent one (a turn imported from the
 * agent's own history), at the next `user` item (also finished, without a
 * duration). The last turn, with neither, is the running one.
 *
 * - duration: from the user item's `at` to the turn-end's `at`, only when
 *   both are valid times and the end is not before the start; else null (a
 *   turn restored without timestamps shows its steps and files only);
 * - steps: the turn's tool calls;
 * - files: the files its edit, delete and move calls touched (as the
 *   export's "Edited files" counts them), relative to the project;
 * - the final message: the turn's last agent message after its last tool
 *   call, which stays visible when the steps are collapsed.
 *
 * Pure and host-neutral: no `vscode`, no Node, no DOM, structural types.
 */

/** What the summary reads of a transcript item. */
export interface SummaryTranscriptItem {
    readonly kind: string;
    readonly at?: string;
    readonly toolKind?: string;
    readonly status?: string;
    readonly locations?: readonly { readonly path: string; readonly line?: number }[];
    readonly content?: readonly { readonly type: string; readonly path?: string }[];
}

export interface TurnSummary {
    /** Index of the turn's `user` item. */
    readonly start: number;
    /** Index of the item that closes it (its `turn-end`, or the next `user` item, exclusive then); `items.length` while it runs. */
    readonly end: number;
    /** Whether `end` is the turn's own `turn-end` item. */
    readonly hasTurnEnd: boolean;
    readonly finished: boolean;
    /** Milliseconds from the message to the turn's end, null when unknown. */
    readonly durationMs: number | null;
    readonly steps: number;
    /** Files edited, relative to the project, in the order first touched. */
    readonly files: readonly string[];
    /** Index of the agent message kept visible when the turn is collapsed, null when there is none. */
    readonly finalMessage: number | null;
    /** Indexes between the user message and the end that collapse (everything but the final message). */
    readonly collapsible: readonly number[];
}

const EDIT_KINDS = new Set(['edit', 'delete', 'move']);

/**
 * A path as the document shows it: relative to the project (forward slashes)
 * when it is inside it, else as it came. Windows paths compare without case.
 */
export function displayPath(filePath: string, root: string | null): string {
    const slashed = filePath.replace(/\\/gu, '/');
    if (!root) {
        return slashed;
    }
    const base = root.replace(/\\/gu, '/').replace(/\/+$/u, '');
    const windows = /^[A-Za-z]:\//u.test(base);
    const same = (a: string, b: string): boolean => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
    if (slashed.length > base.length + 1 && slashed[base.length] === '/' && same(slashed.slice(0, base.length), base)) {
        return slashed.slice(base.length + 1);
    }
    return slashed;
}

/** The files one tool call changed: its diffs, and the locations of an edit, delete or move. */
function toolPaths(item: SummaryTranscriptItem): string[] {
    const diffs = (item.content ?? []).filter((part) => part.type === 'diff' && typeof part.path === 'string').map((part) => part.path as string);
    const locations = EDIT_KINDS.has(item.toolKind ?? '') ? (item.locations ?? []).map((location) => location.path) : [];
    return [...diffs, ...locations].filter((filePath) => filePath.trim() !== '');
}

/** Every file the agent's edit, delete and move calls touched, relative to the project, in the order first touched. */
export function editedFiles(items: readonly SummaryTranscriptItem[], root: string | null): string[] {
    const seen = new Set<string>();
    for (const item of items) {
        if (item.kind !== 'tool' || item.status === 'failed') {
            continue;
        }
        for (const filePath of toolPaths(item)) {
            seen.add(displayPath(filePath, root));
        }
    }
    return [...seen];
}

function durationBetween(start: string | undefined, end: string | undefined): number | null {
    const from = start ? Date.parse(start) : Number.NaN;
    const to = end ? Date.parse(end) : Number.NaN;
    return Number.isFinite(from) && Number.isFinite(to) && to >= from ? to - from : null;
}

function summarise(items: readonly SummaryTranscriptItem[], span: { readonly start: number; readonly end: number; readonly hasTurnEnd: boolean; readonly finished: boolean }, root: string | null): TurnSummary {
    const { start, end, hasTurnEnd, finished } = span;
    const body = items.slice(start + 1, end);
    let lastTool = -1;
    body.forEach((item, offset) => {
        if (item.kind === 'tool') {
            lastTool = offset;
        }
    });
    let finalMessage: number | null = null;
    for (let offset = body.length - 1; offset > lastTool; offset -= 1) {
        if (body[offset]?.kind === 'assistant') {
            finalMessage = start + 1 + offset;
            break;
        }
    }
    const collapsible: number[] = [];
    for (let index = start + 1; index < end; index += 1) {
        if (index !== finalMessage) {
            collapsible.push(index);
        }
    }
    return {
        start,
        end,
        hasTurnEnd,
        finished,
        durationMs: hasTurnEnd ? durationBetween(items[start]?.at, items[end]?.at) : null,
        steps: body.filter((item) => item.kind === 'tool').length,
        files: editedFiles(body, root),
        finalMessage,
        collapsible,
    };
}

/** One summary per turn the person started, in order; the last one is unfinished while the agent works. */
export function turnSummaries(items: readonly SummaryTranscriptItem[], root: string | null = null): TurnSummary[] {
    const summaries: TurnSummary[] = [];
    let start = -1;
    items.forEach((item, index) => {
        if (item.kind === 'user') {
            if (start >= 0) {
                summaries.push(summarise(items, { start, end: index, hasTurnEnd: false, finished: true }, root));
            }
            start = index;
        } else if (item.kind === 'turn-end' && start >= 0) {
            summaries.push(summarise(items, { start, end: index, hasTurnEnd: true, finished: true }, root));
            start = -1;
        }
    });
    if (start >= 0) {
        summaries.push(summarise(items, { start, end: items.length, hasTurnEnd: false, finished: false }, root));
    }
    return summaries;
}

/** The units a duration is written with; "2m 14s" by default. */
export interface DurationUnits {
    readonly hours: string;
    readonly minutes: string;
    readonly seconds: string;
}

export const DEFAULT_DURATION_UNITS: DurationUnits = { hours: 'h', minutes: 'm', seconds: 's' };

/** "45s", "2m 14s", "1h 3m": two units at most, never below one second. */
export function formatTurnDuration(ms: number, units: DurationUnits = DEFAULT_DURATION_UNITS): string {
    const total = Math.max(1, Math.round(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) {
        return minutes > 0 ? `${hours}${units.hours} ${minutes}${units.minutes}` : `${hours}${units.hours}`;
    }
    if (minutes > 0) {
        return seconds > 0 ? `${minutes}${units.minutes} ${seconds}${units.seconds}` : `${minutes}${units.minutes}`;
    }
    return `${seconds}${units.seconds}`;
}

/** The words of the summary line; `{duration}` and `{count}` are replaced. English by default. */
export interface TurnSummaryLabels {
    readonly workedFor: string;
    readonly stepOne: string;
    readonly stepMany: string;
    readonly fileOne: string;
    readonly fileMany: string;
    readonly units: DurationUnits;
}

export const DEFAULT_TURN_SUMMARY_LABELS: TurnSummaryLabels = {
    workedFor: 'Worked for {duration}',
    stepOne: '1 step',
    stepMany: '{count} steps',
    fileOne: '1 file',
    fileMany: '{count} files',
    units: DEFAULT_DURATION_UNITS,
};

/** The parts of the line ("Worked for 2m 14s", "12 steps", "3 files"); no duration or no files leave their part out. */
export function turnSummaryParts(summary: Pick<TurnSummary, 'durationMs' | 'steps' | 'files'>, labels: TurnSummaryLabels = DEFAULT_TURN_SUMMARY_LABELS): string[] {
    const parts: string[] = [];
    if (summary.durationMs !== null) {
        parts.push(labels.workedFor.replace('{duration}', formatTurnDuration(summary.durationMs, labels.units)));
    }
    parts.push(summary.steps === 1 ? labels.stepOne : labels.stepMany.replace('{count}', String(summary.steps)));
    if (summary.files.length > 0) {
        parts.push(summary.files.length === 1 ? labels.fileOne : labels.fileMany.replace('{count}', String(summary.files.length)));
    }
    return parts;
}

/** "Worked for 2m 14s · 12 steps · 3 files". */
export function turnSummaryLine(summary: Pick<TurnSummary, 'durationMs' | 'steps' | 'files'>, labels: TurnSummaryLabels = DEFAULT_TURN_SUMMARY_LABELS): string {
    return turnSummaryParts(summary, labels).join(' · ');
}
