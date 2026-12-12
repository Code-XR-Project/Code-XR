import type { BranchFileDelta, BranchMetricsReport } from '@codexr/core/metrics/branchMetricsDelta';
import type { FutureRecord, FuturesSession } from '@codexr/core/futures/futuresModels';

/**
 * #1004: a stored futures session of three finished futures, as the core
 * writes it, for the board's view-model tests and the screenshot fixture:
 * A "Minimal change" (+1 complexity, 1 file), B "Clean structure" (2 files
 * changed, 1 added), C "Defensive and tested" (+3 complexity, 1 test file,
 * tests pass). The paths are fake absolute paths, to check none reaches the
 * renderer.
 */

const BASE = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
export const FIXTURE_REPO = '/home/person/projects/shop';
export const FIXTURE_WORKTREES = '/home/person/.config/code-xr-ide/worktrees/abc123';

function file(path: string, status: BranchFileDelta['status'], before: [number, number, number] | null, after: [number, number, number] | null, additions: number, deletions: number): BranchFileDelta {
    const side = (value: [number, number, number] | null) => (value ? { complexity: value[0], codeLines: value[1], functions: value[2] } : null);
    const b = side(before);
    const a = side(after);
    const zero = { complexity: 0, codeLines: 0, functions: 0 };
    const delta = { complexity: (a ?? zero).complexity - (b ?? zero).complexity, codeLines: (a ?? zero).codeLines - (b ?? zero).codeLines, functions: (a ?? zero).functions - (b ?? zero).functions };
    return { path, oldPath: null, status, additions, deletions, binary: false, measure: 'measured', before: b, after: a, delta, tone: delta.complexity > 0 ? 'worse' : delta.complexity < 0 ? 'better' : 'neutral' };
}

function report(files: BranchFileDelta[]): BranchMetricsReport {
    const sum = (pick: (f: BranchFileDelta) => number) => files.reduce((total, entry) => total + pick(entry), 0);
    const delta = { complexity: sum((f) => f.delta?.complexity ?? 0), codeLines: sum((f) => f.delta?.codeLines ?? 0), functions: sum((f) => f.delta?.functions ?? 0) };
    return {
        base: { mode: 'branch', ref: BASE, commit: BASE },
        files,
        totals: { before: { complexity: 10, codeLines: 120, functions: 6 }, after: { complexity: 10 + delta.complexity, codeLines: 120 + delta.codeLines, functions: 6 + delta.functions }, delta, additions: sum((f) => f.additions), deletions: sum((f) => f.deletions), measuredFiles: files.length },
        tone: delta.complexity > 0 ? 'worse' : 'neutral',
        notMeasured: 0,
        maxFiles: 80,
    };
}

function future(id: string, strategy: FutureRecord['strategy'], change: Partial<FutureRecord>): FutureRecord {
    return {
        id, strategy, status: 'ready',
        branch: `codexr/agent/future-${id.toLowerCase()}-${strategy.id}-1a2b3c`,
        worktreePath: `${FIXTURE_WORKTREES}/f-${id.toLowerCase()}`,
        cwd: `${FIXTURE_WORKTREES}/f-${id.toLowerCase()}`,
        agentSessionId: `claude-session-${id}`, chatId: `0000000${id.charCodeAt(0)}-1111-4222-8333-444444444444`,
        summary: null, commit: `${id.charCodeAt(0)}f00ba7deadbeef0000000000000000000000000`.slice(0, 40), report: null, tests: null, activity: null, costUsd: 0.18, error: null,
        startedAt: 1_765_500_000_000, finishedAt: 1_765_500_420_000,
        ...change,
    };
}

export function fixtureSession(overrides: Partial<FuturesSession> = {}): FuturesSession {
    return {
        version: 1,
        id: 'fmj2k3l4m5a1b2c3',
        task: 'Add a discount code to the checkout\nThe code is validated on the server and shown in the order summary.',
        host: 'ide',
        status: 'ready',
        repoRoot: FIXTURE_REPO,
        projectRoot: FIXTURE_REPO,
        baseCommit: BASE,
        baseBranch: 'main',
        testCommand: 'npm test',
        futures: [
            future('A', { id: 'minimal', label: 'Minimal change', brief: 'Make the smallest change that fully solves the task.' }, {
                report: report([file('src/checkout/price.ts', 'modified', [4, 40, 2], [5, 44, 2], 6, 1)]),
                tests: { command: 'npm test', passed: true, exitCode: 0, durationMs: 8200, outputTail: 'ok' },
                summary: 'Added an optional discount parameter to price() and applied it before tax.',
            }),
            future('B', { id: 'clean', label: 'Clean structure', brief: 'Solve the task with the cleanest design, even if it touches more files.' }, {
                report: report([
                    file('src/checkout/price.ts', 'modified', [4, 40, 2], [3, 36, 2], 5, 9),
                    file('src/checkout/order.ts', 'modified', [3, 30, 2], [3, 31, 2], 2, 1),
                    file('src/checkout/discount.ts', 'added', null, [3, 22, 2], 24, 0),
                ]),
                tests: { command: 'npm test', passed: true, exitCode: 0, durationMs: 8400, outputTail: 'ok' },
                summary: 'Extracted a discount module and called it from price() and the order summary.',
            }),
            future('C', { id: 'defensive', label: 'Defensive and tested', brief: 'Validate inputs, handle edge cases and add tests that cover the new behaviour.' }, {
                report: report([
                    file('src/checkout/price.ts', 'modified', [4, 40, 2], [7, 52, 2], 14, 2),
                    file('test/checkout/price.test.ts', 'added', null, [2, 30, 3], 34, 0),
                ]),
                tests: { command: 'npm test', passed: true, exitCode: 0, durationMs: 9100, outputTail: 'ok' },
                summary: 'Validated the code and the amount, rejected negative discounts and added five tests.',
            }),
        ],
        adoptedFutureId: null,
        baseDirty: false,
        createdAt: 1_765_500_000_000,
        updatedAt: 1_765_500_430_000,
        ...overrides,
    };
}
