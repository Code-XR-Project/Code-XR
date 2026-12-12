import type { BranchFileDelta } from '../metrics/branchMetricsDelta';
import { signed } from '../metrics/branchMetricsDelta';
import { isFutureAdoptable, type FutureRecord, type FuturesSession } from './futuresModels';

/**
 * Comparing alternative futures (#997): what each finished future did to the
 * code, measured against the same base commit by the shared branch
 * comparison (#946), set side by side. Every number is shown; the "balanced"
 * suggestion is a sum of plain ranks the panel explains, never a hidden
 * score. Pure: the IDE board, the VS Code panel, the Markdown report and the
 * XR plaques read the same rows.
 */

/** Test code is counted apart: a defensive future that adds tests should not look "more complex" for it. */
const TEST_PATH = /(^|\/)(tests?|__tests__|specs?|test-?utils?)\/|[._-](test|spec)s?\.[a-z0-9]+$/i;

export function isTestPath(filePath: string): boolean {
    return TEST_PATH.test(filePath.replace(/\\/g, '/'));
}

export interface FutureHotspot {
    readonly path: string;
    readonly complexityDelta: number;
}

export interface FutureRow {
    readonly id: string;
    readonly label: string;
    readonly status: FutureRecord['status'];
    readonly measured: boolean;
    /** Complexity added to non-test code (sum of the functions' cyclomatic complexity, after - before). */
    readonly complexityDelta: number;
    /** Complexity added to test files. */
    readonly testComplexityDelta: number;
    readonly codeLinesDelta: number;
    readonly functionsDelta: number;
    readonly filesChanged: number;
    readonly filesAdded: number;
    readonly filesDeleted: number;
    readonly testFilesChanged: number;
    readonly additions: number;
    readonly deletions: number;
    /** The file whose complexity grew most, when one grew. */
    readonly hotspot: FutureHotspot | null;
    /** `passed` / `failed`; `none` without a test command or before it ran. */
    readonly tests: 'passed' | 'failed' | 'none';
    readonly notMeasured: number;
    readonly durationMs: number | null;
    readonly costUsd: number | null;
}

export type FuturesCriterion = 'complexity' | 'size' | 'spread' | 'hotspot' | 'tests';

export const CRITERION_LABELS: Readonly<Record<FuturesCriterion, string>> = Object.freeze({
    complexity: 'Least complexity added',
    size: 'Smallest diff',
    spread: 'Fewest files touched',
    hotspot: 'No single file grows much',
    tests: 'Tests pass',
});

export interface CriterionResult {
    readonly criterion: FuturesCriterion;
    readonly label: string;
    /** The futures that share the best value (empty when no future qualifies). */
    readonly winners: readonly string[];
}

export interface FuturesSuggestion {
    readonly futureId: string;
    readonly reason: string;
}

export interface FuturesComparison {
    readonly rows: readonly FutureRow[];
    readonly criteria: readonly CriterionResult[];
    /** One sentence per future on what sets it apart. */
    readonly tradeoffs: readonly string[];
    /** Null until at least two futures are ready. */
    readonly suggestion: FuturesSuggestion | null;
}

function hotspotOf(files: readonly BranchFileDelta[]): FutureHotspot | null {
    let best: FutureHotspot | null = null;
    for (const file of files) {
        const grown = file.delta?.complexity ?? 0;
        if (grown > 0 && !isTestPath(file.path) && (!best || grown > best.complexityDelta)) {
            best = { path: file.path, complexityDelta: grown };
        }
    }
    return best;
}

interface FileStats {
    readonly complexityDelta: number;
    readonly testComplexityDelta: number;
    readonly filesAdded: number;
    readonly filesDeleted: number;
    readonly testFilesChanged: number;
}

function fileStats(files: readonly BranchFileDelta[]): FileStats {
    let complexityDelta = 0;
    let testComplexityDelta = 0;
    let testFilesChanged = 0;
    for (const file of files) {
        const delta = file.delta?.complexity ?? 0;
        if (isTestPath(file.path)) {
            testComplexityDelta += delta;
            testFilesChanged += 1;
        } else {
            complexityDelta += delta;
        }
    }
    return {
        complexityDelta,
        testComplexityDelta,
        testFilesChanged,
        filesAdded: files.filter((file) => file.status === 'added').length,
        filesDeleted: files.filter((file) => file.status === 'deleted').length,
    };
}

function durationOf(future: FutureRecord): number | null {
    return future.startedAt !== null && future.finishedAt !== null ? Math.max(0, future.finishedAt - future.startedAt) : null;
}

function testsOf(future: FutureRecord): FutureRow['tests'] {
    if (!future.tests) {
        return 'none';
    }
    return future.tests.passed ? 'passed' : 'failed';
}

