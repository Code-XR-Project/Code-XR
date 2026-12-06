import type { ChangedFileView, MetricChangeView, MetricDeltaFreshness, TurnMetricDeltaView } from '../../shared/agentSession.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import {
    fileName, formatChange, functionLabel, functionRegressions, isNotableLineChange, type FunctionDelta, type FunctionRegression,
} from '@codexr/core/metrics/functionMetricsDelta';
import type { MetricThresholds } from '../../shared/problems.ts';

/**
 * Pure helpers of the review of a chat's changes (AF5, #270), its restores
 * (AF6, #271) and the metric delta under a turn (AF9, #274). No DOM.
 */

/** The Changes tab of a chat lives in the editor group under this scheme. */
export const CHANGES_ID_PREFIX = 'chat-changes:';

export function changesTabId(sessionId: string): string {
    return `${CHANGES_ID_PREFIX}${sessionId}`;
}

/** The session behind a Changes tab id, or null for any other tab. */
export function changesIdOf(tabId: string): string | null {
    if (!tabId.startsWith(CHANGES_ID_PREFIX)) {
        return null;
    }
    const id = tabId.slice(CHANGES_ID_PREFIX.length);
    return id.length > 0 ? id : null;
}

/** One letter per status, as Source Control shows them. */
export function statusLetter(status: ChangedFileView['status']): 'A' | 'M' | 'D' {
    return status === 'added' ? 'A' : status === 'deleted' ? 'D' : 'M';
}

/** "3 files, +40 -12". */
export function changesSummary(files: readonly ChangedFileView[]): string {
    if (files.length === 0) {
        return t('changes.summaryNone');
    }
    const added = files.reduce((sum, file) => sum + file.additions, 0);
    const removed = files.reduce((sum, file) => sum + file.deletions, 0);
    return files.length === 1 ? t('changes.summaryOne', { added, removed }) : t('changes.summaryMany', { count: files.length, added, removed });
}

/**
 * The file to show after the list changed: the one shown before if it is
 * still pending, else the one at the same position, else the first.
 */
export function nextSelection(files: readonly ChangedFileView[], previous: string | null, previousIndex = 0): string | null {
    if (files.length === 0) {
        return null;
    }
    if (previous !== null && files.some((file) => file.path === previous)) {
        return previous;
    }
    return files[Math.min(Math.max(previousIndex, 0), files.length - 1)]?.path ?? null;
}

/** What the inline confirmation of "Restore files to here" says. */
export function restorePrompt(paths: readonly string[]): string {
    if (paths.length === 0) {
        return 'The files are already as they were before this message.';
    }
    return `Restore ${paths.length} file${paths.length === 1 ? '' : 's'} to how they were before this message? The conversation is kept.`;
}

const METRIC_LABELS: Readonly<Record<string, string>> = {
    maxComplexity: 'Complexity max',
    avgComplexity: 'Complexity avg',
    cyclomaticComplexityNumber: 'Complexity avg',
    maxCognitiveComplexity: 'Cognitive max',
    averageMaintainabilityIndex: 'Maintainability',
    codeLines: 'LOC',
    totalLines: 'Lines',
    functionCount: 'Functions',
    classCount: 'Classes',
    highComplexityFunctions: 'High-complexity functions',
    criticalComplexityFunctions: 'Critical functions',
    files: 'Analysed files',
};

/** Metrics shown as "before -> after" (levels), the others as a signed difference (counts). */
const LEVELS = new Set(['maxComplexity', 'avgComplexity', 'cyclomaticComplexityNumber', 'maxCognitiveComplexity', 'averageMaintainabilityIndex']);

export function metricLabel(metric: string): string {
    return METRIC_LABELS[metric] ?? metric;
}

const round = (value: number): number => Math.round(value * 100) / 100;

/** "Complexity max 9 -> 1" or "LOC -6". */
export function formatMetricChange(change: MetricChangeView): string {
    const label = metricLabel(change.metric);
    if (LEVELS.has(change.metric) || change.before === null || change.after === null) {
        return `${label} ${change.before ?? '-'} -> ${change.after ?? '-'}`;
    }
    const delta = round(change.after - change.before);
    return `${label} ${delta > 0 ? '+' : ''}${delta}`;
}

