/**
 * #589 (D5): the turn navigator rail of an agent chat: one entry per turn
 * the person started, with the start of their prompt and a tone telling how
 * that turn moved the project's complexity.
 *
 * The tone rule (documented here because hosts show it as text):
 * - `unmeasured`: the turn has not ended, or it ended with no metric delta
 *   (no analysis was open, or nothing the analysis measures moved), or its
 *   delta is pending (measured on data that had not caught up with the disk:
 *   any `freshness` other than `fresh`).
 * - otherwise every complexity signal of the delta votes:
 *   - the project totals: max/average complexity, cyclomatic complexity,
 *     max cognitive complexity and the counts of high/critical complexity
 *     functions vote "worse" when they rise and "better" when they fall;
 *     the average maintainability index votes the other way round;
 *   - each function the turn changed (it existed before and after) votes by
 *     its own complexity; added and removed functions do not vote (adding
 *     code is not by itself a regression, and the totals already count them).
 * - a rise in the number of high or critical complexity functions makes the
 *   turn `worse` whatever else moved (a function crossed a limit);
 * - else more "worse" votes than "better" ones is `worse`, the reverse is
 *   `better`, and a tie (including no vote: only lines or counts moved) is
 *   `neutral`.
 *
 * Pure and host-neutral: no `vscode`, no Node, no DOM. The input types are
 * structural (the Code-XR IDE passes its transcript items as they are), so
 * the VS Code extension can reuse the model once it has an agent chat (#216).
 */

export type TurnTone = 'worse' | 'better' | 'neutral' | 'unmeasured';

/** One metric before and after a turn (a project total). */
export interface NavigatorMetricChange {
    readonly metric: string;
    readonly before: number | null;
    readonly after: number | null;
}

/** One function a turn added, removed or changed. */
export interface NavigatorFunctionChange {
    readonly before: { readonly complexity: number } | null;
    readonly after: { readonly complexity: number } | null;
}

/** What the navigator reads of a turn's metric delta. */
export interface NavigatorMetricDelta {
    readonly summary: string;
    readonly totals: readonly NavigatorMetricChange[];
    readonly freshness?: string;
    readonly functions?: readonly NavigatorFunctionChange[];
}

/**
 * What the navigator reads of a transcript item: `user` items start a turn
 * (their `text` is the prompt), `turn-end` items close it (and may carry its
 * `metricDelta`). Every other kind is skipped.
 */
export interface NavigatorItem {
    readonly kind: string;
    readonly id: string;
    readonly text?: string;
    readonly metricDelta?: NavigatorMetricDelta | null;
}

export interface TurnNavigatorEntry {
    /** 0-based position of the turn among the chat's turns. */
    readonly index: number;
    /** The id of the turn's user item (to scroll to it). */
    readonly itemId: string;
    /** The id of the turn's `turn-end` item, null while the turn runs. */
    readonly turnEndId: string | null;
    /** The prompt on one line, at most `PROMPT_PREVIEW_LENGTH` characters. */
    readonly promptPreview: string;
    readonly tone: TurnTone;
    /** The analysis' own one-line summary of the delta, null without one. */
    readonly summary: string | null;
    /** How many complexity signals rose and fell (0 and 0 when unmeasured). */
    readonly worse: number;
    readonly better: number;
}

export const PROMPT_PREVIEW_LENGTH = 80;
const ELLIPSIS = '…';

/** Totals where a higher value is worse. */
const HIGHER_IS_WORSE = new Set(['maxComplexity', 'avgComplexity', 'cyclomaticComplexityNumber', 'maxCognitiveComplexity', 'highComplexityFunctions', 'criticalComplexityFunctions']);
/** Totals where a higher value is better. */
const HIGHER_IS_BETTER = new Set(['averageMaintainabilityIndex']);
/** Totals whose rise is decisive: a function crossed a complexity limit. */
const DECISIVE = new Set(['highComplexityFunctions', 'criticalComplexityFunctions']);

/** The prompt on one line (whitespace runs collapsed), cut to `max` characters with an ellipsis. */
export function promptPreview(text: string, max = PROMPT_PREVIEW_LENGTH): string {
    const line = text.replace(/\s+/gu, ' ').trim();
    if (line.length <= max) {
        return line;
    }
    return `${line.slice(0, Math.max(0, max - 1)).trimEnd()}${ELLIPSIS}`;
}

function sign(before: number | null, after: number | null): number {
    if (before === null || after === null || !Number.isFinite(before) || !Number.isFinite(after) || before === after) {
        return 0;
    }
    return after > before ? 1 : -1;
}

const isObject = <T>(value: T): value is NonNullable<T> => typeof value === 'object' && value !== null;

/** +1 when a total moved the worse way, -1 the better way, 0 when it did not move or does not count. */
function totalVote(change: NavigatorMetricChange): number {
    const weight = HIGHER_IS_WORSE.has(change.metric) ? 1 : HIGHER_IS_BETTER.has(change.metric) ? -1 : 0;
    return sign(change.before, change.after) * weight;
}

/** +1 when a changed function's complexity rose, -1 when it fell; added and removed functions do not vote. */
function functionVote(fn: NavigatorFunctionChange): number {
    return fn.before && fn.after ? sign(fn.before.complexity, fn.after.complexity) : 0;
}

/** The tone of one turn's delta (see the rule at the top of this file), with the vote counts. */
export function turnTone(delta: NavigatorMetricDelta | null | undefined): { readonly tone: TurnTone; readonly worse: number; readonly better: number } {
    if (!delta || (delta.freshness !== undefined && delta.freshness !== 'fresh')) {
        return { tone: 'unmeasured', worse: 0, better: 0 };
    }
    // Unknown shapes are skipped, never a crash.
    const totals = (Array.isArray(delta.totals) ? delta.totals : []).filter(isObject);
    const functions = (Array.isArray(delta.functions) ? delta.functions : []).filter(isObject);
    const votes = [...totals.map(totalVote), ...functions.map(functionVote)];
    const worse = votes.filter((vote) => vote > 0).length;
    const better = votes.filter((vote) => vote < 0).length;
    const decisive = totals.some((change) => DECISIVE.has(change.metric) && totalVote(change) > 0);
    const tone: TurnTone = decisive || worse > better ? 'worse' : better > worse ? 'better' : 'neutral';
    return { tone, worse, better };
}

/** One entry per user turn of a transcript, in order. A transcript of unknown shape yields no entry. */
export function buildTurnNavigator(items: readonly NavigatorItem[]): TurnNavigatorEntry[] {
    const entries: TurnNavigatorEntry[] = [];
    let open: { readonly itemId: string; readonly text: string } | null = null;
    const close = (turnEnd: NavigatorItem | null): void => {
        if (!open) {
            return;
        }
        const { tone, worse, better } = turnTone(turnEnd?.metricDelta);
        const delta = turnEnd?.metricDelta;
        entries.push({
            index: entries.length,
            itemId: open.itemId,
            turnEndId: turnEnd?.id ?? null,
            promptPreview: promptPreview(open.text),
            tone,
            summary: delta && typeof delta.summary === 'string' && delta.summary.trim() !== '' ? delta.summary : null,
            worse,
            better,
        });
        open = null;
    };
    for (const item of Array.isArray(items) ? items : []) {
        if (item?.kind === 'user') {
            // A turn the agent never closed (cancelled, history cut short) still gets its mark.
            close(null);
            open = { itemId: item.id, text: typeof item.text === 'string' ? item.text : '' };
        } else if (item?.kind === 'turn-end') {
            close(item);
        }
    }
    close(null);
    return entries;
}
