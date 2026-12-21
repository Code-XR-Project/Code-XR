import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../src/shared/i18n/i18n.ts';
import type { BranchMetricsReport } from '@codexr/core/metrics/branchMetricsDelta';
import {
    COMMIT_VALUE, TURN_VALUE, branchValue, compareBaseText, compareOptions, compareRequestOf, compareSummary, metricChips, notMeasuredText, unmeasuredText,
} from '../src/renderer/agentFirst/changesCompareModel.ts';

/** #946 (M6): the Changes view's "Compare against" picker and its per-file metric delta, without DOM. */

afterEach(() => setLocale('en'));

const zero = { complexity: 0, codeLines: 0, functions: 0 };
const report: BranchMetricsReport = {
    base: { mode: 'branch', ref: 'main', commit: '1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d' },
    files: [
        { path: 'README.md', oldPath: null, status: 'modified', additions: 2, deletions: 0, binary: false, measure: 'unsupported', before: null, after: null, delta: null, tone: 'unmeasured' },
        { path: 'src/a.ts', oldPath: null, status: 'modified', additions: 10, deletions: 2, binary: false, measure: 'measured', before: { complexity: 4, codeLines: 40, functions: 3 }, after: { complexity: 7, codeLines: 48, functions: 4 }, delta: { complexity: 3, codeLines: 8, functions: 1 }, tone: 'worse' },
        { path: 'src/z.ts', oldPath: null, status: 'added', additions: 5, deletions: 0, binary: false, measure: 'over-limit', before: null, after: null, delta: null, tone: 'unmeasured' },
    ],
    totals: { before: { complexity: 4, codeLines: 40, functions: 3 }, after: { complexity: 7, codeLines: 48, functions: 4 }, delta: { complexity: 3, codeLines: 8, functions: 1 }, additions: 17, deletions: 2, measuredFiles: 1 },
    tone: 'worse',
    notMeasured: 1,
    maxFiles: 80,
};

describe('Changes view: Compare against (#946)', () => {
    it('offers the chat\'s changes, the last commit and the branches, the default first and never the current one', () => {
        const options = compareOptions({ branches: ['feature', 'dev', 'main', 'origin/main'], current: 'feature', defaultBase: 'main' });
        assert.deepEqual(options.fixed.map((option) => option.value), [TURN_VALUE, COMMIT_VALUE]);
        assert.deepEqual(options.branches.map((option) => option.label), ['main (default)', 'dev', 'origin/main']);
        assert.deepEqual(compareOptions(null).branches, []);
        assert.equal(compareRequestOf(TURN_VALUE), null);
        assert.deepEqual(compareRequestOf(COMMIT_VALUE), { mode: 'commit' });
        assert.deepEqual(compareRequestOf(branchValue('origin/main')), { mode: 'branch', ref: 'origin/main' });
        assert.equal(compareRequestOf('branch:'), null);
    });

    it('colours complexity by its direction and leaves lines and counts neutral, with before and after in the tooltip', () => {
        const chips = metricChips(report.files[1]!.before, report.files[1]!.after, report.files[1]!.delta!);
        assert.deepEqual(chips.map((chip) => [chip.text, chip.tone]), [['CCN +3', 'worse'], ['LOC +8', 'neutral'], ['Fn +1', 'neutral']]);
        assert.equal(chips[0]?.title, 'Cyclomatic complexity (sum of the functions): 4 -> 7');
        const better = metricChips({ complexity: 5, codeLines: 9, functions: 2 }, null, { complexity: -5, codeLines: -9, functions: -2 });
        assert.deepEqual(better.map((chip) => [chip.text, chip.tone]), [['CCN −5', 'better'], ['LOC −9', 'neutral'], ['Fn −2', 'neutral']]);
        assert.equal(better[0]?.title, 'Cyclomatic complexity (sum of the functions): 5 -> –');
        assert.equal(metricChips(zero, zero, zero)[0]?.tone, 'neutral');
    });

    it('says why a file has no metrics and how many were left out, in English and Spanish', () => {
        assert.equal(unmeasuredText(report.files[0]!, 80).text, 'no metrics');
        assert.equal(unmeasuredText(report.files[2]!, 80).text, 'not measured');
        assert.equal(notMeasuredText(report), '1 file not measured: only the first 80 changed source files are analysed.');
        assert.equal(notMeasuredText({ ...report, notMeasured: 0 }), null);
        assert.equal(compareSummary(report), 'Merge base 1a2b3c4 · 3 files, +17 -2');
        assert.equal(compareBaseText(report), 'Since main (merge base 1a2b3c4)');
        setLocale('es');
        assert.equal(compareSummary(report), 'Base de fusión 1a2b3c4 · 3 archivos, +17 -2');
        assert.equal(notMeasuredText({ ...report, notMeasured: 4 }), '4 archivos sin medir: solo se analizan los primeros 80 archivos de código cambiados.');
        assert.equal(compareSummary({ ...report, base: { ...report.base, mode: 'commit', ref: 'HEAD' }, files: [] }), 'Último commit 1a2b3c4 · No ha cambiado nada desde esta base.');
        assert.equal(compareOptions({ branches: ['main'], current: null, defaultBase: 'main' }).branches[0]?.label, 'main (predeterminada)');
    });
});
