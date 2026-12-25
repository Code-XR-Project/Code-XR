/**
 * Small readings of what an analysis wrote (paths, numbers, graph nodes, the
 * forecast's back-test), shared by the agent queries (core/agent-context) and
 * the Project briefing (core/briefing), so both say the same of a file. The
 * shapes are structural: each reader keeps its own types.
 */

export interface ReadableNode {
    readonly id: string;
    readonly relativePath?: string;
    readonly label?: string;
}

/** A path as the analysis spells it: forward slashes, no leading `./` or `/`, no trailing `/`. */
export const normalize = (value: string | undefined): string => (value ?? '').replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');

/** Whether `file` (a path as some artefact spells it: relative, anchored or absolute) is `relative`. */
export function samePath(file: string, relative: string): boolean {
    const spelled = file.replace(/\\/g, '/');
    return !!relative && (normalize(spelled) === relative || spelled.endsWith(`/${relative}`));
}

export const percent = (value: number): string => `${Math.round(value * 100)}%`;

/** A record's metric when it is a number. */
export function numeric(record: Readonly<Record<string, unknown>> | undefined, metric: string): number | null {
    const value = record?.[metric];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A file's mean maintainability index, or null without functions: the 0 the analysis writes there is "no data". */
export function maintainabilityOf(record: Readonly<Record<string, unknown>> | undefined): number | null {
    return measured(record, 'averageMaintainabilityIndex');
}

/** `numeric`, where the maintainability of a file without functions is null as well. */
export function measured(record: Readonly<Record<string, unknown>> | undefined, metric: string): number | null {
    return /MaintainabilityIndex$/.test(metric) && numeric(record, 'functionCount') === 0 ? null : numeric(record, metric);
}

/** A node's display path: its relative path for a project file, else its label or id. */
export function nodePath(graph: { readonly nodes: readonly ReadableNode[] }, id: string): string {
    const node = graph.nodes.find((candidate) => candidate.id === id);
    return node?.relativePath ? normalize(node.relativePath) : node?.label ?? id;
}

/** A cycle's loop as paths, closed once ("a -> b -> a") whether or not the report repeats its start. */
export function loopText(graph: { readonly nodes: readonly ReadableNode[] }, loop: readonly string[]): string {
    const closed = loop.length > 1 && loop[loop.length - 1] === loop[0] ? loop : [...loop, loop[0]];
    return closed.map((id) => nodePath(graph, id)).join(' -> ');
}

/** An anomaly's files as paths of the analysis (the movie anchors them; data.json does not). */
export function anomalyFiles(anomaly: { readonly files: readonly string[] }, records: readonly { readonly relativePath: string }[]): string[] {
    return anomaly.files.map((file) => records.find((record) => samePath(file, record.relativePath))?.relativePath ?? normalize(file));
}

interface ReadableBacktest {
    readonly auc: number | null;
    readonly precisionAt10: number;
    readonly baseline: { readonly auc: number | null; readonly precisionAt10: number };
}

/** How a forecast model did in its back-test against the naive baseline. */
export type BacktestQuality = 'unverified' | 'better' | 'similar' | 'weaker';

export function backtestQuality(backtest: ReadableBacktest | null | undefined): BacktestQuality {
    const auc = backtest?.auc;
    if (!backtest || typeof auc !== 'number') {
        return 'unverified';
    }
    if (auc >= (backtest.baseline.auc ?? 0.5) + 0.02 && backtest.precisionAt10 >= backtest.baseline.precisionAt10) {
        return 'better';
    }
    return auc >= 0.6 ? 'similar' : 'weaker';
}
