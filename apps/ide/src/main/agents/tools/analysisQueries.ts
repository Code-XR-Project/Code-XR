import fs from 'node:fs';
import path from 'node:path';
import { clip, numberArg, stringArg } from './toolTypes.ts';
import type { FunctionRecord, FunctionsSnapshot } from './analysisState.ts';

/**
 * Code-XR's analysis queries (A10, AF10): the pure, host-free half of the
 * analysis tools, shared by the built-in agent (analysisTools.ts) and by the
 * Code-XR MCP server that external agents get (src/codexrMcp). Each query
 * reads only what an XR analysis already wrote into its static folder and
 * never starts an analysis or downloads anything:
 * - `data.json`: one metrics record per analysed file;
 * - `dependency-graph.json`: the graph, once the scene's dependency mode ran;
 * - `evolution/revision-N/`: the frames of the last project-evolution movie;
 * - O22 (#524): the per-function metrics the IDE measures beside the scene
 *   (data.json has per-file records only), handed in as a `QuerySources`.
 * This is the bridge to the thesis' prediction work: an agent reasons over
 * the same measurements the person sees in XR. Keeping the definitions here
 * (name, description, JSON Schema, run) is what keeps both surfaces identical.
 */

export interface FileMetrics {
    readonly relativePath: string;
    readonly language?: string;
    readonly [metric: string]: unknown;
}

/** The metrics agents are pointed at first (all of a record's numeric fields stay available). */
export const KEY_METRICS = [
    'totalLines', 'codeLines', 'commentRatio', 'functionCount', 'classCount',
    'maxComplexity', 'cyclomaticComplexityNumber', 'highComplexityFunctions', 'criticalComplexityFunctions',
    'maxFunctionLines', 'averageFunctionLines', 'maxFunctionParameters', 'averageFunctionNestingDepth',
    'maxCognitiveComplexity', 'averageMaintainabilityIndex', 'totalHalsteadBugs',
] as const;

const MAX_JSON_BYTES = 64 * 1024 * 1024;

export const NO_ANALYSIS = 'No Code-XR analysis is open in this window. Ask the person to run "Analyse Project (XR)" from the Code-XR view first; agents cannot start one.';

async function readJson(file: string): Promise<unknown> {
    const stat = await fs.promises.stat(file);
    if (stat.size > MAX_JSON_BYTES) {
        throw new Error(`${path.basename(file)} is too large to read.`);
    }
    return JSON.parse(await fs.promises.readFile(file, 'utf8')) as unknown;
}

function recordsOf(data: unknown): FileMetrics[] {
    return Array.isArray(data)
        ? data.filter((item): item is FileMetrics => !!item && typeof item === 'object' && typeof (item as Record<string, unknown>)['relativePath'] === 'string')
            .map((item) => ({ ...item, relativePath: item.relativePath.replace(/\\/g, '/') }))
        : [];
}

export const normalize = (value: string | undefined): string => (value ?? '').replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');

function inScope(file: string, scope: string): boolean {
    return !scope || file === scope || file.startsWith(`${scope}/`);
}