const PENDING_REASON_KEYS: Readonly<Record<Exclude<MetricDeltaFreshness, 'fresh'>, MessageKey>> = {
    paused: 'metricDelta.reason.paused',
    timeout: 'metricDelta.reason.timeout',
    'not-following': 'metricDelta.reason.notFollowing',
};

/**
 * O11 (#513): "delta pending: <reason>" when the delta was not measured on
 * refreshed data, else null (an older chat's delta has no freshness: fresh).
 */
export function metricDeltaPending(delta: TurnMetricDeltaView): string | null {
    const freshness = delta.freshness ?? 'fresh';
    return freshness === 'fresh' ? null : t('metricDelta.pending', { reason: t(PENDING_REASON_KEYS[freshness]) });
}

/** The short line under a turn: the first few totals that moved, else the analysis' own summary. */
export function metricDeltaHeadline(delta: TurnMetricDeltaView, max = 3): string {
    const pending = metricDeltaPending(delta);
    if (pending !== null) {
        return pending;
    }
    if (delta.totals.length === 0) {
        // #520: a turn the scene did not measure, or where only functions moved: its worst functions.
        const functions = metricDeltaFunctionLines(delta);
        return functions.length > 0 ? functions.slice(0, 2).join('; ') : delta.summary;
    }
    return delta.totals.slice(0, max).map(formatMetricChange).join(', ');
}

/** One line per file for the details: "src/a.ts (changed): Complexity max 9 -> 1, LOC -6". */
export function metricDeltaFileLines(delta: TurnMetricDeltaView): string[] {
    const lines = delta.files.map((file) => `${file.path} (${file.status})${file.changes.length > 0 ? `: ${file.changes.map(formatMetricChange).join(', ')}` : ''}`);
    if (delta.moreFiles > 0) {
        lines.push(`and ${delta.moreFiles} more file${delta.moreFiles === 1 ? '' : 's'}`);
    }
    return lines;
}

/**
 * #520 (O18): one line per function the turn changed, worst first:
 * "route() in api.ts: CCN 9 -> 13 (+4), NLOC 40 -> 62 (+22)".
 */
export function functionDeltaLine(delta: FunctionDelta): string {
    const where = t('metricDelta.fn.where', { name: functionLabel(delta.name), file: fileName(delta.path) });
    const { before, after } = delta;
    if (!before && after) {
        return `${where}: ${t('metricDelta.fn.new', { ccn: after.complexity, nloc: after.lineCount })}`;
    }
    if (before && !after) {
        return `${where}: ${t('metricDelta.fn.removed', { ccn: before.complexity })}`;
    }
    if (!before || !after) {
        return where;
    }
    const parts = [`CCN ${formatChange(before.complexity, after.complexity)}`];
    if (isNotableLineChange(before.lineCount, after.lineCount)) {
        parts.push(`NLOC ${formatChange(before.lineCount, after.lineCount)}`);
    }
    if (before.parameters !== after.parameters) {
        parts.push(`${t('metricDelta.fn.params')} ${formatChange(before.parameters, after.parameters)}`);
    }
    return `${where}: ${parts.join(', ')}`;
}

export function metricDeltaFunctionLines(delta: TurnMetricDeltaView): string[] {
    const lines = (delta.functions ?? []).map(functionDeltaLine);
    const more = delta.moreFunctions ?? 0;
    if (more > 0) {
        lines.push(t('metricDelta.fn.more', { count: more }));
    }
    return lines;
}

/** #527 (O25): the functions of a turn's delta that crossed a Problems limit (none without limits). */
export function turnRegressions(delta: TurnMetricDeltaView, thresholds: MetricThresholds | null): FunctionRegression[] {
    return thresholds && delta.functions ? functionRegressions(delta.functions, thresholds) : [];
}

/** The chip's text: "2 functions over a Problems limit". */
export function regressionChipLabel(regressions: readonly FunctionRegression[]): string {
    return regressions.length === 1 ? t('regression.chipOne') : t('regression.chipMany', { count: regressions.length });
}

/** The chip's tooltip: which functions. */
export function regressionChipTitle(regressions: readonly FunctionRegression[]): string {
    return t('regression.chipTitle', { names: regressions.map((regression) => functionLabel(regression.delta.name)).join(', ') });
}
