import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readMetrics, type FileMetrics } from '../src/main/agents/tools/analysisQueries.ts';
import { computeMetricDelta, formatMetricDelta, freshnessOfSettle, metricTotals, pendingSummary, toTurnMetricDeltaView } from '../src/main/analysis/metricDelta.ts';
import { metricDeltaHeadline, metricDeltaPending } from '../src/renderer/agentFirst/changesModel.ts';
import { removeDeletedFileFromXRFormat, upsertXRFiles, withRootRelativePaths, type AnalysisFileEntry } from '@codexr/core/analysis/watchers/directoryReanalysisData';

/** AF9 (#274): the metric delta of an agent's turn, from two analyses' records. */

/** A record shaped like the backend's XR directory output (xr_field_schema.py, XR_DIRECTORY_FIELDS). */
function record(relativePath: string, metrics: Record<string, number>, language = 'TypeScript'): FileMetrics {
    return {
        fileName: path.posix.basename(relativePath),
        filePath: `/project/${relativePath}`,
        relativePath,
        language,
        totalLines: 0, codeLines: 0, commentLines: 0, blankLines: 0, commentRatio: 0,
        classCount: 0, functionCount: 0, maxComplexity: 0, cyclomaticComplexityNumber: 0,
        highComplexityFunctions: 0, criticalComplexityFunctions: 0,
        averageFunctionParameters: 0, maxFunctionParameters: 0, averageFunctionLines: 0, maxFunctionLines: 0,
        fileSizeBytes: 0,
        ...metrics,
    };
}

const before = [
    record('src/a.ts', { totalLines: 120, codeLines: 100, functionCount: 5, maxComplexity: 12, cyclomaticComplexityNumber: 3, highComplexityFunctions: 1 }),
    record('src/b.ts', { totalLines: 50, codeLines: 40, functionCount: 2, maxComplexity: 3, cyclomaticComplexityNumber: 1 }),
    record('lib/old.py', { totalLines: 30, codeLines: 20, functionCount: 1, maxComplexity: 2, cyclomaticComplexityNumber: 2 }, 'Python'),
];
const afterTurn = [
    record('src/a.ts', { totalLines: 140, codeLines: 118, functionCount: 6, maxComplexity: 15, cyclomaticComplexityNumber: 3.5, highComplexityFunctions: 2 }),
    record('src/b.ts', { totalLines: 50, codeLines: 40, functionCount: 2, maxComplexity: 3, cyclomaticComplexityNumber: 1 }),
    record('src\\c.ts', { totalLines: 12, codeLines: 10, functionCount: 1, maxComplexity: 1, cyclomaticComplexityNumber: 1 }),
];

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-delta-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

