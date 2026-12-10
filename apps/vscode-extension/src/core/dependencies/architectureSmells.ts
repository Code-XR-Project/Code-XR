/**
 * Architecture smells over a dependency dataset (#624): dependency cycles
 * (Tarjan's strongly connected components), hub modules (fan-in outliers),
 * Robert C. Martin's instability I = Ce / (Ca + Ce) and the violations of his
 * Stable Dependencies Principle (a module depending on a less stable one).
 *
 * Pure and host-free: the dependency service runs it once per project dataset
 * and ships the report inside `dependency-graph.json`, so the XR scene, an
 * export and the IDE all read the same answer (docs/dependency-graph/ARCHITECTURE_SMELLS.md).
 *
 * The unit is the module (a project file). External packages, symbols and
 * `contains` / `call` edges are left out: a package is outside the project's
 * control, `contains` is ownership and `call` is best-effort (see below). Couplings are counted as
 * distinct neighbour modules, so ten imports of one file are one dependency.
 * Every list is ordered deterministically, never by insertion order.
 */

export type ArchitectureSmellKind = 'cycle' | 'hub' | 'sdp-violation';
export type ArchitectureSmellSeverity = 'high' | 'medium' | 'low';

export interface ArchitectureSmellEdge {
    source: string;
    target: string;
}

export interface ArchitectureSmell {
    /** Stable within one report: `cycle:<n>`, `hub:<node>`, `sdp:<source>|<target>`. */
    id: string;
    kind: ArchitectureSmellKind;
    severity: ArchitectureSmellSeverity;
    /** Ranking weight inside a severity band (bigger is worse). */
    score: number;
    title: string;
    /** One line of plain English: what is wrong and why it matters. */
    explanation: string;
    /** Every module involved, sorted. */
    nodeIds: string[];
    /** The dependencies that make the smell (for a cycle: every edge inside it). */
    edges: ArchitectureSmellEdge[];
    /** A cycle only: one concrete shortest loop through it, in dependency order. */
    loop?: string[];
    metrics: Record<string, number>;
}

export interface ModuleStability {
    /** Afferent couplings: distinct project modules depending on this one. */
    ca: number;
    /** Efferent couplings: distinct project modules this one depends on. */
    ce: number;
    /** Ce / (Ca + Ce), rounded to 3 decimals; 0 for an isolated module. */
    instability: number;
}

export interface ArchitectureSmellsReport {
    version: 1;
    /** The relation kinds that counted as dependencies. */
    relationKinds: string[];
    thresholds: { hubFanIn: number; sdpMinimumGap: number };
    summary: {
        modules: number;
        dependencies: number;
        cycles: number;
        modulesInCycles: number;
        hubs: number;
        sdpViolations: number;
        /** Smells found before the per-kind caps below trimmed the list. */
        totalSmells: number;
    };
    /** Ranked: severity, then score, then id. */
    smells: ArchitectureSmell[];
    /** Per module id. Only modules with at least one project dependency. */
    stability: Record<string, ModuleStability>;
}

interface SmellNode {
    id: string;
    kind: string;
    external?: boolean;
    label?: string;
    relativePath?: string;
}

interface SmellEdge {
    source: string;
    target: string;
    kind: string;
}

export interface ArchitectureSmellsInput {
    nodes: readonly SmellNode[];
    edges: readonly SmellEdge[];
}

/**
 * Dependency relations. `contains` (ownership) is absent, and so is `call`:
 * call detection is best-effort, the scene hides calls by default, and on a
 * real project (Code-XR's own src/) calls fused 188 files into one "cycle"
 * that the imports do not have.
 */
export const SMELL_RELATION_KINDS = ['import', 'include', 'require', 'inheritance', 'implementation'] as const;
/** A hub needs at least this many dependents, whatever the project's spread. */
export const HUB_MINIMUM_FAN_IN = 5;
/** I(target) - I(source) below this is noise, not an SDP violation. */
export const SDP_MINIMUM_GAP = 0.25;
/** Per-kind caps on the shipped list (the summary still counts them all). */
export const SMELL_LIMITS = { cycles: 30, hubs: 15, sdp: 40 } as const;
/** Edges a cycle ships at most; the loop is always complete. */
const CYCLE_EDGE_LIMIT = 400;

