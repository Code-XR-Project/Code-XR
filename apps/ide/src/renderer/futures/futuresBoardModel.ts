import type { SceneModes } from '../../shared/codexr.ts';
import {
    FUTURES_MAX_STRATEGIES, FUTURES_MIN_STRATEGIES, FUTURES_SCENE_MODE,
    type CriterionResult, type FutureRow, type FutureStatus, type FutureStrategyInput, type FutureView, type FuturesBoardState, type FuturesSessionView, type FuturesStartInput,
} from '../../shared/futures.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';

/**
 * #1004: the Futures board's pure view-model. Everything the board shows is
 * derived here from main's `FuturesBoardState` (statuses, the comparison
 * table, the winners per criterion, the trade-off sentences, the suggestion,
 * which buttons are enabled), and the start form's rows are edited here, so
 * the rules are unit-tested without a DOM. The numbers come from the shared
 * core's `compareFutures` (computed in main); only the words are the IDE's,
 * in the display language.
 */

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'crit';

const STATUS_KEYS: Readonly<Record<FutureStatus, MessageKey>> = {
    pending: 'futures.status.pending',
    preparing: 'futures.status.preparing',
    running: 'futures.status.running',
    measuring: 'futures.status.measuring',
    ready: 'futures.status.ready',
    failed: 'futures.status.failed',
    cancelled: 'futures.status.cancelled',
    adopted: 'futures.status.adopted',
    discarded: 'futures.status.discarded',
};

const STATUS_TONES: Readonly<Record<FutureStatus, Tone>> = {
    pending: 'neutral',
    preparing: 'accent',
    running: 'accent',
    measuring: 'accent',
    ready: 'ok',
    failed: 'crit',
    cancelled: 'neutral',
    adopted: 'ok',
    discarded: 'neutral',
};

const CRITERION_KEYS: Readonly<Record<CriterionResult['criterion'], MessageKey>> = {
    complexity: 'futures.criteria.complexity',
    size: 'futures.criteria.size',
    spread: 'futures.criteria.spread',
    hotspot: 'futures.criteria.hotspot',
    tests: 'futures.criteria.tests',
};

export function statusText(status: FutureStatus): string {
    return t(STATUS_KEYS[status]);
}

export function statusTone(status: FutureStatus): Tone {
    return STATUS_TONES[status];
}

export function isActive(status: FutureStatus): boolean {
    return status === 'pending' || status === 'preparing' || status === 'running' || status === 'measuring';
}

/** "+3", "-2", "0". */
export function signed(value: number): string {
    return value > 0 ? `+${value}` : String(value);
}

// ---- Cards -----------------------------------------------------------------

export interface FutureCardModel {
    readonly id: string;
    readonly label: string;
    readonly brief: string;
    readonly status: FutureStatus;
    readonly statusText: string;
    readonly tone: Tone;
    /** The activity line: the permission wait first, else what the agent does, else the error. */
    readonly activity: string | null;
    readonly waiting: boolean;
    readonly error: string | null;
    readonly summary: string | null;
    readonly testsText: string | null;
    readonly testsTone: Tone;
    readonly filesText: string;
    /** False while the future works and has nothing measured yet (no "No file changed" too early). */
    readonly filesShown: boolean;
    readonly files: readonly { readonly path: string; readonly status: string; readonly delta: string | null }[];
    readonly suggested: boolean;
    readonly adopted: boolean;
    readonly branch: string | null;
    readonly canOpenChat: boolean;
    readonly canOpenDiff: boolean;
    readonly canAdopt: boolean;
}

function testsTextOf(future: FutureView): { readonly text: string | null; readonly tone: Tone } {
    if (!future.tests) {
        return { text: null, tone: 'neutral' };
    }
    return future.tests.passed
        ? { text: t('futures.testsPassed'), tone: 'ok' }
        : { text: t('futures.testsFailed', { code: future.tests.exitCode === null ? '-' : String(future.tests.exitCode) }), tone: 'crit' };
}

const FILE_LETTERS: Readonly<Record<string, string>> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };

