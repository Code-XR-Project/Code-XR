/**
 * #530 (O27): the agent board, a tab that shows every chat of every project
 * as a card in one of a few columns, so a person running several coding
 * agents at once can supervise them without opening each chat.
 *
 * This module holds the host-neutral half: which column a chat belongs to,
 * the order of the cards, the one line that says what the agent is doing now
 * (the pending approval, the running tool, the plan step), the approval the
 * card can answer inline, and the arrow-key movement between cards.
 *
 * Pure: no `vscode`, no Node, no DOM and no runtime imports. The types are
 * structural, so the Code-XR IDE passes its own session summaries and
 * transcript items, and the VS Code extension's chat (#214-#216) can reuse it.
 */

/** A chat's state, as the IDE's `SessionStatus`. */
export type BoardSessionStatus = 'idle' | 'running' | 'awaiting' | 'error';

/**
 * The board's columns, left to right:
 * - `approval`: the agent asked for a permission and waits;
 * - `working`: the agent is working on a prompt;
 * - `done`: the turn finished and the person has not read it yet;
 * - `error`: the turn failed (or the agent could not start) and the person has not read it yet;
 * - `idle`: everything else (read chats), shown collapsed.
 */
export type BoardColumnId = 'approval' | 'working' | 'done' | 'error' | 'idle';

export const BOARD_COLUMNS: readonly BoardColumnId[] = ['approval', 'working', 'done', 'error', 'idle'];

/** What the board needs of a chat to place its card. */
export interface BoardSessionInput {
    readonly id: string;
    readonly title: string;
    readonly status: BoardSessionStatus;
    readonly unread: boolean;
    /** ISO time of its last activity. */
    readonly updatedAt: string;
}

export interface BoardColumn<T> {
    readonly id: BoardColumnId;
    readonly cards: readonly T[];
}

/**
 * The column of a chat. A failed chat keeps its `error` status until its next
 * turn, so once read it moves to `idle`, as a read finished chat does: the
 * board shows what still needs a look, not the history of every failure.
 */
export function boardColumnOf(session: Pick<BoardSessionInput, 'status' | 'unread'>): BoardColumnId {
    switch (session.status) {
        case 'awaiting':
            return 'approval';
        case 'running':
            return 'working';
        case 'error':
            return session.unread ? 'error' : 'idle';
        default:
            return session.unread ? 'done' : 'idle';
    }
}

function timeOf(session: BoardSessionInput): number {
    const value = Date.parse(session.updatedAt);
    return Number.isFinite(value) ? value : 0;
}

