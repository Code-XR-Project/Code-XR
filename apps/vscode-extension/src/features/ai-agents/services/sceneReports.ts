import * as vscode from 'vscode';
import type { FileMetrics } from '../../../core/agent-context/analysisFiles';
import { metricOf, rankHotspots } from '../../../core/agent-context/hotspots';
import type { FileVersionDelta } from '../../../core/metrics/fileVersionMetrics';
import type { FunctionMetric } from '../../../core/metrics/functionMetrics';
import { complexityChange, formatChange, formatFunctionDelta, functionLabel } from '../../../core/metrics/functionMetricsDelta';
import type { LastTurn } from '../../../core/server/analysis/lastTurn';

/**
 * #1221: the lists of the commands on the open scene (sceneCommands.ts), as
 * quick picks whose rows open the code. The numbers and their order are the
 * core's, the same `/code-xr` prints. Pure.
 */

/** A row; `file` (from the project's folder) is what it opens. */
export interface CodeRow extends vscode.QuickPickItem {
    readonly file?: string;
    /** 1-based. */
    readonly line?: number;
}

export interface CodeList {
    readonly title: string;
    readonly placeHolder: string;
    readonly rows: readonly CodeRow[];
}

const HOTSPOTS = 20;
const OPENS = 'Choose one to open it';

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;
const separator = (label: string): CodeRow => ({ label, kind: vscode.QuickPickItemKind.Separator });

export function hotspotRows(records: readonly FileMetrics[]): CodeList {
    const { files, changing } = rankHotspots(records, HOTSPOTS);
    return {
        title: changing ? 'Hotspots: complex files that change often' : 'Files with the most complex functions (none has recent commits)',
        placeHolder: OPENS,
        rows: files.map((record, index) => ({
            label: `${index + 1}. ${record.relativePath}`,
            description: `complexity ${metricOf(record, 'maxComplexity')} · ${plural(metricOf(record, 'recentCommits'), 'recent commit')} · ${plural(metricOf(record, 'codeLines'), 'line')}`,
            file: record.relativePath,
        })),
    };
}

export function fileMetricRows(record: FileMetrics, functions: readonly FunctionMetric[]): CodeList {
    const value = (metric: string): string => String(metricOf(record, metric));
    const facts: readonly (readonly [string, string])[] = [
        ['Lines', `${value('codeLines')} of code, ${value('commentLines')} of comments, ${value('totalLines')} in all`],
        ['Complexity', `${value('maxComplexity')} the hardest function, ${value('cyclomaticComplexityNumber')} on average`],
        ['Maintainability', record['functionCount'] === 0
            ? 'no functions to measure'
            : `${value('averageMaintainabilityIndex')} on average, ${value('minMaintainabilityIndex')} the worst function (0 to 100, higher is better)`],
        ['Recent commits', value('recentCommits')],
    ];
    const ranked = [...functions].sort((a, b) => b.complexity - a.complexity || a.lineStart - b.lineStart);
    return {
        title: `Metrics of ${record.relativePath}`,
        placeHolder: OPENS,
        rows: [
            ...facts.map(([label, description]) => ({ label, description, file: record.relativePath })),
            ...(ranked.length ? [separator('Functions, the most complex first')] : []),
            ...ranked.map((fn) => ({
                label: functionLabel(fn.name),
                description: `complexity ${fn.complexity} · ${plural(fn.lineCount, 'line')} · ${plural(fn.parameters, 'parameter')}`,
                file: record.relativePath,
                line: fn.lineStart,
            })),
        ],
    };
}

function fileChange(delta: FileVersionDelta): string {
    const nothing = { complexity: 0, codeLines: 0, functions: 0 };
    const [was, now] = [delta.before ?? nothing, delta.after ?? nothing];
    const state = !delta.before ? 'new · ' : !delta.after ? 'deleted · ' : '';
    return `${state}complexity ${formatChange(was.complexity, now.complexity)} · lines ${formatChange(was.codeLines, now.codeLines)}`;
}

/** What the last prompt changed. The transcript does not have what a shell command did, and the list always says so. */
export function lastTurnRows(turn: LastTurn, deltas: readonly FileVersionDelta[]): CodeList {
    const measured = deltas.filter((delta) => delta.measured);
    const others = [...deltas.filter((delta) => !delta.measured).map((delta) => delta.path), ...turn.unmeasured];
    const functions = measured.flatMap((delta) => [...delta.functions]).sort((a, b) => complexityChange(b) - complexityChange(a));
    const prompt = turn.prompt.replace(/\s+/g, ' ').trim();
    const count = measured.length + others.length;
    return {
        title: `Last prompt${prompt ? ` ("${prompt.length > 60 ? `${prompt.slice(0, 59)}…` : prompt}")` : ''}: ${count ? `${plural(count, 'file')} changed` : 'no file changed'}`,
        placeHolder: 'Files changed by a shell command may be missing',
        rows: [
            ...measured.map((delta) => ({ label: delta.path, description: fileChange(delta), ...(delta.after ? { file: delta.path } : {}) })),
            ...others.map((file) => ({ label: file, description: 'changed, not measured', file })),
            ...(functions.length ? [separator('Functions, the ones that got more complex first')] : []),
            ...functions.map((delta) => ({
                label: functionLabel(delta.name),
                description: formatFunctionDelta(delta).replace(/^`[^`]*` in /, ''),
                ...(delta.after ? { file: delta.path, line: delta.lineStart } : {}),
            })),
        ],
    };
}