const SEVERITY_RANK: Record<ArchitectureSmellSeverity, number> = { high: 0, medium: 1, low: 2 };

interface ModuleGraph {
    ids: string[];
    labels: Map<string, string>;
    /** Sorted, distinct, self-loops included. */
    out: Map<string, string[]>;
    into: Map<string, string[]>;
    selfLoops: Set<string>;
    dependencies: number;
}

function compareText(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

function round3(value: number): number {
    return Math.round(value * 1000) / 1000;
}

/** The project-module dependency graph the smells are measured on. */
export function buildModuleGraph(dataset: ArchitectureSmellsInput): ModuleGraph {
    const relationKinds = new Set<string>(SMELL_RELATION_KINDS);
    const modules = dataset.nodes.filter((node) => node.kind === 'file' && !node.external);
    const ids = modules.map((node) => node.id).sort(compareText);
    const known = new Set(ids);
    const labels = new Map(modules.map((node) => [node.id, String(node.relativePath || node.label || node.id)]));
    const outSets = new Map(ids.map((id) => [id, new Set<string>()]));
    const intoSets = new Map(ids.map((id) => [id, new Set<string>()]));
    const selfLoops = new Set<string>();
    for (const edge of dataset.edges) {
        if (!relationKinds.has(edge.kind) || !known.has(edge.source) || !known.has(edge.target)) {
            continue;
        }
        if (edge.source === edge.target) {
            selfLoops.add(edge.source);
        }
        outSets.get(edge.source)!.add(edge.target);
        intoSets.get(edge.target)!.add(edge.source);
    }
    const sorted = (sets: Map<string, Set<string>>) => new Map(
        ids.map((id) => [id, Array.from(sets.get(id)!).sort(compareText)]),
    );
    const out = sorted(outSets);
    const dependencies = ids.reduce((total, id) => total + out.get(id)!.length, 0);
    return { ids, labels, out, into: sorted(intoSets), selfLoops, dependencies };
}

/**
 * Tarjan's strongly connected components, iterative (a deep import chain must
 * not overflow the stack). Returns every component, singletons included, each
 * sorted, in the order Tarjan closes them.
 */
export function stronglyConnectedComponents(ids: readonly string[], out: ReadonlyMap<string, readonly string[]>): string[][] {
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const components: string[][] = [];
    let counter = 0;
    for (const start of ids) {
        if (index.has(start)) {
            continue;
        }
        const frames: Array<{ id: string; next: number }> = [{ id: start, next: 0 }];
        index.set(start, counter);
        low.set(start, counter);
        counter += 1;
        stack.push(start);
        onStack.add(start);
        while (frames.length) {
            const frame = frames[frames.length - 1];
            const neighbours = out.get(frame.id) || [];
            if (frame.next < neighbours.length) {
                const next = neighbours[frame.next];
                frame.next += 1;
                if (!index.has(next)) {
                    index.set(next, counter);
                    low.set(next, counter);
                    counter += 1;
                    stack.push(next);
                    onStack.add(next);
                    frames.push({ id: next, next: 0 });
                } else if (onStack.has(next)) {
                    low.set(frame.id, Math.min(low.get(frame.id)!, index.get(next)!));
                }
                continue;
            }
            frames.pop();
            if (frames.length) {
                const parent = frames[frames.length - 1].id;
                low.set(parent, Math.min(low.get(parent)!, low.get(frame.id)!));
            }
            if (low.get(frame.id) === index.get(frame.id)) {
                const component: string[] = [];
                let member: string;
                do {
                    member = stack.pop()!;
                    onStack.delete(member);
                    component.push(member);
                } while (member !== frame.id);
                components.push(component.sort(compareText));
            }
        }
    }
    return components;
}

/** Ca, Ce and I for every module with at least one project dependency. */
export function moduleStability(graph: ModuleGraph): Record<string, ModuleStability> {
    const stability: Record<string, ModuleStability> = {};
    for (const id of graph.ids) {
        const ca = graph.into.get(id)!.filter((other) => other !== id).length;
        const ce = graph.out.get(id)!.filter((other) => other !== id).length;
        if (ca + ce === 0) {
            continue;
        }
        stability[id] = { ca, ce, instability: round3(ce / (ca + ce)) };
    }
    return stability;
}

/**
 * The shortest loop through `start` inside `members` (breadth-first over
 * sorted neighbours, so ties always resolve the same way), closed on `start`.
 */
export function shortestLoop(start: string, members: ReadonlySet<string>, out: ReadonlyMap<string, readonly string[]>): string[] {
    const previous = new Map<string, string>();
    const queue = [start];
    for (let head = 0; head < queue.length; head += 1) {
        const current = queue[head];
        for (const next of out.get(current) || []) {
            if (!members.has(next)) {
                continue;
            }
            if (next === start) {
                const path = [current];
                while (path[0] !== start) {
                    path.unshift(previous.get(path[0])!);
                }
                return path.concat([start]);
            }
            if (!previous.has(next) && next !== start) {
                previous.set(next, current);
                queue.push(next);
            }
        }
    }
    return [start];
}

/** Tukey's upper fence over the fan-ins, floored at HUB_MINIMUM_FAN_IN. */
export function hubThreshold(fanIns: readonly number[]): number {
    const values = fanIns.filter((value) => value > 0).sort((left, right) => left - right);
    if (!values.length) {
        return HUB_MINIMUM_FAN_IN;
    }
    const quantile = (q: number) => {
        const position = (values.length - 1) * q;
        const base = Math.floor(position);
        const rest = position - base;
        return values[base] + (rest && values[base + 1] !== undefined ? rest * (values[base + 1] - values[base]) : 0);
    };
    const q1 = quantile(0.25);
    const q3 = quantile(0.75);
    return Math.max(HUB_MINIMUM_FAN_IN, Math.ceil(q3 + 1.5 * (q3 - q1)));
}

function shortName(graph: ModuleGraph, id: string): string {
    const label = graph.labels.get(id) || id;
    return label.split('/').pop() || label;
}

function cycleSmells(graph: ModuleGraph, stability: Record<string, ModuleStability>): ArchitectureSmell[] {
    const components = stronglyConnectedComponents(graph.ids, graph.out)
        .filter((component) => component.length > 1 || graph.selfLoops.has(component[0]))
        .sort((left, right) => right.length - left.length || compareText(left[0], right[0]));
    return components.map((members, position) => {
        const memberSet = new Set(members);
        const anchor = members.slice().sort((left, right) =>
            (stability[right]?.ca || 0) - (stability[left]?.ca || 0) || compareText(left, right))[0];
        const loop = shortestLoop(anchor, memberSet, graph.out);
        const edges: ArchitectureSmellEdge[] = [];
        for (const source of members) {
            for (const target of graph.out.get(source)!) {
                if (memberSet.has(target)) {
                    edges.push({ source, target });
                }
            }
        }
        const size = members.length;
        const selfLoop = size === 1;
        const path = loop.map((id) => shortName(graph, id)).join(' → ');
        return {
            id: `cycle:${position + 1}`,
            kind: 'cycle' as const,
            severity: selfLoop ? 'low' as const : size >= 4 ? 'high' as const : 'medium' as const,
            score: size * 10 + edges.length,
            title: selfLoop ? `Self-dependency: ${shortName(graph, anchor)}` : `Cycle of ${size} modules`,
            explanation: selfLoop
                ? `${shortName(graph, anchor)} depends on itself; harmless at runtime but it hides a cycle detector's signal.`
                : `${size} modules depend on each other in a loop (${path}); none can change, test or be reused alone.`,
            nodeIds: members,
            edges: edges.slice(0, CYCLE_EDGE_LIMIT),
            loop,
            metrics: { size, edges: edges.length, loopLength: Math.max(0, loop.length - 1) },
        };
    });
}

function hubSmells(graph: ModuleGraph, stability: Record<string, ModuleStability>, threshold: number): ArchitectureSmell[] {
    return graph.ids
        .filter((id) => (stability[id]?.ca || 0) >= threshold)
        .map((id) => {
            const { ca, ce, instability } = stability[id];
            const name = shortName(graph, id);
            // A stable hub (low I) is what Martin asks for; an unstable one is
            // the real risk: many dependents on code that itself keeps moving.
            const risky = instability >= 0.5;
            return {
                id: `hub:${id}`,
                kind: 'hub' as const,
                severity: risky ? 'high' as const : ca >= threshold * 2 ? 'medium' as const : 'low' as const,
                score: ca,
                title: `Hub: ${name}`,
                explanation: risky
                    ? `${ca} modules depend on ${name}, yet it depends on ${ce} others itself (I=${instability.toFixed(2)}): every change there ripples far.`
                    : `${ca} modules depend on ${name} (I=${instability.toFixed(2)}): load-bearing, so a change to it reaches all of them.`,
                nodeIds: [id],
                edges: graph.into.get(id)!.filter((source) => source !== id).map((source) => ({ source, target: id })),
                metrics: { fanIn: ca, fanOut: ce, instability, threshold },
            };
        });
}

function sdpSmells(
    graph: ModuleGraph,
    stability: Record<string, ModuleStability>,
    componentOf: ReadonlyMap<string, number>,
): ArchitectureSmell[] {
    const smells: ArchitectureSmell[] = [];
    for (const source of graph.ids) {
        for (const target of graph.out.get(source)!) {
            // Inside a cycle some edge always points "up": the cycle already says it.
            if (source === target || componentOf.get(source) === componentOf.get(target)) {
                continue;
            }
            const from = stability[source].instability;
            const to = stability[target].instability;
            const gap = round3(to - from);
            if (gap < SDP_MINIMUM_GAP) {
                continue;
            }
            const sourceName = shortName(graph, source);
            const targetName = shortName(graph, target);
            smells.push({
                id: `sdp:${source}|${target}`,
                kind: 'sdp-violation',
                severity: gap >= 0.6 ? 'high' : gap >= 0.4 ? 'medium' : 'low',
                score: gap,
                title: `Unstable dependency: ${sourceName} → ${targetName}`,
                explanation: `${sourceName} (I=${from.toFixed(2)}) depends on the less stable ${targetName} (I=${to.toFixed(2)}): stable code should not lean on volatile code.`,
                nodeIds: [source, target].sort(compareText),
                edges: [{ source, target }],
                metrics: { sourceInstability: from, targetInstability: to, gap },
            });
        }
    }
    return smells;
}

/** Severity, then score (descending), then id: the order every consumer shows. */
export function compareSmells(left: ArchitectureSmell, right: ArchitectureSmell): number {
    return SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity]
        || right.score - left.score
        || compareText(left.id, right.id);
}

