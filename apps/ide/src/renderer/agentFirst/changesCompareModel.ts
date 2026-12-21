import type { BranchFileDelta, BranchMetricsReport, FileSideMetrics, MetricDeltaTone } from '@codexr/core/metrics/branchMetricsDelta';
import type { BranchCompareRequestView, CompareBasesView } from '../../shared/agentSession.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';

/**
 * #946 (M6): the pure part of the Changes view's "Compare against" picker
 * and of its branch mode: the picker's options, what each one asks main for,
 * and the texts and tones of the per-file metric delta. The rows' numbers
 * come from the shared core (core/metrics/branchMetricsDelta), as in the VS
 * Code extension's "Compare Branch Metrics Against..." table. No DOM.
 */

/** The picker's value for today's behaviour: the chat's own changes, to review. */
export const TURN_VALUE = 'turn';
export const COMMIT_VALUE = 'commit';
const BRANCH_PREFIX = 'branch:';

export interface CompareOption {
    readonly value: string;
    readonly label: string;
}

export interface CompareOptions {
    readonly fixed: readonly CompareOption[];
    /** The branches, the default one first and marked; never the current branch. */
    readonly branches: readonly CompareOption[];
}

export function branchValue(branch: string): string {
    return `${BRANCH_PREFIX}${branch}`;
}

/** The options of the picker: the chat's changes, the last commit, then the branches (the default first). */
export function compareOptions(bases: CompareBasesView | null): CompareOptions {
    const fixed = [{ value: TURN_VALUE, label: t('changes.compare.turn') }, { value: COMMIT_VALUE, label: t('changes.compare.commit') }];
    if (!bases) {
        return { fixed, branches: [] };
    }
    const others = bases.branches.filter((branch) => branch !== bases.current && branch !== bases.defaultBase);
    const ordered = bases.defaultBase ? [bases.defaultBase, ...others] : others;
    return {
        fixed,
        branches: ordered.map((branch) => ({ value: branchValue(branch), label: branch === bases.defaultBase ? t('changes.compare.defaultBranch', { branch }) : branch })),
    };
}

/** What a picker value asks main for; null for the chat's own changes. */
export function compareRequestOf(value: string): BranchCompareRequestView | null {
    if (value === COMMIT_VALUE) {
        return { mode: 'commit' };
    }
    if (value.startsWith(BRANCH_PREFIX) && value.length > BRANCH_PREFIX.length) {
        return { mode: 'branch', ref: value.slice(BRANCH_PREFIX.length) };
    }
    return null;
}

/** "Since main (merge base 1a2b3c4)" or "Since the last commit (1a2b3c4)". */
export function compareBaseText(report: BranchMetricsReport): string {
    const commit = report.base.commit.slice(0, 7);
    return report.base.mode === 'commit' ? t('changes.compare.baseCommit', { commit }) : t('changes.compare.baseBranch', { branch: report.base.ref, commit });
}

export interface MetricChip {
    readonly key: 'complexity' | 'codeLines' | 'functions';
    /** "CCN +2". */
    readonly text: string;
    /** "Cyclomatic complexity (sum of the functions): 4 → 6". */
    readonly title: string;
    /** Complexity carries the file's tone; lines and counts are neutral (the turn rail's rule). */
    readonly tone: MetricDeltaTone;
}

const CHIP_LABELS: Readonly<Record<MetricChip['key'], { readonly short: MessageKey; readonly long: MessageKey }>> = {
    complexity: { short: 'changes.compare.ccn', long: 'changes.compare.metric.complexity' },
    codeLines: { short: 'changes.compare.loc', long: 'changes.compare.metric.loc' },
    functions: { short: 'changes.compare.fns', long: 'changes.compare.metric.functions' },
};

export function signedNumber(value: number): string {
    return value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : '0';
}

/** The three chips of a measured delta (before and after for the tooltips). */
export function metricChips(before: FileSideMetrics | null, after: FileSideMetrics | null, delta: FileSideMetrics): MetricChip[] {
    return (['complexity', 'codeLines', 'functions'] as const).map((key) => {
        const value = delta[key];
        const tone: MetricDeltaTone = key !== 'complexity' || value === 0 ? 'neutral' : value > 0 ? 'worse' : 'better';
        return {
            key,
            text: `${t(CHIP_LABELS[key].short)} ${signedNumber(value)}`,
            title: t('changes.compare.metricTitle', { metric: t(CHIP_LABELS[key].long), before: before ? String(before[key]) : '–', after: after ? String(after[key]) : '–' }),
            tone,
        };
    });
}

/** Why a row has no chips: the analyser does not read it, or it was over the limit. */
export function unmeasuredText(file: BranchFileDelta, maxFiles: number): { readonly text: string; readonly title: string } {
    return file.measure === 'over-limit'
        ? { text: t('changes.compare.overLimit'), title: t('changes.compare.overLimitTitle', { max: maxFiles }) }
        : { text: t('changes.compare.noMetrics'), title: t('changes.compare.noMetricsTitle') };
}

/** "3 files not measured: ..." or null when every source file was measured. */
export function notMeasuredText(report: BranchMetricsReport): string | null {
    if (report.notMeasured <= 0) {
        return null;
    }
    return report.notMeasured === 1
        ? t('changes.compare.notMeasuredOne', { max: report.maxFiles })
        : t('changes.compare.notMeasuredMany', { count: report.notMeasured, max: report.maxFiles });
}

/** The header's summary in branch mode, short (the picker names the branch): "Merge base 1a2b3c4 · 5 files, +40 -12"; `compareBaseText` is its tooltip. */
export function compareSummary(report: BranchMetricsReport): string {
    const { additions: added, deletions: removed } = report.totals;
    const count = report.files.length;
    const files = count === 0 ? t('changes.compare.nothing') : count === 1 ? t('changes.summaryOne', { added, removed }) : t('changes.summaryMany', { count, added, removed });
    const commit = report.base.commit.slice(0, 7);
    const base = report.base.mode === 'commit' ? t('changes.compare.baseShortCommit', { commit }) : t('changes.compare.baseShortBranch', { commit });
    return `${base} · ${files}`;
}
