/**
 * The per-analysis Agent Flow service: opens one agent session (a live IDE
 * chat or a Claude Code / Codex transcript), follows it, and rewrites the
 * dataset the XR runtime draws as events arrive (throttled), under the
 * analysis' static root: `agent-flow/agent-flow-<revision>.json`.
 *
 * The city is fixed when the session is opened (from the classic data.json);
 * deltas come from the live re-analysis, which keeps rewriting data.json while
 * the agent saves files, so the numbers are Code-XR's own metrics, not diff
 * estimates. The dependency graph, when the scene computed one, gives the
 * blast radius. Host-neutral: plain Node, used by the VS Code extension and
 * the Code-XR IDE alike.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { AgentFlowDataset, AgentFlowEntity, AgentFlowFileFunctions, AgentFlowFileMetrics, AgentTraceEvent, AgentTraceSourceSummary } from './agentFlowModels';
import { buildAgentFlowDataset } from './agentFlowBuilder';
import { buildAgentFlowForecast, type AgentFlowForecastState } from './agentFlowForecast';
import type { CityLayout } from './agentFlowLayout';
import { type AgentTraceSource, agentTraceSourcesWith, type DiscoveryOptions, listAgentTraceSources, onLiveAgentTraceSourcesChanged, summarizeSource } from './agentTraceSources';
import type { AgentChatMessage } from './chatMessages';
import { analysisMeasuredAt, readAnalysisRows, readArtefact, rowPath } from '../artefacts/analysisRows';
import type { JsonRecord } from '../common/jsonRecord';
import { deleteClaudeCodeChatOrExplain, type DeletedClaudeCodeChat } from './claudeCodeChats';
import { namesOfRoot } from './sessionStores';

export const AGENT_FLOW_FOLDER = 'agent-flow';
const REBUILD_THROTTLE_MS = 600;
/** A long session takes longer to rebuild: the wait grows with it, so that it never takes more than a fifth of the time. */
const REBUILD_REST = 4;
/** How often an open session is asked whether its agent is still running. */
const LIVE_CHECK_MS = 2_000;
/** Dataset files kept on disk; older revisions are removed (a viewer mid-fetch still finds the previous one). */
const KEEP_REVISIONS = 3;

/**
 * The functions of files as they are now (the backend's functions mode),
 * paths relative to the root: `null` asks for every file under the root, a
 * list for those root-relative files only. One floor per function.
 */
export type AgentFlowFunctionProvider = (paths: string[] | null) => Promise<AgentFlowFileFunctions[]>;

/**
 * The analysed folder's Code Forecast as Agent Flow reads it (#633): its
 * current state, a way to have it computed once in the background, and a
 * change notification. The host wires the forecast service in
 * (agentFlowHostWiring.ts); without one the city has no weather.
 */
export interface AgentFlowForecastSource {
    state(): AgentFlowForecastState;
    /** Starts the first computation when there is none; never waits for it. */
    ensure(): void;
    onChange(listener: () => void): () => void;
}

/** The conversation of the open session (#1224): `first` with what there was when it opened, then what is new. */
export type ChatMessagesListener = (source: AgentTraceSource, messages: readonly AgentChatMessage[], first: boolean) => void;

export interface AgentFlowServiceOptions {
    /** The analysed folder (absolute). */
    root: string;
    /** The analysis' static root (data.json, dependency-graph.json live here). */
    staticRoot: string;
    discovery?: DiscoveryOptions;
    throttleMs?: number;
    liveCheckMs?: number;
    now?: () => number;
    /** Without it the buildings have no floors. */
    functions?: AgentFlowFunctionProvider;
}

function numberField(record: Record<string, unknown>, ...names: string[]): number | undefined {
    for (const name of names) {
        const value = record[name];
        if (typeof value === 'number' && Number.isFinite(value)) { return value; }
    }
    return undefined;
}