/** The whole report for one dependency dataset. */
export function computeArchitectureSmells(dataset: ArchitectureSmellsInput): ArchitectureSmellsReport {
    const graph = buildModuleGraph(dataset);
    const stability = moduleStability(graph);
    const componentOf = new Map<string, number>();
    stronglyConnectedComponents(graph.ids, graph.out).forEach((component, position) => {
        component.forEach((id) => componentOf.set(id, position));
    });
    const threshold = hubThreshold(graph.ids.map((id) => stability[id]?.ca || 0));
    const cycles = cycleSmells(graph, stability).sort(compareSmells);
    const hubs = hubSmells(graph, stability, threshold).sort(compareSmells);
    const sdp = sdpSmells(graph, stability, componentOf).sort(compareSmells);
    const smells = cycles.slice(0, SMELL_LIMITS.cycles)
        .concat(hubs.slice(0, SMELL_LIMITS.hubs), sdp.slice(0, SMELL_LIMITS.sdp))
        .sort(compareSmells);
    return {
        version: 1,
        relationKinds: [...SMELL_RELATION_KINDS],
        thresholds: { hubFanIn: threshold, sdpMinimumGap: SDP_MINIMUM_GAP },
        summary: {
            modules: graph.ids.length,
            dependencies: graph.dependencies,
            cycles: cycles.filter((smell) => smell.nodeIds.length > 1).length,
            modulesInCycles: cycles.reduce((total, smell) => total + (smell.nodeIds.length > 1 ? smell.nodeIds.length : 0), 0),
            hubs: hubs.length,
            sdpViolations: sdp.length,
            totalSmells: cycles.length + hubs.length + sdp.length,
        },
        smells,
        stability,
    };
}