export function futureCard(future: FutureView, session: FuturesSessionView, idle: boolean): FutureCardModel {
    const tests = testsTextOf(future);
    const closed = session.status === 'adopted' || session.status === 'discarded';
    const worktreeAlive = !closed && future.status !== 'discarded' && future.branch !== null;
    const count = future.files.length;
    return {
        id: future.id,
        label: future.label,
        brief: future.brief,
        status: future.status,
        statusText: statusText(future.status),
        tone: future.waitingForPermission ? 'warn' : statusTone(future.status),
        activity: future.waitingForPermission ? t('futures.waitingPermission', { id: future.id }) : future.activity,
        waiting: future.waitingForPermission,
        error: future.status === 'failed' || future.status === 'cancelled' ? future.error : null,
        summary: future.summary,
        testsText: tests.text,
        testsTone: tests.tone,
        filesText: count === 0 ? t('futures.noFiles') : count === 1 ? t('futures.filesOne') : t('futures.files', { count }),
        filesShown: count > 0 || !isActive(future.status),
        files: future.files.map((file) => ({ path: file.path, status: FILE_LETTERS[file.status] ?? 'M', delta: file.complexityDelta === null || file.complexityDelta === 0 ? null : signed(file.complexityDelta) })),
        suggested: !closed && session.comparison.suggestion?.futureId === future.id,
        adopted: session.adoptedFutureId === future.id,
        branch: future.branch,
        canOpenChat: future.chatId !== null,
        // The diff is the chat's Changes view on its worktree: gone with the worktree.
        canOpenDiff: future.chatId !== null && worktreeAlive,
        canAdopt: idle && !closed && future.status === 'ready' && future.commit !== null,
    };
}

// ---- The comparison table ----------------------------------------------------

export const TABLE_COLUMNS: readonly MessageKey[] = [
    'futures.compare.future',
    'futures.compare.status',
    'futures.compare.complexity',
    'futures.compare.testComplexity',
    'futures.compare.loc',
    'futures.compare.functions',
    'futures.compare.files',
    'futures.compare.lines',
    'futures.compare.tests',
];

export interface TableRowModel {
    readonly id: string;
    readonly future: string;
    readonly status: string;
    readonly measured: boolean;
    /** Δ complexity, Δ test complexity, Δ LOC, Δ functions, files, lines; "–" when not measured. */
    readonly cells: readonly string[];
    readonly tests: string;
    /** Which numeric cells hold a criterion's best value (indexes into `cells`). */
    readonly best: readonly number[];
    readonly suggested: boolean;
}

function testsCell(row: FutureRow): string {
    return row.tests === 'none' ? '–' : row.tests === 'passed' ? t('futures.testsPassed') : t('futures.tradeoff.testsFail');
}

export function tableRows(session: FuturesSessionView): TableRowModel[] {
    const winners = (criterion: CriterionResult['criterion']): readonly string[] => session.comparison.criteria.find((entry) => entry.criterion === criterion)?.winners ?? [];
    return session.comparison.rows.map((row) => {
        const best: number[] = [];
        if (winners('complexity').includes(row.id)) {
            best.push(0);
        }
        if (winners('spread').includes(row.id)) {
            best.push(4);
        }
        if (winners('size').includes(row.id)) {
            best.push(5);
        }
        return {
            id: row.id,
            future: `${row.id} · ${row.label}`,
            status: statusText(row.status),
            measured: row.measured,
            cells: row.measured
                ? [signed(row.complexityDelta), signed(row.testComplexityDelta), signed(row.codeLinesDelta), signed(row.functionsDelta), String(row.filesChanged), `+${row.additions}/-${row.deletions}`]
                : ['–', '–', '–', '–', '–', '–'],
            tests: testsCell(row),
            best: row.measured ? best : [],
            suggested: session.comparison.suggestion?.futureId === row.id && session.status !== 'adopted' && session.status !== 'discarded',
        };
    });
}

export interface CriterionLine {
    readonly label: string;
    readonly winners: string;
    readonly decided: boolean;
}

export function criterionLines(session: FuturesSessionView): CriterionLine[] {
    return session.comparison.criteria.map((entry) => ({
        label: t(CRITERION_KEYS[entry.criterion]),
        winners: entry.winners.length > 0 ? entry.winners.join(', ') : t('futures.criteria.none'),
        decided: entry.winners.length > 0,
    }));
}

function comparedRows(session: FuturesSessionView): FutureRow[] {
    return session.comparison.rows.filter((row) => row.measured && (row.status === 'ready' || row.status === 'adopted'));
}