function totalsOf(report: FutureRecord['report']): Pick<FutureRow, 'codeLinesDelta' | 'functionsDelta' | 'additions' | 'deletions' | 'notMeasured'> {
    if (!report) {
        return { codeLinesDelta: 0, functionsDelta: 0, additions: 0, deletions: 0, notMeasured: 0 };
    }
    const { delta, additions, deletions } = report.totals;
    return { codeLinesDelta: delta.codeLines, functionsDelta: delta.functions, additions, deletions, notMeasured: report.notMeasured };
}

/** One future's row of the comparison. */
export function futureRow(future: FutureRecord): FutureRow {
    const report = future.report;
    const files = report?.files ?? [];
    return {
        id: future.id,
        label: future.strategy.label,
        status: future.status,
        measured: report !== null,
        ...fileStats(files),
        ...totalsOf(report),
        filesChanged: files.length,
        hotspot: hotspotOf(files),
        tests: testsOf(future),
        durationMs: durationOf(future),
        costUsd: future.costUsd,
    };
}

/** Lower is better for every criterion but tests; `null` leaves a row out of that criterion. */
function criterionValue(row: FutureRow, criterion: FuturesCriterion): number | null {
    switch (criterion) {
        case 'complexity': return row.complexityDelta;
        case 'size': return row.additions + row.deletions;
        case 'spread': return row.filesChanged;
        case 'hotspot': return row.hotspot?.complexityDelta ?? 0;
        case 'tests': return row.tests === 'none' ? null : row.tests === 'passed' ? 0 : 1;
    }
}

const CRITERIA: readonly FuturesCriterion[] = ['complexity', 'size', 'spread', 'hotspot', 'tests'];

function winnersOf(rows: readonly FutureRow[], criterion: FuturesCriterion): string[] {
    const values = rows.map((row) => [row.id, criterionValue(row, criterion)] as const).filter((entry): entry is readonly [string, number] => entry[1] !== null);
    if (values.length === 0) {
        return [];
    }
    const best = Math.min(...values.map(([, value]) => value));
    if (criterion === 'tests' && best !== 0) {
        return [];
    }
    const winners = values.filter(([, value]) => value === best).map(([id]) => id);
    // A criterion every future ties on tells nothing apart: it names no winner.
    return winners.length === rows.length ? [] : winners;
}

/** The 0-based rank of a row on a criterion among `rows` (ties share the rank). */
function rankOf(rows: readonly FutureRow[], row: FutureRow, criterion: FuturesCriterion): number | null {
    const value = criterionValue(row, criterion);
    if (value === null) {
        return null;
    }
    return rows.filter((other) => {
        const otherValue = criterionValue(other, criterion);
        return otherValue !== null && otherValue < value;
    }).length;
}

function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** What sets one ready future apart, in one sentence. */
function tradeoffOf(row: FutureRow, rows: readonly FutureRow[]): string {
    const parts = [
        `${signed(row.complexityDelta)} complexity`,
        `+${row.additions}/-${row.deletions} lines in ${plural(row.filesChanged, 'file')}`,
    ];
    if (row.filesAdded > 0) {
        parts.push(`${plural(row.filesAdded, 'new file')}`);
    }
    if (row.testFilesChanged > 0) {
        parts.push(`${plural(row.testFilesChanged, 'test file')} written or changed`);
    }
    if (row.hotspot) {
        parts.push(`most growth in ${row.hotspot.path} (${signed(row.hotspot.complexityDelta)})`);
    }
    if (row.tests !== 'none') {
        parts.push(row.tests === 'passed' ? 'tests pass' : 'tests FAIL');
    }
    const others = rows.filter((other) => other.id !== row.id);
    if (others.length > 0) {
        const least = Math.min(...others.map((other) => other.complexityDelta));
        if (row.complexityDelta < least) {
            parts.push(`the least complexity of all (${least - row.complexityDelta} below the next)`);
        }
    }
    return `${row.id} (${row.label}): ${parts.join(', ')}.`;
}

/**
 * The balanced suggestion: among the ready futures (and, when tests ran, only
 * those whose tests pass if any do), the lowest sum of ranks over the
 * criteria; ties go to the smaller diff. The reason names the criteria it
 * wins.
 */
/** When tests ran and some pass, only the passing futures can be suggested. */
function candidatesOf(rows: readonly FutureRow[]): readonly FutureRow[] {
    const passing = rows.filter((row) => row.tests === 'passed');
    return rows.some((row) => row.tests !== 'none') && passing.length > 0 ? passing : rows;
}

function bestOf(rows: readonly FutureRow[], candidates: readonly FutureRow[]): FutureRow | null {
    const size = (row: FutureRow): number => row.additions + row.deletions;
    const scored = candidates.map((row) => ({ row, score: CRITERIA.reduce((sum, criterion) => sum + (rankOf(rows, row, criterion) ?? 0), 0) }));
    scored.sort((a, b) => a.score - b.score || size(a.row) - size(b.row));
    return scored[0]?.row ?? null;
}