/** Newest first; equal times by title, then id, so the order never flickers between redraws. */
export function compareBoardCards(a: BoardSessionInput, b: BoardSessionInput): number {
    return timeOf(b) - timeOf(a) || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Every column, in board order (empty ones included), each sorted newest first. */
export function groupBoard<T extends BoardSessionInput>(sessions: readonly T[]): BoardColumn<T>[] {
    const buckets = new Map<BoardColumnId, T[]>(BOARD_COLUMNS.map((id) => [id, []]));
    for (const session of sessions) {
        buckets.get(boardColumnOf(session))?.push(session);
    }
    return BOARD_COLUMNS.map((id) => ({ id, cards: (buckets.get(id) ?? []).sort(compareBoardCards) }));
}

// ---- What the agent is doing --------------------------------------------------

/** The transcript items the board reads (a structural subset of the IDE's `TranscriptItem`). */
export type BoardTranscriptItem =
    | { readonly kind: 'tool'; readonly id: string; readonly title: string; readonly status: 'pending' | 'in_progress' | 'completed' | 'failed' }
    | { readonly kind: 'permission'; readonly id: string; readonly title: string; readonly options: readonly BoardPermissionOption[]; readonly outcome?: string }
    | { readonly kind: 'assistant'; readonly text: string }
    | { readonly kind: string };

export interface BoardPermissionOption {
    readonly id: string;
    readonly name: string;
    readonly kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
}

export interface BoardPlanEntry {
    readonly content: string;
    readonly status: 'pending' | 'in_progress' | 'completed';
}

export interface BoardPendingPermission {
    readonly requestId: string;
    readonly title: string;
    readonly options: readonly BoardPermissionOption[];
}

/** The longest step line a card shows, in characters. */
export const MAX_STEP_LENGTH = 140;

function isTool(item: BoardTranscriptItem): item is Extract<BoardTranscriptItem, { kind: 'tool' }> {
    return item.kind === 'tool' && 'title' in item && 'status' in item;
}

function isPermission(item: BoardTranscriptItem): item is Extract<BoardTranscriptItem, { kind: 'permission' }> {
    return item.kind === 'permission' && 'options' in item;
}

function isAssistant(item: BoardTranscriptItem): item is Extract<BoardTranscriptItem, { kind: 'assistant' }> {
    return item.kind === 'assistant' && 'text' in item;
}

/** The oldest approval still waiting for an answer (the one the agent blocks on), or null. */
export function pendingPermission(items: readonly BoardTranscriptItem[]): BoardPendingPermission | null {
    for (const item of items) {
        if (isPermission(item) && item.outcome === undefined && item.options.length > 0) {
            return { requestId: item.id, title: item.title, options: item.options };
        }
    }
    return null;
}

/** One line, collapsed whitespace, cut at `max` characters with an ellipsis. */
export function oneLine(text: string, max: number = MAX_STEP_LENGTH): string {
    const line = text.replace(/\s+/g, ' ').trim();
    return line.length <= max ? line : `${line.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export type BoardStepKind = 'permission' | 'tool' | 'plan' | 'message';

export interface BoardStep {
    readonly kind: BoardStepKind;
    readonly text: string;
}

/**
 * The card's "now" line: the approval it waits for; else the tool running now
 * (the latest one started); else the plan step in progress; else the latest
 * tool the turn used; else the start of the agent's last answer. Null for a
 * chat with nothing to show yet.
 */
export function latestStep(items: readonly BoardTranscriptItem[], plan: readonly BoardPlanEntry[] = []): BoardStep | null {
    const permission = pendingPermission(items);
    if (permission) {
        return { kind: 'permission', text: oneLine(permission.title) };
    }
    const tools = items.filter(isTool);
    const running = findLast(tools, (tool) => tool.status === 'in_progress' || tool.status === 'pending');
    const planStep = plan.find((entry) => entry.status === 'in_progress');
    const lastTool = tools[tools.length - 1];
    const answer = findLast(items.filter(isAssistant), (item) => item.text.trim() !== '');
    const candidates: readonly (BoardStep | null)[] = [
        running ? { kind: 'tool', text: running.title } : null,
        planStep ? { kind: 'plan', text: planStep.content } : null,
        lastTool ? { kind: 'tool', text: lastTool.title } : null,
        answer ? { kind: 'message', text: answer.text } : null,
    ];
    const step = candidates.find((candidate) => candidate !== null);
    return step ? { kind: step.kind, text: oneLine(step.text) } : null;
}

function findLast<T>(values: readonly T[], test: (value: T) => boolean): T | undefined {
    for (let index = values.length - 1; index >= 0; index -= 1) {
        const value = values[index];
        if (value !== undefined && test(value)) {
            return value;
        }
    }
    return undefined;
}

/** Allow options first, in the agent's order, then reject options: the buttons read left to right as yes, then no. */
export function orderPermissionOptions(options: readonly BoardPermissionOption[]): BoardPermissionOption[] {
    const allow = options.filter((option) => option.kind === 'allow_once' || option.kind === 'allow_always');
    const reject = options.filter((option) => option.kind === 'reject_once' || option.kind === 'reject_always');
    return [...allow, ...reject];
}

// ---- Keyboard ---------------------------------------------------------------

export interface BoardPosition {
    readonly column: number;
    readonly row: number;
}

interface MoveContext {
    readonly at: BoardPosition;
    /** Cards in the current column. */
    readonly count: number;
    readonly counts: readonly number[];
    /** The columns that have cards, left to right. */
    readonly filled: readonly number[];
    readonly ctrl: boolean;
}

/** The same row in `column`, or its last card when it is shorter. */
function sideways(context: MoveContext, column: number | undefined): BoardPosition | null {
    return column === undefined ? null : { column, row: Math.min(context.at.row, (context.counts[column] ?? 1) - 1) };
}

const MOVES: ReadonlyMap<string, (context: MoveContext) => BoardPosition | null> = new Map<string, (context: MoveContext) => BoardPosition | null>(Object.entries({
    ArrowDown: ({ at, count }) => ({ column: at.column, row: Math.min(count - 1, at.row + 1) }),
    ArrowUp: ({ at }) => ({ column: at.column, row: Math.max(0, at.row - 1) }),
    ArrowRight: (context) => sideways(context, context.filled.find((index) => index > context.at.column)),
    ArrowLeft: (context) => sideways(context, [...context.filled].reverse().find((index) => index < context.at.column)),
    Home: ({ at, filled, ctrl }) => ({ column: ctrl ? filled[0] ?? at.column : at.column, row: 0 }),
    End: ({ at, counts, filled, ctrl }) => {
        const column = ctrl ? filled[filled.length - 1] ?? at.column : at.column;
        return { column, row: (counts[column] ?? 1) - 1 };
    },
} satisfies Record<string, (context: MoveContext) => BoardPosition | null>));

/**
 * Where the arrow keys move the focus among the cards: Up/Down within a
 * column, Left/Right to the nearest column that has cards (keeping the row,
 * or the column's last card), Home/End to the column's first/last card,
 * Ctrl+Home/End to the board's first/last card. `counts` is the number of
 * cards in each column, left to right. Null for any other key, or no move.
 */
export function boardMove(key: string, at: BoardPosition, counts: readonly number[], ctrl = false): BoardPosition | null {
    const count = counts[at.column] ?? 0;
    const move = MOVES.get(key);
    if (count === 0 || !move) {
        return null;
    }
    const filled = counts.map((value, index) => (value > 0 ? index : -1)).filter((index) => index >= 0);
    const next = move({ at, count, counts, filled, ctrl });
    return next && (next.column !== at.column || next.row !== at.row) ? next : null;
}
