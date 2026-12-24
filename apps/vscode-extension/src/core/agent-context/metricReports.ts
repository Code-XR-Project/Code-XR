import type { FunctionRecord, FunctionsSnapshot } from './analysisState';
import { inScope, nodePath, normalize, type DependencyGraph, type EvolutionFrame, type FileMetrics, frameWhen } from './analysisFiles';
import { round } from './queryArgs';

/**
 * The measurement reports of the agent queries (#632), ported from the IDE's
 * agents/tools/analysisQueries.ts (A10, AF10, O22): per-file metrics, hot
 * spots, the dependency graph, per-function metrics and the Git evolution.
 * Pure text builders over what the analysis already wrote.
 */

/** The metrics agents are pointed at first (all of a record's numeric fields stay available). */
export const KEY_METRICS = [
    'totalLines', 'codeLines', 'commentRatio', 'functionCount', 'classCount',
    'maxComplexity', 'cyclomaticComplexityNumber', 'highComplexityFunctions', 'criticalComplexityFunctions',
    'maxFunctionLines', 'averageFunctionLines', 'maxFunctionParameters', 'averageFunctionNestingDepth',
    'maxCognitiveComplexity', 'averageMaintainabilityIndex', 'totalHalsteadBugs',
] as const;

export function numeric(record: FileMetrics, metric: string): number | null {
    const value = record[metric];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Totals and averages over `records`: what "how big / how complex is this folder" asks. */
export function summarize(records: readonly FileMetrics[]): Record<string, number> {
    const summary: Record<string, number> = { files: records.length };
    for (const metric of KEY_METRICS) {
        const values = records.map((record) => numeric(record, metric)).filter((value): value is number => value !== null);
        if (values.length === 0) {
            continue;
        }
        const sum = values.reduce((a, b) => a + b, 0);
        if (/Ratio|average|cyclomaticComplexityNumber/.test(metric)) {
            summary[`avg ${metric}`] = round(sum / values.length);
        } else {
            summary[`total ${metric}`] = round(sum);
            summary[`max ${metric}`] = Math.max(...values);
        }
    }
    return summary;
}

export function formatRecord(record: FileMetrics): string {
    const parts = KEY_METRICS.map((metric) => [metric, numeric(record, metric)] as const)
        .filter(([, value]) => value !== null)
        .map(([metric, value]) => `${metric}=${value}`);
    return `${record.relativePath}${record.language ? ` (${record.language})` : ''}: ${parts.join(', ')}`;
}

function formatSummary(summary: Record<string, number>): string {
    return Object.entries(summary).map(([key, value]) => `${key}: ${value}`).join('\n');
}

/** #1215: an analysis that measured no file (an Agent Flow scene opened on its own). */
export const NO_FILE_METRICS = 'This Code-XR scene has no file metrics: it was opened to watch an agent, not to analyse the project. Ask the person to analyse the project in Code-XR first.';

export function metricsReport(records: readonly FileMetrics[], scopeArg: string | undefined): string {
    if (records.length === 0) {
        throw new Error(NO_FILE_METRICS);
    }
    const scope = normalize(scopeArg);
    const exact = records.find((record) => record.relativePath === scope);
    if (exact) {
        return formatRecord(exact);
    }
    const inside = records.filter((record) => inScope(record.relativePath, scope));
    if (inside.length === 0) {
        throw new Error(`The analysis has no file at or under "${scope}". Paths are relative to the analysed folder.`);
    }
    const byLanguage = new Map<string, number>();
    for (const record of inside) {
        byLanguage.set(record.language ?? 'unknown', (byLanguage.get(record.language ?? 'unknown') ?? 0) + 1);
    }
    return [
        `${scope || 'Whole project'}: ${inside.length} analysed files`,
        `languages: ${[...byLanguage].sort((a, b) => b[1] - a[1]).map(([language, count]) => `${language} ${count}`).join(', ')}`,
        formatSummary(summarize(inside)),
    ].join('\n');
}

export function hotspotsReport(records: readonly FileMetrics[], metric: string, limit: number, scopeArg: string | undefined): string {
    if (records.length === 0) {
        throw new Error(NO_FILE_METRICS);
    }
    const scope = normalize(scopeArg);
    const ranked = records
        .filter((record) => inScope(record.relativePath, scope))
        .map((record) => ({ record, value: numeric(record, metric) }))
        .filter((entry): entry is { record: FileMetrics; value: number } => entry.value !== null)
        .sort((a, b) => b.value - a.value || a.record.relativePath.localeCompare(b.record.relativePath))
        .slice(0, limit);
    if (ranked.length === 0) {
        const known = Object.keys(records[0] ?? {}).filter((key) => typeof records[0]?.[key] === 'number');
        throw new Error(`No file has the metric "${metric}". Known metrics: ${known.join(', ')}.`);
    }
    return [
        `Top ${ranked.length} files by ${metric}${scope ? ` under ${scope}` : ''}:`,
        ...ranked.map(({ record, value }, index) => `${index + 1}. ${record.relativePath}: ${metric}=${value} | ${formatRecord(record).split(': ').slice(1).join(': ')}`),
    ].join('\n');
}

export function dependenciesReport(graph: DependencyGraph, fileArg: string | undefined, limit: number): string {
    const { nodes, edges } = graph;
    const metric = (node: { metrics?: Record<string, number | string> }, key: string): number => {
        const value = node.metrics?.[key];
        return typeof value === 'number' ? value : 0;
    };
    const file = normalize(fileArg);
    if (!file) {
        const ranked = nodes.filter((node) => !node.external && node.metrics)
            .slice()
            .sort((a, b) => metric(b, 'degree') - metric(a, 'degree'))
            .slice(0, limit);
        const cycles = nodes.filter((node) => metric(node, 'cycleSize') > 1).map((node) => node.relativePath ?? node.label);
        return [
            `${nodes.length} nodes, ${edges.length} edges.`,
            'Most connected (fanIn/fanOut):',
            ...ranked.map((node) => `- ${node.relativePath ?? node.label}: fanIn=${metric(node, 'fanIn')}, fanOut=${metric(node, 'fanOut')}`),
            cycles.length > 0 ? `In dependency cycles: ${cycles.slice(0, limit).join(', ')}${cycles.length > limit ? ` and ${cycles.length - limit} more` : ''}` : 'No dependency cycles.',
            graph.architectureSmells ? 'Architecture smells (cycles, hubs, unstable dependencies): call get_architecture_smells.' : '',
        ].filter(Boolean).join('\n');
    }
    const node = nodes.find((candidate) => normalize(candidate.relativePath) === file);
    if (!node) {
        throw new Error(`"${file}" is not in the dependency graph.`);
    }
    const describe = (list: readonly { source: string; target: string; kind?: string }[], end: 'source' | 'target'): string[] => {
        const grouped = new Map<string, string[]>();
        for (const edge of list) {
            const other = nodePath(graph, edge[end]);
            grouped.set(other, [...(grouped.get(other) ?? []), edge.kind ?? 'uses']);
        }
        return [...grouped].slice(0, limit).map(([other, kinds]) => `- ${other} (${[...new Set(kinds)].join(', ')})`);
    };
    const outgoing = edges.filter((edge) => edge.source === node.id);
    const incoming = edges.filter((edge) => edge.target === node.id);
    return [
        `${file}: ${Object.entries(node.metrics ?? {}).map(([key, value]) => `${key}=${value}`).join(', ')}`,
        `Depends on (${outgoing.length}):`, ...describe(outgoing, 'target'),
        `Used by (${incoming.length}):`, ...describe(incoming, 'source'),
    ].join('\n');
}

export const FUNCTION_METRICS = ['complexity', 'lineCount', 'parameters'] as const;
export type FunctionMetricName = (typeof FUNCTION_METRICS)[number];

const FUNCTION_METRIC_ALIASES: Readonly<Record<string, FunctionMetricName>> = {
    complexity: 'complexity', ccn: 'complexity', cyclomatic: 'complexity',
    lines: 'lineCount', linecount: 'lineCount', nloc: 'lineCount', length: 'lineCount',
    parameters: 'parameters', params: 'parameters',
};

/** The function metric an argument names (`ccn`, `nloc`, `params`...), complexity by default. */
export function functionMetricOf(name: string | undefined): FunctionMetricName {
    if (!name) {
        return 'complexity';
    }
    const metric = FUNCTION_METRIC_ALIASES[name.toLowerCase()];
    if (!metric) {
        throw new Error(`Unknown function metric "${name}". Use complexity (CCN), lines (NLOC) or parameters.`);
    }
    return metric;
}

export function formatFunction(fn: FunctionRecord): string {
    return `${fn.name} (lines ${fn.lineStart}-${fn.lineEnd}): CCN=${fn.complexity}, NLOC=${fn.lineCount}, params=${fn.parameters}`;
}

/** Every function of one file in source order, or the top `limit` by `metric` under a folder. */
export function functionsReport(snapshot: FunctionsSnapshot, pathArg: string | undefined, metric: FunctionMetricName, limit: number): string {
    const scope = normalize(pathArg);
    const file = snapshot.files.find((candidate) => normalize(candidate.path) === scope && scope !== '');
    if (file) {
        if (file.functions.length === 0) {
            return `${file.path}: no functions.`;
        }
        const ordered = [...file.functions].sort((a, b) => a.lineStart - b.lineStart);
        return [`${file.path}: ${ordered.length} functions`, ...ordered.map((fn) => `- ${formatFunction(fn)}`)].join('\n');
    }
    const ranked = snapshot.files
        .filter((candidate) => inScope(normalize(candidate.path), scope))
        .flatMap((candidate) => candidate.functions.map((fn) => ({ path: normalize(candidate.path), fn })))
        .sort((a, b) => b.fn[metric] - a.fn[metric] || a.path.localeCompare(b.path) || a.fn.lineStart - b.fn.lineStart);
    if (ranked.length === 0) {
        throw new Error(`No measured function at or under "${scope}". Paths are relative to the analysed folder.`);
    }
    const top = ranked.slice(0, limit);
    return [
        `Top ${top.length} of ${ranked.length} functions by ${metric === 'lineCount' ? 'NLOC' : metric === 'complexity' ? 'CCN' : 'parameters'}${scope ? ` under ${scope}` : ''}:`,
        ...top.map(({ path: filePath, fn }, index) => `${index + 1}. ${filePath}: ${formatFunction(fn)}`),
    ].join('\n');
}

export const NO_FUNCTION_METRICS = 'The per-function metrics are not measured for this analysis (the Code-XR IDE measures them beside its scene; VS Code has none). Use get_metrics for per-file numbers such as maxComplexity and highComplexityFunctions.';

export function evolutionReport(frames: readonly { frame: EvolutionFrame; records: readonly FileMetrics[] }[], fileArg: string | undefined, metric: string): string {
    const file = normalize(fileArg);
    const lines = frames.map(({ frame, records }) => {
        const when = frameWhen(frame);
        if (file) {
            const inside = records.filter((record) => inScope(record.relativePath, file));
            if (inside.length === 0) {
                return `- ${when}: (not present)`;
            }
            const total = inside.map((record) => numeric(record, metric)).filter((value): value is number => value !== null).reduce((a, b) => a + b, 0);
            return `- ${when}: ${metric}=${round(total)}${inside.length > 1 ? ` over ${inside.length} files` : ''}`;
        }
        const summary = summarize(records);
        return `- ${when}: files=${summary['files']}, codeLines=${summary['total codeLines'] ?? '?'}, avg complexity=${summary['avg cyclomaticComplexityNumber'] ?? '?'}, max complexity=${summary['max maxComplexity'] ?? '?'}`;
    });
    return [`Project evolution, ${frames.length} snapshots (oldest first)${file ? ` for ${file}` : ''}:`, ...lines].join('\n');
}