describe('metric delta of a turn', () => {
    it('reports added, removed, changed and touched-but-unchanged files, with project totals', () => {
        const report = computeMetricDelta(before, afterTurn, ['src/a.ts', './src/b.ts', 'src/c.ts', 'lib/old.py', 'README.md']);
        assert.equal(report.status, 'ok');
        assert.deepEqual(report.files.map((file) => [file.path, file.status]), [
            ['README.md', 'not-analysed'],
            ['lib/old.py', 'removed'],
            ['src/a.ts', 'changed'],
            ['src/b.ts', 'unchanged'],
            ['src/c.ts', 'added'],
        ]);
        const a = report.files.find((file) => file.path === 'src/a.ts')!;
        assert.deepEqual(a.metrics.codeLines, { before: 100, after: 118, delta: 18 });
        assert.deepEqual(a.metrics.maxComplexity, { before: 12, after: 15, delta: 3 });
        assert.deepEqual(a.metrics.cyclomaticComplexityNumber, { before: 3, after: 3.5, delta: 0.5 });
        // Only the metrics that moved are listed.
        assert.equal(a.metrics.classCount, undefined);
        assert.deepEqual(report.files.find((file) => file.path === 'src/b.ts')!.metrics, {});
        const added = report.files.find((file) => file.path === 'src/c.ts')!;
        assert.deepEqual(added.metrics.codeLines, { before: null, after: 10, delta: 10 });
        const removed = report.files.find((file) => file.path === 'lib/old.py')!;
        assert.equal(removed.language, 'Python');
        assert.deepEqual(removed.metrics.codeLines, { before: 20, after: null, delta: -20 });

        assert.equal(report.totals.before?.codeLines, 160);
        assert.equal(report.totals.after?.codeLines, 168);
        assert.deepEqual(report.totals.delta, {
            files: 0, codeLines: 8, totalLines: 2, functionCount: 1, classCount: 0,
            highComplexityFunctions: 1, criticalComplexityFunctions: 0, maxComplexity: 3, avgComplexity: -0.17,
        });
        assert.equal(report.summary, '3 files (1 added, 1 removed, 1 changed): code lines +8 (160 -> 168), functions +1, max complexity 12 -> 15, avg complexity 2 -> 1.83, high-complexity functions +1');
    });

    it('lists every differing file when the changed paths are unknown', () => {
        const report = computeMetricDelta(before, afterTurn);
        assert.deepEqual(report.files.map((file) => [file.path, file.status]), [
            ['lib/old.py', 'removed'],
            ['src/a.ts', 'changed'],
            ['src/c.ts', 'added'],
        ]);
    });

    it('expands a changed folder to the analysed files under it', () => {
        const report = computeMetricDelta(before, afterTurn, ['lib', 'src/']);
        assert.deepEqual(report.files.map((file) => file.path), ['lib/old.py', 'src/a.ts', 'src/b.ts', 'src/c.ts']);
    });

    it('says when nothing moved', () => {
        const report = computeMetricDelta(before, before, ['src/b.ts']);
        assert.equal(report.summary, 'No metric changes.');
        assert.deepEqual(report.files.map((file) => file.status), ['unchanged']);
        assert.equal(computeMetricDelta(before, before, []).files.length, 0);
    });

    it('handles a missing analysis on either side', () => {
        const noBaseline = computeMetricDelta(null, afterTurn, ['src/a.ts']);
        assert.equal(noBaseline.status, 'no-baseline');
        assert.equal(noBaseline.totals.after?.files, 3);
        assert.deepEqual(noBaseline.files, []);
        const noAnalysis = computeMetricDelta(before, null, ['src/a.ts']);
        assert.equal(noAnalysis.status, 'no-analysis');
        assert.equal(noAnalysis.totals.before?.files, 3);
        assert.deepEqual(noAnalysis.totals.delta, {});
    });

    it('keeps totals null for metrics no record has', () => {
        const totals = metricTotals([{ relativePath: 'notes.txt' }]);
        assert.equal(totals.maxComplexity, null);
        assert.equal(totals.avgComplexity, null);
        assert.equal(totals.codeLines, 0);
        assert.deepEqual(metricTotals([]).files, 0);
    });

    it('formats a report for an agent', () => {
        const text = formatMetricDelta(computeMetricDelta(before, afterTurn, ['src/c.ts', 'src/b.ts']));
        const lines = text.split('\n');
        assert.match(lines[0]!, /^1 file \(1 added\): code lines \+8/);
        assert.equal(lines[1], '- src/b.ts [unchanged]');
        assert.match(lines[2]!, /^- src\/c\.ts \[added\]: codeLines - -> 10 \(\+10\), totalLines - -> 12 \(\+12\)/);
    });

    it('works on the records readMetrics reads from a data.json', async () => {
        const dir = (name: string, records: readonly FileMetrics[]): string => {
            const folder = path.join(base, name);
            fs.mkdirSync(folder);
            fs.writeFileSync(path.join(folder, 'data.json'), JSON.stringify(records));
            return folder;
        };
        const report = computeMetricDelta(await readMetrics(dir('before', before)), await readMetrics(dir('after', afterTurn)), ['src/c.ts']);
        assert.deepEqual(report.files.map((file) => [file.path, file.status]), [['src/c.ts', 'added']]);
    });
});