function numeric(record: FileMetrics, metric: string): number | null {
    const value = record[metric];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const round = (value: number): number => Math.round(value * 100) / 100;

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

function formatRecord(record: FileMetrics): string {
    const parts = KEY_METRICS.map((metric) => [metric, numeric(record, metric)] as const)
        .filter(([, value]) => value !== null)
        .map(([metric, value]) => `${metric}=${value}`);
    return `${record.relativePath}${record.language ? ` (${record.language})` : ''}: ${parts.join(', ')}`;
}

function formatSummary(summary: Record<string, number>): string {
    return Object.entries(summary).map(([key, value]) => `${key}: ${value}`).join('\n');
}

export function metricsReport(records: readonly FileMetrics[], scopeArg: string | undefined): string {
    const scope = normalize(scopeArg);
    const exact = records.find((record) => record.relativePath === scope);
    if (exact) {
        return formatRecord(exact);
    }
    const inside = records.filter((record) => inScope(record.relativePath, scope));
    if (inside.length === 0) {
        throw new Error(`The analysis has no file at or under "${scope}". Paths are relative to the project root.`);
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
    const scope = normalize(scopeArg);
    const ranked = records
        .filter((record) => inScope(record.relativePath, scope))
        .map((record) => ({ record, value: numeric(record, metric) }))
        .filter((entry): entry is { record: FileMetrics; value: number } => entry.value !== null)
        .sort((a, b) => b.value - a.value)
        .slice(0, limit);
    if (ranked.length === 0) {
        const known = Object.keys(records[0] ?? {}).filter((key) => typeof records[0]?.[key] === 'number');
        throw new Error(`No file has the metric "${metric}". Known metrics: ${known.join(', ')}.`);
    }
    return [`Top ${ranked.length} files by ${metric}${scope ? ` under ${scope}` : ''}:`, ...ranked.map(({ record, value }, index) => `${index + 1}. ${record.relativePath}: ${metric}=${value} | ${formatRecord(record).split(': ').slice(1).join(': ')}`)].join('\n');
}

interface GraphNode { readonly id: string; readonly relativePath?: string; readonly label?: string; readonly external?: boolean; readonly metrics?: Record<string, number> }
interface GraphEdge { readonly source: string; readonly target: string; readonly kind?: string; readonly occurrences?: number }

export function dependenciesReport(graph: unknown, fileArg: string | undefined, limit: number): string {
    const record = (graph && typeof graph === 'object' ? graph : {}) as { nodes?: GraphNode[]; edges?: GraphEdge[] };
    const nodes = Array.isArray(record.nodes) ? record.nodes : [];
    const edges = Array.isArray(record.edges) ? record.edges : [];
    const nameOf = (id: string): string => {
        const node = nodes.find((candidate) => candidate.id === id);
        return node?.relativePath ?? node?.label ?? id;
    };
    const file = normalize(fileArg);
    if (!file) {
        const ranked = nodes.filter((node) => !node.external && node.metrics)
            .sort((a, b) => (b.metrics?.['degree'] ?? 0) - (a.metrics?.['degree'] ?? 0))
            .slice(0, limit);
        const cycles = nodes.filter((node) => (node.metrics?.['cycleSize'] ?? 0) > 1).map((node) => node.relativePath ?? node.label);
        return [
            `${nodes.length} nodes, ${edges.length} edges.`,
            `Most connected (fanIn/fanOut):`,
            ...ranked.map((node) => `- ${node.relativePath ?? node.label}: fanIn=${node.metrics?.['fanIn'] ?? 0}, fanOut=${node.metrics?.['fanOut'] ?? 0}`),
            cycles.length > 0 ? `In dependency cycles: ${cycles.slice(0, limit).join(', ')}${cycles.length > limit ? ` and ${cycles.length - limit} more` : ''}` : 'No dependency cycles.',
        ].join('\n');
    }
    const node = nodes.find((candidate) => normalize(candidate.relativePath) === file);
    if (!node) {
        throw new Error(`"${file}" is not in the dependency graph.`);
    }
    const describe = (list: readonly GraphEdge[], end: 'source' | 'target'): string[] => {
        const grouped = new Map<string, string[]>();
        for (const edge of list) {
            const other = nameOf(edge[end]);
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

function formatFunction(fn: FunctionRecord): string {
    return `${fn.name} (lines ${fn.lineStart}-${fn.lineEnd}): CCN=${fn.complexity}, NLOC=${fn.lineCount}, params=${fn.parameters}`;
}

/**
 * Per-function metrics: every function of one file in source order, or the
 * top `limit` functions by `metric` under a folder (or the whole project).
 */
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
        throw new Error(`No measured function at or under "${scope}". Paths are relative to the project root.`);
    }
    const top = ranked.slice(0, limit);
    return [
        `Top ${top.length} of ${ranked.length} functions by ${metric === 'lineCount' ? 'NLOC' : metric === 'complexity' ? 'CCN' : 'parameters'}${scope ? ` under ${scope}` : ''}:`,
        ...top.map(({ path: file, fn }, index) => `${index + 1}. ${file}: ${formatFunction(fn)}`),
    ].join('\n');
}

export const NO_FUNCTION_METRICS = 'The per-function metrics are not measured yet: the IDE measures them after the analysis opens its scene. Try again in a moment, or use get_metrics for per-file numbers.';

interface EvolutionFrame { readonly label?: string; readonly date?: string; readonly url?: string }

export function evolutionReport(frames: readonly { frame: EvolutionFrame; records: readonly FileMetrics[] }[], fileArg: string | undefined, metric: string): string {
    const file = normalize(fileArg);
    const lines = frames.map(({ frame, records }) => {
        const when = [frame.date, frame.label].filter(Boolean).join(' ');
        if (file) {
            const inside = records.filter((record) => inScope(record.relativePath, file));
            if (inside.length === 0) {
                return `- ${when}: (not present)`;
            }
            const values = inside.map((record) => numeric(record, metric)).filter((value): value is number => value !== null);
            const total = values.reduce((a, b) => a + b, 0);
            return `- ${when}: ${metric}=${round(inside.length === 1 ? total : total)}${inside.length > 1 ? ` over ${inside.length} files` : ''}`;
        }
        const summary = summarize(records);
        return `- ${when}: files=${summary['files']}, codeLines=${summary['total codeLines'] ?? '?'}, avg complexity=${summary['avg cyclomaticComplexityNumber'] ?? '?'}, max complexity=${summary['max maxComplexity'] ?? '?'}`;
    });
    return [`Project evolution, ${frames.length} snapshots (oldest first)${file ? ` for ${file}` : ''}:`, ...lines].join('\n');
}

/** The last project-evolution movie under `root`, oldest frame first. */
export async function readEvolution(root: string): Promise<{ frame: EvolutionFrame; records: FileMetrics[] }[] | null> {
    const dir = path.join(root, 'evolution');
    let revisions: number[];
    try {
        revisions = (await fs.promises.readdir(dir)).map((name) => /^revision-(\d+)$/.exec(name)?.[1]).filter((value): value is string => !!value).map(Number);
    } catch {
        return null;
    }
    const latest = Math.max(...revisions);
    if (!Number.isFinite(latest)) {
        return null;
    }
    const manifest = (await readJson(path.join(dir, `revision-${latest}`, 'manifest.json'))) as { frames?: EvolutionFrame[] };
    const frames = Array.isArray(manifest.frames) ? manifest.frames : [];
    const out: { frame: EvolutionFrame; records: FileMetrics[] }[] = [];
    for (const [index, frame] of frames.entries()) {
        const name = path.basename(frame.url ?? `data${index + 1}.json`);
        if (!/^data\d+\.json$/.test(name)) {
            continue;
        }
        out.push({ frame, records: recordsOf(await readJson(path.join(dir, `revision-${latest}`, name))) });
    }
    return out;
}

/** The metric records of the analysis in `root`; a missing or unreadable data.json reads as "no analysis". */
export async function readMetrics(root: string): Promise<FileMetrics[]> {
    try {
        return recordsOf(await readJson(path.join(root, 'data.json')));
    } catch {
        throw new Error(NO_ANALYSIS);
    }
}

/** Where a query finds what is not in the analysis folder (O22, #524). */
export interface QuerySources {
    /** The project's per-function metrics, or null while they are not measured. */
    functions?(): Promise<FunctionsSnapshot | null>;
}

const metricDescription = `Metric name, e.g. ${KEY_METRICS.slice(0, 7).join(', ')}.`;

/** One read-only analysis query: what a tool needs, minus how it finds the analysis folder. */
export interface AnalysisQuery {
    readonly name: string;
    readonly title: string;
    readonly description: string;
    /** JSON Schema of the arguments: every property optional, strings and integers only. */
    readonly parameters: {
        readonly type: 'object';
        readonly properties: Readonly<Record<string, { readonly type: 'string' | 'integer'; readonly description: string }>>;
    };
    /** One line for the chat: what the call asks. */
    summary(args: Record<string, unknown>): string;
    /** The answer as text (clipped), from the analysis folder `root`; throws a readable Error. */
    run(args: Record<string, unknown>, root: string, sources?: QuerySources): Promise<string>;
}

export const ANALYSIS_QUERIES: readonly AnalysisQuery[] = [
    {
        name: 'get_metrics',
        title: 'Read Code-XR metrics',
        description: 'Code-XR metrics (lines, functions, complexity, cognitive complexity, maintainability, parameters, nesting) for one file, or totals and averages for a folder or the whole project, from the analysis open in the IDE.',
        parameters: { type: 'object', properties: { path: { type: 'string', description: 'A file or folder relative to the project root; "" for the whole project.' } } },
        summary: (args) => `metrics of ${normalize(args['path'] as string | undefined) || 'the project'}`,
        async run(args, root) {
            return clip(metricsReport(await readMetrics(root), stringArg(args, 'path', false)));
        },
    },
    {
        name: 'get_hotspots',
        title: 'Find complexity hot spots',
        description: 'The files that rank highest on a Code-XR metric (default maxComplexity), optionally under a folder: where to look first for risky code.',
        parameters: {
            type: 'object',
            properties: {
                metric: { type: 'string', description: metricDescription },
                limit: { type: 'integer', description: 'How many files (default 10, max 50).' },
                path: { type: 'string', description: 'Only files under this folder.' },
            },
        },
        summary: (args) => `top files by ${String(args['metric'] ?? 'maxComplexity')}`,
        async run(args, root) {
            const metric = stringArg(args, 'metric', false) ?? 'maxComplexity';
            const limit = Math.min(50, Math.max(1, numberArg(args, 'limit') ?? 10));
            return clip(hotspotsReport(await readMetrics(root), metric, limit, stringArg(args, 'path', false)));
        },
    },
    {
        name: 'get_dependencies',
        title: 'Read the dependency graph',
        description: 'From Code-XR\'s dependency graph: for a file, what it depends on and what uses it; without a file, the most connected files and any cycles. Kept up to date in the background while the analysis is open.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'A file relative to the project root; omit for the overview.' },
                limit: { type: 'integer', description: 'How many entries per list (default 20, max 100).' },
            },
        },
        summary: (args) => `dependencies of ${normalize(args['path'] as string | undefined) || 'the project'}`,
        async run(args, root) {
            let graph: unknown;
            try {
                graph = await readJson(path.join(root, 'dependency-graph.json'));
            } catch {
                throw new Error('The dependency graph is not ready yet: Code-XR computes it in the background once the analysis opens (opening the Dependency graph mode in the XR scene also does). Try again in a moment.');
            }
            return clip(dependenciesReport(graph, stringArg(args, 'path', false), Math.min(100, Math.max(1, numberArg(args, 'limit') ?? 20))));
        },
    },
    {
        name: 'get_evolution',
        title: 'Read the project\'s evolution',
        description: 'How metrics changed across the Git history snapshots of Code-XR\'s last project-evolution movie: the whole project, or one metric for a file or folder. Code-XR makes a movie in the background when the analysis has none.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'A file or folder; omit for project totals.' },
                metric: { type: 'string', description: `${metricDescription} Used with path; default codeLines.` },
            },
        },
        summary: (args) => `evolution of ${normalize(args['path'] as string | undefined) || 'the project'}`,
        async run(args, root) {
            const frames = await readEvolution(root);
            if (!frames || frames.length === 0) {
                throw new Error('The project-evolution movie is not ready yet: Code-XR makes one in the background about half a minute after the analysis opens, in a Git repository (running Project evolution in the XR scene also does). Try again later.');
            }
            return clip(evolutionReport(frames, stringArg(args, 'path', false), stringArg(args, 'metric', false) ?? 'codeLines'));
        },
    },
    {
        name: 'get_functions',
        title: 'Read per-function metrics',
        description: 'Per-function Code-XR metrics (cyclomatic complexity CCN, lines of code NLOC, parameters, line range): every function of one file, or the top functions under a folder or the whole project ranked by a metric. Use it to find the exact functions to refactor.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'A file (all its functions) or a folder (its top functions), relative to the project root; omit for the whole project.' },
                metric: { type: 'string', description: 'Ranking for a folder: complexity (default), lines or parameters.' },
                limit: { type: 'integer', description: 'How many functions for a folder (default 10, max 100).' },
            },
        },
        summary: (args) => `functions of ${normalize(args['path'] as string | undefined) || 'the project'}`,
        async run(args, _root, sources) {
            const metric = functionMetricOf(stringArg(args, 'metric', false));
            const limit = Math.min(100, Math.max(1, numberArg(args, 'limit') ?? 10));
            const snapshot = await sources?.functions?.() ?? null;
            if (!snapshot) {
                throw new Error(NO_FUNCTION_METRICS);
            }
            return clip(functionsReport(snapshot, stringArg(args, 'path', false), metric, limit));
        },
    },
    {
        name: 'get_analysis_status',
        title: 'Check what the analysis holds',
        description: 'What the Code-XR analysis open in the IDE can answer right now: how many files it measured, and whether the dependency graph, the project-evolution movie and the per-function metrics exist yet. Call it first to know which other tools will work.',
        parameters: { type: 'object', properties: {} },
        summary: () => 'what the analysis holds',
        async run(_args, root, sources) {
            return clip(await analysisStatusReport(root, sources));
        },
    },
];

