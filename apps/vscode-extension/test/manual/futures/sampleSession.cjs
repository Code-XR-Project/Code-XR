/**
 * The Alternative futures sample (#1006), no side effects: a small shop
 * project's classic analysis rows and one futures session over it with the
 * three default strategies (Minimal change: +1 complexity in one file; Clean
 * structure: two files edited, one new; Defensive and tested: +3
 * complexity, a new test file). buildSampleDataset.cjs writes the JSON the
 * harness loads; the unit tests build their sessions from here.
 */
const path = require('node:path');

/** [path, LOC, average complexity per function, functions] */
const FILES = [
    ['src/cart.ts', 182, 2.4, 11], ['src/pricing.ts', 140, 3, 6], ['src/checkout.ts', 210, 2.8, 9], ['src/inventory.ts', 96, 1.9, 7],
    ['src/api/routes.ts', 74, 1.2, 5], ['src/api/handlers.ts', 260, 3.1, 14], ['src/api/auth.ts', 118, 2.5, 6], ['src/api/errors.ts', 40, 1, 4],
    ['src/models/order.ts', 88, 1.4, 5], ['src/models/product.ts', 64, 1.2, 4], ['src/models/user.ts', 58, 1.3, 4], ['src/models/payment.ts', 92, 2, 5],
    ['src/util/log.ts', 30, 1, 3], ['src/util/money.ts', 52, 1.8, 4], ['src/util/dates.ts', 46, 1.6, 4], ['src/util/validate.ts', 70, 2.6, 5],
    ['src/ui/cartView.ts', 150, 2.2, 8], ['src/ui/productList.ts', 120, 1.9, 7], ['src/ui/header.ts', 44, 1, 3], ['src/ui/checkoutForm.ts', 176, 3.4, 8],
    ['test/cart.test.ts', 130, 1.1, 12], ['test/pricing.test.ts', 84, 1, 8], ['scripts/seed.ts', 66, 1.5, 3],
];

const BASE = 'b7e3c1d9a2f4e6b8c0d1e2f3a4b5c6d7e8f9a0b1';
const T0 = Date.UTC(2026, 11, 12, 9, 0, 0);

function metrics(complexity, codeLines, functions) {
    return { complexity, codeLines, functions };
}

function file(filePath, status, additions, deletions, before, after) {
    const delta = metrics((after?.complexity ?? 0) - (before?.complexity ?? 0), (after?.codeLines ?? 0) - (before?.codeLines ?? 0), (after?.functions ?? 0) - (before?.functions ?? 0));
    const tone = delta.complexity > 0 ? 'worse' : delta.complexity < 0 ? 'better' : 'same';
    return { path: filePath, oldPath: null, status, additions, deletions, binary: false, measure: 'measured', before, after, delta, tone };
}

function report(files) {
    const sum = (side) => files.reduce((total, entry) => metrics(total.complexity + (entry[side]?.complexity ?? 0), total.codeLines + (entry[side]?.codeLines ?? 0), total.functions + (entry[side]?.functions ?? 0)), metrics(0, 0, 0));
    const before = sum('before');
    const after = sum('after');
    const delta = metrics(after.complexity - before.complexity, after.codeLines - before.codeLines, after.functions - before.functions);
    return {
        base: { mode: 'branch', ref: BASE, commit: BASE },
        files,
        totals: { before, after, delta, additions: files.reduce((t, f) => t + f.additions, 0), deletions: files.reduce((t, f) => t + f.deletions, 0), measuredFiles: files.length },
        tone: delta.complexity > 0 ? 'worse' : delta.complexity < 0 ? 'better' : 'same',
        notMeasured: 0,
        maxFiles: 80,
    };
}

const pricing = metrics(18, 140, 6);
const checkout = metrics(25, 210, 9);

const REPORTS = {
    A: report([file('src/pricing.ts', 'modified', 9, 2, pricing, metrics(19, 147, 6))]),
    B: report([
        file('src/pricing.ts', 'modified', 6, 22, pricing, metrics(16, 124, 5)),
        file('src/checkout.ts', 'modified', 8, 3, checkout, metrics(26, 215, 9)),
        file('src/discounts.ts', 'added', 48, 0, null, metrics(5, 42, 3)),
    ]),
    C: report([
        file('src/pricing.ts', 'modified', 21, 2, pricing, metrics(21, 158, 7)),
        file('test/discount.test.ts', 'added', 64, 0, null, metrics(6, 58, 6)),
    ]),
};

const STRATEGIES = [
    { id: 'minimal', label: 'Minimal change', brief: 'The smallest change that does the job.' },
    { id: 'clean', label: 'Clean structure', brief: 'Put the new behaviour where it belongs.' },
    { id: 'defensive', label: 'Defensive and tested', brief: 'Validate inputs and add tests.' },
];

function future(index, overrides) {
    const id = 'ABC'[index];
    const strategy = STRATEGIES[index];
    const worktree = `/home/dev/.codexr/worktrees/shop-future-${id.toLowerCase()}`;
    return {
        id,
        strategy,
        status: 'ready',
        branch: `codexr/agent/fsample-${id.toLowerCase()}`,
        worktreePath: worktree,
        cwd: worktree,
        agentSessionId: `agent-${id}`,
        chatId: null,
        summary: `${strategy.label}: discount codes are applied at checkout.`,
        commit: `c0ffee${index}0000000000000000000000000000000`.slice(0, 40),
        report: REPORTS[id],
        tests: { command: 'npm test', passed: true, exitCode: 0, durationMs: 4200 + index * 900, outputTail: 'all tests passed' },
        activity: null,
        costUsd: 0.4 + index * 0.15,
        error: null,
        startedAt: T0 + 1000,
        finishedAt: T0 + 240000 + index * 60000,
        ...overrides,
    };
}

function session(futures, status = 'ready') {
    return {
        version: 1,
        id: 'f1765530000000abcd',
        task: 'Add a discount code to the checkout: the customer types a code, the order total drops by its amount.',
        host: 'ide',
        status,
        repoRoot: '/home/dev/shop',
        projectRoot: '/home/dev/shop',
        baseCommit: BASE,
        baseBranch: 'main',
        testCommand: 'npm test',
        futures,
        adoptedFutureId: null,
        baseDirty: false,
        createdAt: T0,
        updatedAt: T0 + 400000,
    };
}

const data = FILES.map(([relativePath, codeLines, average, functionCount]) => ({
    relativePath, fileName: path.basename(relativePath), codeLines, totalLines: Math.round(codeLines * 1.25),
    cyclomaticComplexityNumber: average, functionCount, maxComplexity: Math.ceil(average * 2), language: 'TypeScript',
}));
// The base files as futuresSceneService.readBaseFiles reads them (total complexity = average x functions).
const baseFiles = data.map((row) => ({ path: row.relativePath, loc: row.codeLines, complexity: Math.round(row.cyclomaticComplexityNumber * row.functionCount) }));

const ready = session([future(0), future(1), future(2)]);
const running = session([
    future(0),
    future(1, { status: 'measuring', report: null, tests: null, activity: 'Committing and measuring the result', commit: null, finishedAt: null }),
    future(2, { status: 'running', report: null, tests: null, activity: 'Editing test/discount.test.ts', commit: null, finishedAt: null }),
], 'running');

module.exports = { FILES, REPORTS, session, future, data, baseFiles, ready, running };