describe('an edited file after the incremental re-analysis (#577)', () => {
    const root = path.join(base, 'project');
    const loans = path.join(root, 'backend', 'services', 'loans.py');
    const init = path.join(root, 'backend', '__init__.py');
    const full = [
        record('backend/services/loans.py', { totalLines: 35, codeLines: 30, functionCount: 3, maxComplexity: 4, cyclomaticComplexityNumber: 2 }, 'Python'),
        record('backend/__init__.py', {}, 'Python'),
        record('backend/old.py', { totalLines: 10, codeLines: 8, functionCount: 1, maxComplexity: 1, cyclomaticComplexityNumber: 1 }, 'Python'),
    ];
    /** What the backend's file re-analysis returns for a path: `relativePath` is only the file name. */
    const reanalysed = (file: string, metrics: Record<string, number>): AnalysisFileEntry => ({
        ...record(path.basename(file), metrics, 'Python'), filePath: file.split(path.sep).join('/'),
    });
    /** The core's incremental refresh on a copy of the full analysis, then data.json as the IDE reads it. */
    const refreshed = async (name: string, entries: AnalysisFileEntry[], removed: readonly string[] = []): Promise<FileMetrics[]> => {
        const data = (structuredClone(full) as AnalysisFileEntry[]).map((entry) => ({ ...entry, filePath: path.join(root, String(entry['relativePath'])).split(path.sep).join('/') }));
        for (const file of removed) {
            removeDeletedFileFromXRFormat(data, file);
        }
        upsertXRFiles(data, entries);
        const folder = path.join(base, name);
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(folder, 'data.json'), JSON.stringify(data));
        return readMetrics(folder);
    };

    it('reports an edited file as changed, and a file that was empty as changed, never as removed', async () => {
        const files = [loans, init];
        const entries = withRootRelativePaths([
            reanalysed(loans, { totalLines: 41, codeLines: 36, functionCount: 4, maxComplexity: 5, cyclomaticComplexityNumber: 2 }),
            reanalysed(init, { totalLines: 2, codeLines: 1 }),
        ], files, root);
        assert.deepEqual(entries.map((entry) => entry['relativePath']), ['backend/services/loans.py', 'backend/__init__.py']);
        const report = computeMetricDelta(full, await refreshed('edited', entries), ['backend/services/loans.py', 'backend/__init__.py']);
        assert.deepEqual(report.files.map((file) => [file.path, file.status]), [['backend/__init__.py', 'changed'], ['backend/services/loans.py', 'changed']]);
        assert.equal(report.totals.after?.files, 3);
    });

    it('was the bare file name the backend writes that made it look removed', async () => {
        const report = computeMetricDelta(full, await refreshed('bare-names', [reanalysed(loans, { totalLines: 41, codeLines: 36 })]), ['backend/services/loans.py']);
        assert.deepEqual(report.files.map((file) => [file.path, file.status]), [['backend/services/loans.py', 'removed']]);
    });

    it('still reports a file the turn deleted as removed', async () => {
        const report = computeMetricDelta(full, await refreshed('deleted', [], [path.join(root, 'backend', 'old.py')]), ['backend/old.py']);
        assert.deepEqual(report.files.map((file) => [file.path, file.status]), [['backend/old.py', 'removed']]);
    });
});