/** What sets each measured future apart, one sentence each (the core's trade-offs, in the display language). */
export function tradeoffLines(session: FuturesSessionView): string[] {
    const rows = comparedRows(session);
    if (rows.length < 2) {
        return [];
    }
    return rows.map((row) => {
        const parts = [
            t('futures.tradeoff.complexity', { delta: signed(row.complexityDelta) }),
            t('futures.tradeoff.lines', { added: row.additions, removed: row.deletions, files: row.filesChanged === 1 ? t('futures.tradeoff.fileCount') : t('futures.tradeoff.filesCount', { count: row.filesChanged }) }),
        ];
        if (row.filesAdded > 0) {
            parts.push(row.filesAdded === 1 ? t('futures.tradeoff.newFile') : t('futures.tradeoff.newFiles', { count: row.filesAdded }));
        }
        if (row.testFilesChanged > 0) {
            parts.push(row.testFilesChanged === 1 ? t('futures.tradeoff.testFile') : t('futures.tradeoff.testFiles', { count: row.testFilesChanged }));
        }
        if (row.hotspot) {
            parts.push(t('futures.tradeoff.hotspot', { path: row.hotspot.path, delta: signed(row.hotspot.complexityDelta) }));
        }
        if (row.tests !== 'none') {
            parts.push(row.tests === 'passed' ? t('futures.tradeoff.testsPass') : t('futures.tradeoff.testsFail'));
        }
        const others = rows.filter((other) => other.id !== row.id);
        const least = Math.min(...others.map((other) => other.complexityDelta));
        if (row.complexityDelta < least) {
            parts.push(t('futures.tradeoff.least', { below: least - row.complexityDelta }));
        }
        return `${row.id} (${row.label}): ${parts.join(', ')}.`;
    });
}

export interface SuggestionModel {
    readonly futureId: string;
    readonly text: string;
    readonly caveat: string;
}

/** The core's balanced suggestion (which future), explained with the criteria it wins. */
export function suggestionOf(session: FuturesSessionView): SuggestionModel | null {
    const suggestion = session.comparison.suggestion;
    if (!suggestion || session.status === 'adopted' || session.status === 'discarded') {
        return null;
    }
    const row = session.comparison.rows.find((entry) => entry.id === suggestion.futureId);
    if (!row) {
        return null;
    }
    const wins = session.comparison.criteria.filter((entry) => entry.winners.includes(row.id)).map((entry) => t(CRITERION_KEYS[entry.criterion]).toLowerCase());
    const text = wins.length > 0
        ? t('futures.suggestion.wins', { id: row.id, label: row.label, criteria: wins.join(', ') })
        : t('futures.suggestion.compromise', { id: row.id, label: row.label });
    const failed = comparedRows(session).some((entry) => entry.tests === 'failed');
    return { futureId: row.id, text: failed ? `${text} ${t('futures.suggestion.testsLeftOut')}` : text, caveat: t('futures.suggestion.caveat') };
}

// ---- The board -----------------------------------------------------------------

export interface BoardModel {
    /** `form`: no session yet (or the person asked for a new one); `session`: the latest one. */
    readonly session: FuturesSessionView | null;
    readonly sessionStatus: string | null;
    readonly sessionTone: Tone;
    readonly baseText: string | null;
    readonly notices: readonly string[];
    readonly cards: readonly FutureCardModel[];
    readonly table: readonly TableRowModel[];
    readonly criteria: readonly CriterionLine[];
    readonly tradeoffs: readonly string[];
    readonly suggestion: SuggestionModel | null;
    readonly tableWaiting: boolean;
    readonly canCancelAll: boolean;
    readonly canDiscardAll: boolean;
    /** A new exploration can start (none open, and the folder allows it). */
    readonly canExplore: boolean;
    readonly unavailable: string | null;
}

