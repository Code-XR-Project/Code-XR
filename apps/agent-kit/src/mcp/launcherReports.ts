import * as path from 'node:path';
import type { FileMetrics } from '@codexr/core/agent-context/analysisFiles';
import type { FileVersionDelta } from '@codexr/core/metrics/fileVersionMetrics';
import type { FunctionMetric } from '@codexr/core/metrics/functionMetrics';
import type { LastTurn } from '../runtime/lastTurn';
import { complexityChange, formatFunctionDelta, type FunctionDelta } from '@codexr/core/metrics/functionMetricsDelta';

/**
 * What the `/code-xr` commands print (#1148): plain text for a terminal, for
 * the person only (Claude never reads it). Pure builders over what the
 * runtime measured.
 */

/**
 * The commands, in the order `help` lists them. The only list: `help`, Tab
 * (launcherCompletion.ts) and what can run at all (`isCommand`) come from it.
 */
export const COMMANDS: readonly (readonly [usage: string, does: string])[] = [
    ['/code-xr', 'open the scene in Agent Flow, following this chat; link and QR code for your network'],
    ['/code-xr focus <file>', 'take the camera to a file\'s building'],
    ['/code-xr replay [n]', 'play the last turn again (or the last n)'],
    ['/code-xr turn [n]', 'what your last prompt changed (or the nth last): files, functions, complexity'],
    ['/code-xr hotspots', 'the files that are complex and change often'],
    ['/code-xr metrics <file>', 'a file\'s measurements and its functions'],
    ['/code-xr refresh', 'measure the project again now, in the open scene'],
    ['/code-xr vr [on|off]', 'the link and QR code for a headset, phone or computer on your network; off closes it'],
    ['/code-xr share [on | off | chat | kick]', 'let people on other networks in: a link and a code for each (asks first)'],
    ['/code-xr export [folder]', 'save the scene as a folder that opens without Code-XR'],
    ['/code-xr config [setting] [value]', 'your settings: see them, change one'],
    ['/code-xr status', 'what is running, which chat it follows, who is watching'],
    ['/code-xr stop', 'stop the scene'],
    ['/code-xr clean-chats', 'delete this repository\'s old Claude Code chats (asks first)'],
];

/** `help` lists itself nowhere; `setup` is what `/code-xr` names when it asks about Python. */
const UNLISTED: readonly string[] = ['help', 'setup'];
const LISTED = COMMANDS.map(([usage]) => usage.split(' ')[1] ?? '');

/** Whether `/code-xr <word>` exists. One missing from COMMANDS does not run, so none can be left out of `help` and Tab (#1158). */
export const isCommand = (word: string): boolean => LISTED.includes(word) || UNLISTED.includes(word);

type Align = 'left' | 'right';

/** Columns padded to line up; the last one is never padded. */
export function table(rows: readonly (readonly string[])[], align: readonly Align[] = []): string {
    const widths = (rows[0] ?? []).map((_, column) => Math.max(...rows.map((row) => row[column]?.length ?? 0)));
    return rows.map((row) => row.map((cell, column) => {
        if (align[column] === 'right') {
            return cell.padStart(widths[column] ?? 0);
        }
        return column === row.length - 1 ? cell : cell.padEnd(widths[column] ?? 0);
    }).join('  ').trimEnd()).join('\n');
}

export function helpText(): string {
    return `Commands:\n${table(COMMANDS)}\nClaude does not read these commands or what they print: they cost no tokens.`;
}

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
const signed = (value: number): string => (value > 0 ? `+${value}` : String(value));
const numberOf = (record: FileMetrics, metric: string): number => (typeof record[metric] === 'number' ? record[metric] as number : 0);

/** A long path keeps its end, where the file name is. */
export function shortPath(file: string, max = 48): string {
    return file.length <= max ? file : `…${file.slice(1 - max)}`;
}

const HOTSPOT_ROWS = 10;

/**
 * Complex and changed often: the hardest function's complexity times the
 * recent commits (the backend counts them for the `heat` metric). Without
 * recent commits, the complexity alone, and it says so.
 */
export function hotspotsText(records: readonly FileMetrics[]): string {
    const changing = records.some((record) => numberOf(record, 'recentCommits') > 0);
    const score = (record: FileMetrics): number => numberOf(record, 'maxComplexity') * (changing ? numberOf(record, 'recentCommits') : 1);
    const ranked = records.filter((record) => score(record) > 0)
        .sort((a, b) => score(b) - score(a) || numberOf(b, 'maxComplexity') - numberOf(a, 'maxComplexity') || a.relativePath.localeCompare(b.relativePath))
        .slice(0, HOTSPOT_ROWS);
    if (!ranked.length) {
        return 'No hotspot: no analysed file has a function with any complexity.';
    }
    const rows = [
        ['', 'max CCN', 'commits', 'lines', 'file'],
        ...ranked.map((record, index) => [
            `${index + 1}`, String(numberOf(record, 'maxComplexity')), String(numberOf(record, 'recentCommits')), String(numberOf(record, 'codeLines')), shortPath(record.relativePath, 60),
        ]),
    ];
    const head = changing
        ? 'Hotspots: files with complex functions (max CCN) that change often (recent commits).'
        : 'Files with the most complex functions (max CCN). None has recent commits, so change does not count here.';
    return `${head}\n${table(rows, ['right', 'right', 'right', 'right', 'left'])}\nSee one with /code-xr focus ${path.posix.basename(ranked[0]?.relativePath ?? '')}`;
}

const FUNCTION_ROWS = 15;