describe('metric delta as a chat keeps it (AF9)', () => {
    it('keeps only what moved, caps the files and stays quiet when nothing did', () => {
        const report = computeMetricDelta(before, afterTurn, ['src/a.ts', 'src/b.ts', 'src/c.ts', 'lib/old.py', 'README.md']);
        const view = toTurnMetricDeltaView(report);
        assert.ok(view);
        assert.equal(view.summary, report.summary);
        assert.deepEqual(view.totals.map((total) => total.metric), ['maxComplexity', 'avgComplexity', 'codeLines', 'functionCount', 'highComplexityFunctions']);
        assert.deepEqual(view.totals[0], { metric: 'maxComplexity', before: 12, after: 15 });
        assert.deepEqual(view.files.map((file) => [file.path, file.status]), [['lib/old.py', 'removed'], ['src/a.ts', 'changed'], ['src/c.ts', 'added']]);
        assert.deepEqual(view.files[1]?.changes.find((change) => change.metric === 'codeLines'), { metric: 'codeLines', before: 100, after: 118 });
        assert.equal(view.moreFiles, 0);
        const capped = toTurnMetricDeltaView(report, 1);
        assert.equal(capped?.files.length, 1);
        assert.equal(capped?.moreFiles, 2);
        // Serialisable as is: it travels over IPC and is saved with the chat.
        assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
        assert.equal(toTurnMetricDeltaView(computeMetricDelta(before, before, ['src/b.ts'])), null);
        assert.equal(toTurnMetricDeltaView(computeMetricDelta(null, afterTurn)), null);
        assert.equal(toTurnMetricDeltaView(computeMetricDelta(before, null)), null);
    });
});

describe('metric delta freshness (O11, #513)', () => {
    it('maps how the wait for the scene ended to a freshness', () => {
        assert.equal(freshnessOfSettle('settled'), 'fresh');
        assert.equal(freshnessOfSettle('no-scene'), 'fresh');
        assert.equal(freshnessOfSettle('paused'), 'paused');
        assert.equal(freshnessOfSettle('timeout'), 'timeout');
        assert.equal(freshnessOfSettle('pending'), 'timeout');
        assert.equal(freshnessOfSettle('not-following'), 'not-following');
    });

    it('is fresh by default and says what moved', () => {
        const report = computeMetricDelta(before, afterTurn, ['src/a.ts']);
        assert.equal(report.freshness, 'fresh');
        assert.equal(pendingSummary('fresh'), null);
        assert.equal(toTurnMetricDeltaView(report)?.freshness, undefined);
    });

    it('never says "No metric changes." on data that did not catch up', () => {
        // The scene showed the dependency graph: data.json is still the one from before the turn.
        const stale = computeMetricDelta(before, before, ['src/b.ts'], 'paused');
        assert.equal(stale.freshness, 'paused');
        assert.notEqual(stale.summary, 'No metric changes.');
        assert.match(stale.summary, /^Delta pending: /);
        assert.match(formatMetricDelta(stale), /^Delta pending: /);
        // Fresh, the same comparison is quiet (nothing moved), as before.
        assert.equal(toTurnMetricDeltaView(computeMetricDelta(before, before, ['src/b.ts'])), null);
    });

    it('keeps a pending delta on the turn, without numbers, for every reason', () => {
        for (const freshness of ['paused', 'timeout', 'not-following'] as const) {
            const view = toTurnMetricDeltaView(computeMetricDelta(before, afterTurn, ['src/a.ts'], freshness));
            assert.ok(view);
            assert.equal(view.freshness, freshness);
            assert.deepEqual([view.totals, view.files, view.moreFiles], [[], [], 0]);
            assert.match(metricDeltaPending(view) ?? '', /^delta pending: /);
            assert.equal(metricDeltaHeadline(view), metricDeltaPending(view));
            assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
        }
        assert.equal(metricDeltaHeadline(toTurnMetricDeltaView(computeMetricDelta(before, afterTurn, ['src/a.ts'], 'paused'))!), 'delta pending: the scene shows another analysis');
        // Without an analysis on either side there is still nothing to show.
        assert.equal(toTurnMetricDeltaView(computeMetricDelta(null, afterTurn, null, 'timeout')), null);
        assert.equal(toTurnMetricDeltaView(computeMetricDelta(before, null, null, 'timeout')), null);
    });

    it('reads a delta saved before freshness existed as fresh', () => {
        assert.equal(metricDeltaPending({ summary: 's', totals: [], files: [], moreFiles: 0 }), null);
    });
});