export function boardModel(state: FuturesBoardState): BoardModel {
    const session = state.session;
    const unavailable = state.availability.ok ? null : state.availability.message;
    if (!session) {
        return {
            session: null, sessionStatus: null, sessionTone: 'neutral', baseText: null, notices: [], cards: [], table: [], criteria: [], tradeoffs: [], suggestion: null,
            tableWaiting: false, canCancelAll: false, canDiscardAll: false, canExplore: state.availability.ok, unavailable,
        };
    }
    const closed = session.status === 'adopted' || session.status === 'discarded';
    const active = session.futures.some((future) => isActive(future.status));
    const otherHost = session.host !== 'ide' && session.status === 'running';
    const idle = !active && !otherHost;
    const notices: string[] = [];
    if (session.baseDirty && !closed) {
        notices.push(t('futures.baseDirty'));
    }
    if (otherHost) {
        notices.push(t('futures.otherHost'));
    }
    const sessionStatus = session.status === 'running' ? t('futures.session.running')
        : session.status === 'ready' ? t('futures.session.ready')
            : session.status === 'adopted' ? t('futures.session.adopted', { id: session.adoptedFutureId ?? '?' })
                : t('futures.session.discarded');
    const compared = comparedRows(session).length;
    return {
        session,
        sessionStatus,
        sessionTone: session.status === 'running' ? 'accent' : session.status === 'ready' ? 'ok' : session.status === 'adopted' ? 'ok' : 'neutral',
        baseText: session.baseBranch ? t('futures.base', { commit: session.baseCommit, branch: session.baseBranch }) : t('futures.baseDetached', { commit: session.baseCommit }),
        notices,
        cards: session.futures.map((future) => futureCard(future, session, idle)),
        table: tableRows(session),
        criteria: criterionLines(session),
        tradeoffs: tradeoffLines(session),
        suggestion: suggestionOf(session),
        tableWaiting: compared < 2,
        canCancelAll: session.live && active,
        canDiscardAll: !closed && !otherHost,
        canExplore: closed && state.availability.ok,
        unavailable,
    };
}

// ---- The start form -----------------------------------------------------------------

export interface StrategyRow {
    readonly label: string;
    readonly brief: string;
}

export function letterOf(index: number): string {
    return String.fromCharCode(65 + index);
}

export function defaultRows(defaults: readonly FutureStrategyInput[]): StrategyRow[] {
    return defaults.slice(0, FUTURES_MAX_STRATEGIES).map((entry) => ({ label: entry.label, brief: entry.brief }));
}

export function canAddRow(rows: readonly StrategyRow[]): boolean {
    return rows.length < FUTURES_MAX_STRATEGIES;
}

export function canRemoveRow(rows: readonly StrategyRow[]): boolean {
    return rows.length > FUTURES_MIN_STRATEGIES;
}

export function addRow(rows: readonly StrategyRow[]): StrategyRow[] {
    return canAddRow(rows) ? [...rows, { label: '', brief: '' }] : [...rows];
}

export function removeRow(rows: readonly StrategyRow[], index: number): StrategyRow[] {
    return canRemoveRow(rows) ? rows.filter((_, at) => at !== index) : [...rows];
}

/** The form's request, or the key of what is wrong with it (main checks again). */
export function startInputOf(task: string, rows: readonly StrategyRow[], testCommand: string): { readonly input: FuturesStartInput } | { readonly error: MessageKey } {
    const text = task.trim();
    if (!text) {
        return { error: 'futures.form.error.task' };
    }
    const strategies = rows
        .map((row) => ({ label: row.label.replace(/\s+/g, ' ').trim(), brief: row.brief.trim() }))
        .filter((row) => row.label || row.brief);
    if (strategies.length < FUTURES_MIN_STRATEGIES || strategies.length > FUTURES_MAX_STRATEGIES) {
        return { error: 'futures.form.error.count' };
    }
    if (strategies.some((row) => !row.label)) {
        return { error: 'futures.form.error.name' };
    }
    if (new Set(strategies.map((row) => row.label.toLowerCase())).size !== strategies.length) {
        return { error: 'futures.form.error.duplicate' };
    }
    const command = testCommand.trim();
    return { input: { task: text, strategies: strategies.map((row) => ({ label: row.label, brief: row.brief || row.label })), testCommand: command || null } };
}

// ---- Open in XR -----------------------------------------------------------------

/**
 * What "Open in XR" does with this window's scene: `analyse` when no scene is
 * open (the project's XR analysis starts), `switch` when the scene offers the
 * futures mode, `unavailable` when its analysis has no such mode yet.
 */
export function xrAction(modes: SceneModes | null): 'analyse' | 'switch' | 'unavailable' {
    if (!modes) {
        return 'analyse';
    }
    const futures = modes.modes.find((mode) => mode.id === FUTURES_SCENE_MODE);
    return futures && futures.enabled ? 'switch' : 'unavailable';
}