export function metricsText(record: FileMetrics, functions: readonly FunctionMetric[]): string {
    const facts: [string, string][] = [
        ['Lines', `${numberOf(record, 'codeLines')} of code, ${numberOf(record, 'commentLines')} of comments, ${numberOf(record, 'totalLines')} in all`],
        ['Functions', `${numberOf(record, 'functionCount')}${numberOf(record, 'classCount') ? `, in ${plural(numberOf(record, 'classCount'), 'class', 'classes')}` : ''}`],
        ['Complexity', `${numberOf(record, 'maxComplexity')} the hardest function, ${numberOf(record, 'cyclomaticComplexityNumber')} on average (CCN)`],
        ['Maintainability', `${numberOf(record, 'averageMaintainabilityIndex')} on average, ${numberOf(record, 'minMaintainabilityIndex')} the worst function (0-100, higher is better)`],
        ['Recent commits', String(numberOf(record, 'recentCommits'))],
    ];
    const ranked = [...functions].sort((a, b) => b.complexity - a.complexity || a.lineStart - b.lineStart);
    const shown = ranked.slice(0, FUNCTION_ROWS);
    const listed = shown.length ? `\n\n${table([
        ['CCN', 'lines', 'params', 'function'],
        ...shown.map((fn) => [String(fn.complexity), String(fn.lineCount), String(fn.parameters), `${fn.name} (line ${fn.lineStart})`]),
    ], ['right', 'right', 'right', 'left'])}` : '';
    const more = ranked.length > shown.length ? `\nand ${ranked.length - shown.length} more, less complex.` : '';
    return `${record.relativePath}${record.language ? ` (${record.language})` : ''}\n${table(facts)}${listed}${more}`;
}

const change = (before: number, after: number): string => (before === after ? String(after) : `${before} -> ${after} (${signed(after - before)})`);

function fileRow(delta: FileVersionDelta): string[] {
    const was = delta.before ?? { complexity: 0, codeLines: 0, functions: 0 };
    const now = delta.after ?? { complexity: 0, codeLines: 0, functions: 0 };
    const state = !delta.before ? 'new' : !delta.after ? 'deleted' : '';
    return [change(was.complexity, now.complexity), change(was.codeLines, now.codeLines), change(was.functions, now.functions), `${shortPath(delta.path, 60)}${state ? ` (${state})` : ''}`];
}

/** What a turn did to the code: per file, then the functions it moved, worst first. */
export function turnText({ prompt, unmeasured, complete }: Pick<LastTurn, 'prompt' | 'unmeasured' | 'complete'>, deltas: readonly FileVersionDelta[], back = 1): string {
    const which = back === 1 ? 'Last turn' : back === 2 ? 'The turn before last' : `${back - 1} turns before the last`;
    const partial = complete ? '' : '\nThis turn is older than the first /code-xr here, so files changed by a shell command can be missing. The next ones are complete.';
    const asked = prompt ? ` ("${prompt.length > 60 ? `${prompt.slice(0, 59)}…` : prompt}")` : '';
    const measured = deltas.filter((delta) => delta.measured);
    const others = [...deltas.filter((delta) => !delta.measured).map((delta) => delta.path), ...unmeasured];
    if (!measured.length && !others.length) {
        return `${which}${asked}: no file changed.${partial}`;
    }
    const total = measured.reduce((sum, delta) => sum + (delta.delta?.complexity ?? 0), 0);
    const parts = [`${which}${asked}: ${plural(measured.length + others.length, 'file')} changed${measured.length ? `, complexity ${total === 0 ? 'the same' : signed(total)}` : ''}.`];
    if (measured.length) {
        parts.push(table([['complexity', 'code lines', 'functions', 'file'], ...measured.map(fileRow)]));
    }
    const functions: FunctionDelta[] = measured.flatMap((delta) => [...delta.functions]).sort((a, b) => complexityChange(b) - complexityChange(a));
    if (functions.length) {
        const shown = functions.slice(0, FUNCTION_ROWS);
        parts.push(['Functions, the ones that got more complex first:', ...shown.map((delta) => `  ${formatFunctionDelta(delta).replace(/`/g, '')}`),
            ...(functions.length > shown.length ? [`  and ${functions.length - shown.length} more.`] : [])].join('\n'));
    }
    if (others.length) {
        parts.push(`Not measured (${complete ? 'not source code' : 'not source code, or changed by a shell command'}): ${others.slice(0, 8).join(', ')}${others.length > 8 ? ` and ${others.length - 8} more` : ''}.`);
    }
    return `${parts.join('\n')}${partial}`;
}

export type FileMatch = { readonly record: FileMetrics } | { readonly error: string };

/**
 * The analysed file a person means: its path (from the project, or absolute,
 * with or without Claude Code's `@`), or just the end of it (`api.ts`).
 */
export function matchFile(records: readonly FileMetrics[], typed: string, target: string): FileMatch {
    const bare = typed.trim().replace(/^@/, '').replace(/^(["'])(.*)\1$/, '$2');
    const relative = path.isAbsolute(bare) ? path.relative(target, bare) : path.normalize(bare);
    const wanted = relative.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    const exact = records.filter((record) => record.relativePath.toLowerCase() === wanted);
    const found = exact.length ? exact : records.filter((record) => record.relativePath.toLowerCase().endsWith(`/${wanted}`));
    // On a case-sensitive disk two names can differ only in case: the one typed wins.
    const one = found.length === 1 ? found[0] : found.find((record) => record.relativePath === relative);
    if (one) {
        return { record: one };
    }
    if (!found.length) {
        return { error: `The scene has no file "${bare}". Give its path from ${path.basename(target)}, or its name.` };
    }
    return { error: `"${bare}" is ${found.length} files. Which one?\n${found.slice(0, 8).map((record) => `  ${record.relativePath}`).join('\n')}${found.length > 8 ? `\n  and ${found.length - 8} more` : ''}` };
}