/** One classic analysis record as city metrics, or null when it names no file. */
function recordMetrics(record: JsonRecord): AgentFlowFileMetrics | null {
    const rel = rowPath(record);
    if (rel === null) { return null; }
    const metrics: AgentFlowFileMetrics = {
        path: rel,
        loc: numberField(record, 'codeLines', 'linesCount', 'totalLines') ?? 0,
    };
    const complexity = numberField(record, 'cyclomaticComplexityNumber', 'maxComplexity', 'complexity');
    if (complexity !== undefined) { metrics.complexity = complexity; }
    const functions = numberField(record, 'functionCount', 'functionsCount');
    if (functions !== undefined) { metrics.functions = functions; }
    if (typeof record.language === 'string') { metrics.language = record.language; }
    return metrics;
}

/** The classic analysis records as city metrics. */
export function readAnalysisMetrics(staticRoot: string): AgentFlowFileMetrics[] {
    return readAnalysisRows(staticRoot).map(recordMetrics).filter((metrics) => metrics !== null);
}

interface DependencyGraphJson {
    nodes: Array<{ id?: string; relativePath?: string }>;
    edges: Array<{ source?: string; target?: string }>;
}

/** The scene's dependency graph file, when it ran and has nodes and edges. */
function readDependencyGraph(staticRoot: string): DependencyGraphJson | undefined {
    const graph = readArtefact(staticRoot, 'dependency-graph.json') as Partial<DependencyGraphJson> | null | undefined;
    if (!Array.isArray(graph?.nodes) || !Array.isArray(graph?.edges)) { return undefined; }
    return graph as DependencyGraphJson;
}

function nodePaths(nodes: DependencyGraphJson['nodes']): Map<string, string> {
    const pathById = new Map<string, string>();
    for (const node of nodes) {
        if (node?.id && node.relativePath) { pathById.set(node.id, node.relativePath.replace(/\\/g, '/')); }
    }
    return pathById;
}

/** `[importer, imported]` file pairs from the scene's dependency graph, when it ran. */
export function readDependencyEdges(staticRoot: string): Array<[string, string]> | undefined {
    const graph = readDependencyGraph(staticRoot);
    if (!graph) { return undefined; }
    const pathById = nodePaths(graph.nodes);
    const edges: Array<[string, string]> = [];
    for (const edge of graph.edges) {
        const from = edge?.source ? pathById.get(edge.source) : undefined;
        const to = edge?.target ? pathById.get(edge.target) : undefined;
        if (from && to && from !== to) { edges.push([from, to]); }
    }
    return edges;
}

export class AgentFlowService {
    private source: AgentTraceSource | null = null;
    private stopFollow: (() => void) | null = null;
    private events: AgentTraceEvent[] = [];
    private baseMetrics: AgentFlowFileMetrics[] = [];
    private baseMeasuredAt: number | undefined;
    private layout: CityLayout | undefined;
    private revision = 0;
    private timer: NodeJS.Timeout | null = null;
    private liveTimer: NodeJS.Timeout | null = null;
    private rebuildMs = 0;
    private entity: AgentFlowEntity = { entityKind: 'agent-flow', entityId: 'main', status: 'idle', revision: 0, datasetUrl: null, sourceId: null, live: false };
    private readonly listeners = new Set<(entity: AgentFlowEntity) => void>();
    private readonly chatListeners = new Set<ChatMessagesListener>();
    private stopMessages: (() => void) | null = null;
    private lastDataset: AgentFlowDataset | null = null;
    private disposed = false;
    /** Functions per root-relative path, filled by the provider (whole root once, written files after). */
    private functions = new Map<string, AgentFlowFileFunctions>();
    private functionsRun: Promise<void> | null = null;
    private functionsQueued: Set<string> | null = null;
    private functionsAll = false;
    private forecastSource: AgentFlowForecastSource | null = null;
    private stopForecast: (() => void) | null = null;

    private readonly options: AgentFlowServiceOptions;
    private readonly stopSourcesWatch: () => void;

    // Plain assignments (no parameter properties): the IDE loads core with Node's type stripping.
    constructor(options: AgentFlowServiceOptions) {
        this.options = options;
        // A chat started or deleted in the IDE: the scene's picker lists it (or drops it) at once.
        this.stopSourcesWatch = onLiveAgentTraceSourcesChanged(() => {
            if (!this.disposed) { this.setEntity({ sourcesRevision: (this.entity.sourcesRevision ?? 0) + 1 }); }
        });
    }

    public get root(): string { return this.options.root; }