/** #606: one line per part of the analysis, so an agent knows which tool can answer before calling it. */
export async function analysisStatusReport(root: string, sources?: QuerySources): Promise<string> {
    const records = await readMetrics(root);
    const languages = new Set(records.map((record) => record.language).filter((language): language is string => typeof language === 'string' && !!language));
    const graph = await fs.promises.stat(path.join(root, 'dependency-graph.json')).then((stat) => stat.isFile(), () => false);
    const frames = await readEvolution(root).catch(() => null);
    const functions = await sources?.functions?.().catch(() => null) ?? null;
    return [
        `Metrics (get_metrics, get_hotspots): ${records.length} files${languages.size ? ` in ${[...languages].sort().join(', ')}` : ''}.`,
        graph
            ? 'Dependency graph (get_dependencies): available.'
            : 'Dependency graph (get_dependencies): not ready yet; Code-XR computes it in the background once the analysis opens.',
        frames && frames.length > 0
            ? `Project evolution (get_evolution): ${frames.length} snapshots.`
            : 'Project evolution (get_evolution): not ready yet; Code-XR makes it in the background shortly after the analysis opens (Git repositories only).',
        functions
            ? 'Per-function metrics (get_functions): available.'
            : 'Per-function metrics (get_functions): not measured yet; the IDE measures them after the analysis opens its scene.',
    ].join('\n');
}