function suggestionOf(rows: readonly FutureRow[], criteria: readonly CriterionResult[]): FuturesSuggestion | null {
    const candidates = candidatesOf(rows);
    const best = rows.length >= 2 ? bestOf(rows, candidates) : null;
    if (!best) {
        return null;
    }
    const wins = criteria.filter((entry) => entry.winners.includes(best.id)).map((entry) => entry.label.toLowerCase());
    const because = wins.length > 0 ? `it is best on ${wins.join(', ')}` : 'it is the best compromise across the criteria, without winning any outright';
    const leftOut = rows.filter((row) => !candidates.includes(row) && row.tests === 'failed').map((row) => row.id);
    const testsNote = leftOut.length > 0 ? ` Left out because their tests fail: ${leftOut.join(', ')}.` : '';
    return {
        futureId: best.id,
        reason: `Balanced choice: ${best.id} (${best.label}), because ${because}.${testsNote} This is a suggestion from the numbers only; read the diffs before adopting.`,
    };
}

/** The comparison of a session's futures: every row, the measured ones compared. */
export function compareFutures(session: Pick<FuturesSession, 'futures'>): FuturesComparison {
    const rows = session.futures.map(futureRow);
    const ready = session.futures.filter((future) => isFutureAdoptable(future) || future.status === 'adopted').map(futureRow);
    const criteria = CRITERIA.map((criterion): CriterionResult => ({
        criterion,
        label: CRITERION_LABELS[criterion],
        winners: ready.length >= 2 ? winnersOf(ready, criterion) : [],
    }));
    return {
        rows,
        criteria,
        tradeoffs: ready.map((row) => tradeoffOf(row, ready)),
        suggestion: suggestionOf(ready, criteria),
    };
}

function cell(value: string): string {
    return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

const STATUS_TEXT: Readonly<Record<FutureRecord['status'], string>> = Object.freeze({
    pending: 'waiting',
    preparing: 'creating its worktree',
    running: 'agent working',
    measuring: 'measuring',
    ready: 'ready',
    failed: 'failed',
    cancelled: 'cancelled',
    adopted: 'ADOPTED',
    discarded: 'discarded',
});

export function futureStatusText(status: FutureRecord['status']): string {
    return STATUS_TEXT[status];
}

function markdownRow(row: FutureRow): string {
    const cells = row.measured
        ? [signed(row.complexityDelta), signed(row.testComplexityDelta), signed(row.codeLinesDelta), signed(row.functionsDelta), String(row.filesChanged), `+${row.additions}/-${row.deletions}`]
        : ['-', '-', '-', '-', '-', '-'];
    return `| ${cell(`${row.id} · ${row.label}`)} | ${futureStatusText(row.status)} | ${cells.join(' | ')} | ${row.tests} |`;
}

function bulletSection(title: string, items: readonly string[]): string[] {
    return items.length > 0 ? ['', `## ${title}`, '', ...items.map((item) => `- ${item}`)] : [];
}

function futureNotes(future: FutureRecord): string[] {
    if (!future.summary && !future.error) {
        return [];
    }
    return [
        '',
        `## ${future.id} · ${future.strategy.label}`,
        '',
        ...(future.error ? [`**Error:** ${future.error}`, ''] : []),
        ...(future.summary ? [future.summary] : []),
    ];
}

/** The whole comparison as Markdown (the VS Code report and the evidence files). */
export function futuresMarkdown(session: FuturesSession, comparison: FuturesComparison = compareFutures(session)): string {
    const base = `Base: \`${session.baseCommit.slice(0, 10)}\`${session.baseBranch ? ` on ${session.baseBranch}` : ''}${session.testCommand ? ` · tests: \`${session.testCommand}\`` : ''}`;
    const lines: string[] = [
        '# Alternative futures',
        '',
        `**Task:** ${session.task.split(/\r?\n/)[0] ?? ''}`,
        '',
        base,
        '',
        '| Future | Status | Δ complexity | Δ test complexity | Δ LOC | Δ functions | Files | Lines +/- | Tests |',
        '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
        ...comparison.rows.map(markdownRow),
        ...bulletSection('Best per criterion', comparison.criteria.filter((entry) => entry.winners.length > 0).map((entry) => `${entry.label}: ${entry.winners.join(', ')}`)),
        ...bulletSection('Trade-offs', comparison.tradeoffs),
        ...(comparison.suggestion ? ['', `> ${comparison.suggestion.reason}`] : []),
        ...session.futures.flatMap(futureNotes),
    ];
    return `${lines.join('\n')}\n`;
}