    private get realRoot(): string { return namesOfRoot(this.options.root).at(-1) ?? this.options.root; }

    public getEntity(): AgentFlowEntity { return this.entity; }

    public getDataset(): AgentFlowDataset | null { return this.lastDataset; }

    /** Notified on every entity change (open, new dataset revision, close, error). */
    public onEntity(listener: (entity: AgentFlowEntity) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Follows the conversation of every session opened from now on. */
    public onChatMessages(listener: ChatMessagesListener): () => void {
        this.chatListeners.add(listener);
        return () => { this.chatListeners.delete(listener); };
    }

    private followMessages(source: AgentTraceSource): void {
        if (this.chatListeners.size === 0) { return; }
        let first = true;
        const tell = (messages: readonly AgentChatMessage[]): void => {
            for (const listener of this.chatListeners) { listener(source, messages, first); }
            first = false;
        };
        this.stopMessages = source.followMessages?.(tell) ?? null;
        // Nothing written yet: the panel leaves the session before it all the same.
        if (first && this.stopMessages) { tell([]); }
    }

    /**
     * Joins the folder's forecast to every dataset from now on (null: none).
     * A new forecast rebuilds the open session's dataset.
     */
    public setForecastSource(source: AgentFlowForecastSource | null): void {
        this.stopForecast?.();
        this.stopForecast = null;
        this.forecastSource = source;
        if (!source) { return; }
        this.stopForecast = source.onChange(() => { if (this.source) { this.schedule(); } });
        if (this.source) {
            source.ensure();
            this.schedule();
        }
    }

    public listSources(): AgentTraceSourceSummary[] {
        return listAgentTraceSources(this.options.root, this.options.discovery).map(summarizeSource);
    }

    /** Opens a source by id (from listSources). Throws a readable Error when it is gone. */
    public open(sourceId: string): AgentFlowEntity {
        const source = agentTraceSourcesWith(this.options.root, sourceId, this.options.discovery).find((candidate) => candidate.id === sourceId);
        if (!source) {
            throw new Error('That agent session is no longer available. Refresh the list.');
        }
        return this.openSource(source);
    }

    /** Deletes an ended Claude Code chat of this folder (#1139, claudeCodeChats.ts); closes it first when open. */
    public deleteSource(sourceId: string): DeletedClaudeCodeChat {
        const source = agentTraceSourcesWith(this.options.root, sourceId, this.options.discovery).find((candidate) => candidate.id === sourceId);
        if (source && this.entity.sourceId === sourceId && !source.isLive()) { this.close(); }
        const deleted = deleteClaudeCodeChatOrExplain(this.options.root, source, this.options.discovery);
        this.setEntity({ sourcesRevision: (this.entity.sourcesRevision ?? 0) + 1 });
        return deleted;
    }

    /** Chats of this folder were deleted by a command (#1222): the table stops showing one of them, and the picker drops them. */
    public forgetSources(sourceIds: readonly string[]): void {
        if (this.entity.sourceId && sourceIds.includes(this.entity.sourceId)) { this.close(); }
        this.setEntity({ sourcesRevision: (this.entity.sourcesRevision ?? 0) + 1 });
    }

    /** Opens a source object directly (the IDE's live chats, tests). */
    public openSource(source: AgentTraceSource): AgentFlowEntity {
        this.close(false);
        this.source = source;
        this.events = [];
        this.layout = undefined;
        this.baseMeasuredAt = analysisMeasuredAt(this.options.staticRoot);
        this.baseMetrics = readAnalysisMetrics(this.options.staticRoot);
        this.functions = new Map();
        this.requestFunctions(null);
        // Only this machine opens a session (agentFlowBridge.ts): a guest never starts a git run.
        this.forecastSource?.ensure();
        this.setEntity({ status: 'loading', sourceId: source.id, live: source.isLive(), waiting: source.waiting?.() ?? null, datasetUrl: null, message: undefined });
        try {
            this.stopFollow = source.follow((events) => {
                // One by one: a long session has more events than a call takes arguments.
                for (const event of events) { this.events.push(event); }
                this.schedule();
            }, () => { this.events = []; });
        } catch (error) {
            // Closed: a later rebuild would put an empty city where the reason is.
            this.close(false);
            this.setEntity({ status: 'error', live: false, waiting: null, message: `The agent session could not be read: ${error instanceof Error ? error.message : String(error)}` });
            return this.entity;
        }
        this.followMessages(source);
        this.watchLiveness(source);
        // A session with no events yet still gets its (empty) city at once.
        this.schedule(0);
        return this.entity;
    }

    /** An agent that stops writes nothing: without asking, the scene would say LIVE for ever. */
    private watchLiveness(source: AgentTraceSource): void {
        this.liveTimer = setInterval(() => {
            if (this.entity.status === 'ready' && source.isLive() !== this.entity.live) { this.schedule(0); }
            const waiting = source.waiting?.() ?? null;
            if (waiting !== (this.entity.waiting ?? null)) { this.setEntity({ waiting }); }
        }, this.options.liveCheckMs ?? LIVE_CHECK_MS);
        this.liveTimer.unref?.();
    }

    /** #1148: asks the pages showing this scene to play the last `turns` turns of the open session again. */
    public requestReplay(turns: number): void {
        this.setEntity({ replay: { turns, at: this.options.now?.() ?? Date.now() } });
    }

    public close(publish = true): void {
        this.stopFollow?.();
        this.stopFollow = null;
        this.stopMessages?.();
        this.stopMessages = null;
        this.source = null;
        this.events = [];
        this.lastDataset = null;
        this.rebuildMs = 0;
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        if (this.liveTimer) { clearInterval(this.liveTimer); this.liveTimer = null; }
        if (publish) {
            this.setEntity({ status: 'idle', sourceId: null, live: false, waiting: null, datasetUrl: null, message: undefined });
        }
    }

    public dispose(): void {
        this.close(false);
        this.disposed = true;
        this.stopForecast?.();
        this.stopForecast = null;
        this.stopSourcesWatch();
        this.listeners.clear();
        this.chatListeners.clear();
    }

    /** The analysis re-ran: rebuild for fresh deltas. `changed` are the files (absolute) that it measured again. */
    public requestRefresh(changed: readonly string[] = []): void {
        if (!this.source) { return; }
        this.schedule();
        // Their functions moved: re-read those files only. The chat may not have told of the last ones yet, nor does it of what others change.
        const written = (this.lastDataset?.files ?? []).filter((file) => file.touches.writes > 0 || file.created).map((file) => file.path);
        const moved = changed.map((file) => path.relative(this.options.root, file).split(path.sep).join('/'));
        const files = [...new Set([...written, ...moved])];
        if (files.length > 0) { this.requestFunctions(files); }
    }

    /** Settles when no function read is pending (tests). */
    public async functionsSettled(): Promise<void> {
        while (this.functionsRun) { await this.functionsRun; }
    }

    /** Asks the provider for functions (null: the whole root); one run at a time, later asks merged. */
    private requestFunctions(paths: string[] | null): void {
        if (!this.options.functions) { return; }
        if (this.functionsRun) {
            if (paths === null) { this.functionsAll = true; } else {
                this.functionsQueued ??= new Set();
                for (const path of paths) { this.functionsQueued.add(path); }
            }
            return;
        }
        const source = this.source;
        const provider = this.options.functions;
        this.functionsRun = provider(paths).then((entries) => {
            if (this.source !== source || this.disposed) { return; }
            // Only what the provider answered for is replaced: a file it could not
            // read (or left past its cap) keeps its previous floors (#465).
            if (paths === null) { this.functions = new Map(); }
            const spelled = new Map([...this.functions.keys()].map((key) => [key.toLowerCase(), key]));
            for (const entry of entries) {
                const key = entry.path.replace(/\\/g, '/');
                // One entry per file whatever the spelling: a stale [] under another case would win the lookup.
                const known = spelled.get(key.toLowerCase());
                if (known !== undefined && known !== key) { this.functions.delete(known); }
                spelled.set(key.toLowerCase(), key);
                this.functions.set(key, entry);
            }
            this.schedule();
        }, () => {
            // No floors is a valid scene: the buildings stay single blocks.
        }).finally(() => {
            this.functionsRun = null;
            const all = this.functionsAll;
            const queued = this.functionsQueued;
            this.functionsAll = false;
            this.functionsQueued = null;
            if (!this.source || this.disposed) { return; }
            // A session opened while this run was in flight queued its whole-folder
            // read: it runs now, for the session that is open (#465).
            if (all) { this.requestFunctions(null); } else if (queued?.size && this.source === source) { this.requestFunctions([...queued]); }
        });
    }

    /** Rebuilds now (tests, and a host that wants the dataset synchronously). */
    public rebuildNow(): AgentFlowDataset | null {
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        return this.rebuild();
    }

    private schedule(delay = Math.max(this.options.throttleMs ?? REBUILD_THROTTLE_MS, this.rebuildMs * REBUILD_REST)): void {
        if (this.disposed || (this.timer && delay > 0)) { return; }
        if (this.timer) { clearTimeout(this.timer); }
        this.timer = setTimeout(() => {
            this.timer = null;
            this.rebuild();
        }, delay);
        this.timer.unref?.();
    }

    private rebuild(): AgentFlowDataset | null {
        const source = this.source;
        if (!source || this.disposed) { return null; }
        const started = performance.now();
        try {
            const now = this.options.now?.() ?? Date.now();
            this.revision += 1;
            const { dataset, layout } = buildAgentFlowDataset({
                root: this.options.root,
                realRoot: this.realRoot,
                session: {
                    id: source.id,
                    source: source.kind,
                    agent: source.agent,
                    label: source.label(),
                    startedAt: this.events[0]?.at ?? now,
                    updatedAt: source.updatedAt(),
                    live: source.isLive(),
                },
                events: this.events,
                baseMetrics: this.baseMetrics,
                baseMeasuredAt: this.baseMeasuredAt,
                currentMetrics: readAnalysisMetrics(this.options.staticRoot),
                dependencyEdges: readDependencyEdges(this.options.staticRoot),
                revision: this.revision,
                now,
                layout: this.layout,
                functions: [...this.functions.values()],
            });
            this.attachForecast(dataset);
            if (this.baseMetrics.length === 0 && dataset.files.length === 0) {
                dataset.warnings.push('No classic analysis data was found: the city only shows the files the agent touches.');
            }
            this.layout = layout;
            const folder = path.join(this.options.staticRoot, AGENT_FLOW_FOLDER);
            fs.mkdirSync(folder, { recursive: true });
            const name = `agent-flow-${this.revision}.json`;
            const json = JSON.stringify(dataset);
            fs.writeFileSync(path.join(folder, name), json);
            fs.writeFileSync(path.join(folder, 'agent-flow.json'), json);
            this.pruneRevisions(folder);
            this.lastDataset = dataset;
            this.setEntity({ status: 'ready', revision: this.revision, datasetUrl: `/${AGENT_FLOW_FOLDER}/${name}`, live: dataset.session.live, message: undefined });
            return dataset;
        } catch (error) {
            this.setEntity({ status: 'error', message: `Agent flow could not be built: ${error instanceof Error ? error.message : String(error)}` });
            return null;
        } finally {
            this.rebuildMs = performance.now() - started;
        }
    }

    /** The forecast's weather over this city; a forecast that cannot be joined leaves the city without it. */
    private attachForecast(dataset: AgentFlowDataset): void {
        if (!this.forecastSource) { return; }
        try {
            const forecast = buildAgentFlowForecast(dataset, this.forecastSource.state());
            if (forecast) { dataset.forecast = forecast; }
        } catch {
            // The weather is an extra: Agent Flow never fails because of it.
        }
    }

    private pruneRevisions(folder: string): void {
        try {
            for (const name of fs.readdirSync(folder)) {
                const match = /^agent-flow-(\d+)\.json$/.exec(name);
                if (match && Number(match[1]) <= this.revision - KEEP_REVISIONS) {
                    fs.rmSync(path.join(folder, name), { force: true });
                }
            }
        } catch {
            // Pruning is housekeeping; a failure must not break the live view.
        }
    }

    private setEntity(patch: Partial<AgentFlowEntity>): void {
        this.entity = { ...this.entity, ...patch, entityKind: 'agent-flow', entityId: 'main' };
        if (this.entity.message === undefined) { delete this.entity.message; }
        for (const listener of this.listeners) { listener(this.entity); }
    }
}

export * from './agentFlowScenes';
