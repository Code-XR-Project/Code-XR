/**
 * Agent Flow: the fifth analysis type. Watches an AI coding agent work on the
 * analysis table: which files it reads, searches, edits and runs, in which
 * order, turn by turn, with the metric deltas its edits cause.
 *
 * The contract of every producer and consumer: the normalized trace event each
 * agent source is mapped to (ACP chats of the IDE, Claude Code transcripts, Codex
 * rollouts) and the dataset the browser draws (`agent-flow/agent-flow-<rev>.json`).
 *
 * Pure types and constants, no runtime imports: the IDE reads it through
 * `@codexr/core/agent-flow/agentFlowModels` and the tests from `out/`.
 */
import type { AgentFlowTurnSummary } from './agentFlowTurnSummaryTypes';
import type { AgentTraceLineTouch } from './traceLines';

export type { AgentTraceHunk, AgentTraceLineTouch } from './traceLines';

/**
 * What an agent step did to the code, the visual verb of the scene.
 * `delegate`: the agent handed a task to a sub-agent (Claude Code's Agent/Task
 * tool), which then works as a worker of its own. `wait`: the agent stopped
 * for the person's permission (the IDE's ACP permission requests). `mcp`: the
 * agent called a tool of an MCP server (a planet of the scene, mcpServers.ts).
 */
export type AgentStepKind = 'read' | 'write' | 'search' | 'execute' | 'think' | 'fetch' | 'delegate' | 'wait' | 'mcp' | 'other';

export const AGENT_STEP_KINDS: ReadonlyArray<AgentStepKind> = Object.freeze([
    'read', 'write', 'search', 'execute', 'think', 'fetch', 'delegate', 'wait', 'mcp', 'other',
]);

/** The id of the main agent of every session; sub-agents get the id of the step that spawned them. */
export const MAIN_ACTOR_ID = 'main';

/** Where a trace comes from. */
export type AgentTraceSourceKind = 'ide-acp' | 'claude-code' | 'codex' | 'fixture';

export type AgentStepStatus = 'pending' | 'running' | 'done' | 'failed';

/** A file location an event names, as the agent sent it (absolute or relative). */
export interface AgentTraceLocation {
    path: string;
    line?: number;
}

/**
 * One normalized event of an agent session. Producers emit these; the builder
 * folds them into a dataset. `id` identifies a tool step across its updates
 * (an ACP toolCallId, a Claude Code tool_use id, a Codex call_id): a second
 * event with the same id updates the step instead of adding one.
 */
export type AgentTraceEvent =
    | { type: 'turn-start'; at: number; prompt?: string }
    | { type: 'turn-end'; at: number; stopReason?: string }
    | {
        type: 'step';
        at: number;
        id: string;
        kind: AgentStepKind;
        /** The agent's own tool name (Read, Edit, shell, read_file...). */
        tool?: string;
        title?: string;
        status?: AgentStepStatus;
        locations?: AgentTraceLocation[];
        /** The folder the relative paths of the event start from, when it is not the analysed root. */
        cwd?: string;
        /** Files created by this step (a Write to a new path, an "Add File" patch). */
        created?: string[];
        /** Files removed by this step. */
        deleted?: string[];
        /** Files that changed place, [from, to], when the source says so; a shell command says it itself. */
        moved?: Array<[string, string]>;
        /** Lines added/removed when the source knows them (a diff). */
        added?: number;
        removed?: number;
        /** The command of an execute step. */
        command?: string;
        exitCode?: number | null;
        /** What a test run printed of its result, when the exit code is that of another command (`npm test | tail`); `unknown` when it was stopped. */
        printed?: 'pass' | 'fail' | 'unknown';
        /** A failed call that never ran: the person rejected it, or the agent's own checks did. */
        notRun?: boolean;
        /** True for a step a sub-agent ran. */
        subagent?: boolean;
        /** Who ran the step: `main` (default) or a sub-agent's id (the id of its delegate step when known). */
        actor?: string;
        /** A display name for `actor` when no delegate step names it (a sub-agent transcript's description). */
        actorLabel?: string;
        /** A delegate step: the sub-agent it spawns. */
        spawns?: { id: string; label?: string };
        /** The lines it wrote or read, per file, when the source knows them (floors). */
        lines?: AgentTraceLineTouch[];
        /**
         * The files a search printed as matches (a shell `grep`, a Grep tool's
         * text result). Unlike `locations`, a hit only counts when it names a
         * file of the analysed city: a misread line never adds a building.
         */
        hits?: string[];
        /** An `mcp` step: the server and the tool of it the agent called. */
        mcp?: { server: string; tool: string };
    }
    /**
     * The MCP servers the agent has loaded, as the source learns them (a
     * transcript's tool list, the IDE's server configuration). Additive: a
     * server is never unloaded from the scene by a later event.
     */
    | { type: 'mcp-servers'; at: number; servers: string[] }
    | {
        type: 'metric-delta';
        at: number;
        /** When the measured turn ended, if the source knows: the measure can arrive once the next turn is open. */
        turnEndedAt?: number;
        /** Per-file deltas of the turn that just ended, paths as the source names them. */
        files: Array<{ path: string; codeLines?: number; complexity?: number }>;
    };

/** Per-file metrics the builder lays the city out from (the classic data.json). */
export interface AgentFlowFileMetrics {
    /** Path relative to the analysed root, forward slashes. */
    path: string;
    loc: number;
    complexity?: number;
    functions?: number;
    language?: string;
}

/**
 * One function of a file, from the backend's functions mode (the file as it
 * is now). Floors of the agent city are built from these.
 */
export interface AgentFlowFunctionSpan {
    name: string;
    lineStart: number;
    lineEnd: number;
}

/** A file's functions, path relative to the analysed root. */
export interface AgentFlowFileFunctions {
    path: string;
    functions: AgentFlowFunctionSpan[];
}

/**
 * A floor of a building: one function of the file, bottom to top in source
 * order. The building's height is split evenly between the floors standing
 * at the playhead.
 */
export interface AgentFlowFloor {
    name: string;
    /** Span in the file as it is now (1-based, inclusive). */
    lineStart: number;
    lineEnd: number;
    /** Seq of the write step that created the function; -1 when it existed before the session. */
    bornStep: number;
    /**
     * Seq of the write step that removed the function, when the agent deleted
     * it: the floor stands before that step and is gone from it on. Its span
     * is then the point where it was, in the numbering of the file now.
     */
    diedStep?: number;
}

/** The floors one step read or wrote in one file (indexes into `files[file].floors`). */
export interface AgentFlowStepFloors {
    file: number;
    floors: number[];
}

/** Touch counters of one file. */
export interface AgentFlowTouches {
    reads: number;
    writes: number;
    searches: number;
    executes: number;
}

export interface AgentFlowMetricDelta {
    codeLines: number;
    complexity: number;
}

/** A building of the agent city. Layout values are table-local metres, origin at the table centre. */
export interface AgentFlowFile {
    index: number;
    path: string;
    name: string;
    dir: string;
    language?: string;
    loc: number;
    complexity?: number;
    functions?: number;
    /** `functions` when the session began; only when it is another number. */
    baseFunctions?: number;
    /** Footprint centre and size on the table plane, and building height. */
    x: number;
    z: number;
    w: number;
    d: number;
    h: number;
    /** Elevation of the building's base: the top of its folder's plate (metres). */
    baseY: number;
    touches: AgentFlowTouches;
    /** First and last step seq that touched it, -1 when never. */
    firstStep: number;
    lastStep: number;
    /** Turn indexes it was touched in, ascending, unique. */
    turns: number[];
    created: boolean;
    deleted: boolean;
    /** It existed before the session's first step (false: a step of the session created it). */
    existed?: boolean;
    /** The analysis did not cover it: it stands in the strip beside the city. */
    outside?: boolean;
    /** Net metric change the session caused, null when unknown. */
    delta: AgentFlowMetricDelta | null;
    /** Files that import this one (from the dependency graph), -1 when unknown. */
    dependents: number;
    /** One floor per function, bottom to top; absent when the functions are unknown. */
    floors?: AgentFlowFloor[];
}

/** A folder plate of the city ("quarter" in babia-boats); nested plates rise one level each. */
export interface AgentFlowDistrict {
    path: string;
    depth: number;
    x: number;
    z: number;
    w: number;
    d: number;
    /** Bottom of the plate (metres); its top is the next level's `y`. */
    y: number;
}

export interface AgentFlowStep {
    seq: number;
    turn: number;
    at: number;
    kind: AgentStepKind;
    tool: string;
    title: string;
    status: AgentStepStatus;
    /** Indexes into `files`. */
    files: number[];
    line?: number;
    command?: string;
    exitCode?: number | null;
    /** What a test run printed of its result, when the exit code is that of another command (`npm test | tail`); `unknown` when it was stopped. */
    printed?: 'pass' | 'fail' | 'unknown';
    /** A failed call that changed nothing (a rejected edit, a `rm` that found no file): it touches no file. */
    noEffect?: boolean;
    /** A failed call that never ran at all (the person rejected it): it is no test run and checks no edit. */
    notRun?: boolean;
    /** A `wait` step the person answered: how long the answer took, in milliseconds. */
    waitMs?: number;
    subagent?: boolean;
    added?: number;
    removed?: number;
    /** Index into `actors` of the agent that ran it (0: the main agent). */
    actor: number;
    /** A delegate step: index into `actors` of the sub-agent it spawned. */
    spawns?: number;
    /**
     * The floors it read or wrote, per file it names, when the step knows its
     * lines. A file of `files` missing here gets its whole building lit.
     */
    floors?: AgentFlowStepFloors[];
    /**
     * The files this step brought into being / removed (indexes), and the
     * moves among them ([from, to]). Every change to which files exist is
     * here, so the timeline can show the tree as it was at any step.
     */
    created?: number[];
    deleted?: number[];
    moves?: Array<[number, number]>;
    /** An `mcp` step: index into `mcpServers` of the server it called, and the tool's name. */
    mcp?: number;
    mcpTool?: string;
}

/**
 * An MCP server the agent had loaded: a planet above the city. Servers are
 * listed in the order they were first seen, which fixes each one's planet.
 */
export interface AgentFlowMcpServer {
    index: number;
    /** The server's name as the agent spells it (`github`, `plugin_pdf-viewer_pdf`). */
    name: string;
    /** A readable name for the legend. */
    label: string;
    /** The first step seq from which it is loaded; 0 when it was there from the start. */
    since: number;
    /** MCP steps that called it. */
    calls: number;
    /** The tools of it the agent called, in first-call order. */
    tools: string[];
}

/**
 * A worker of the scene: the main agent (always `actors[0]`) or a sub-agent.
 * Steps of different actors may overlap in time: sub-agents work in parallel.
 */
export interface AgentFlowActor {
    index: number;
    id: string;
    label: string;
    kind: 'main' | 'subagent';
    /** The actor that spawned it, null for the main agent. */
    parent: number | null;
    /** The seq of the delegate step that spawned it, null when unknown. */
    spawnStep: number | null;
    /** First and last step seq it ran, -1 when none yet. */
    firstSeq: number;
    lastSeq: number;
    steps: number;
}

export interface AgentFlowTurn {
    index: number;
    prompt: string;
    startedAt: number;
    endedAt: number | null;
    /** The last turn, still open: when the agent last did something. */
    activeAt?: number;
    /** First and last step seq of the turn, -1 when the turn has none. */
    stepStart: number;
    stepEnd: number;
    reads: number;
    writes: number;
    searches: number;
    executes: number;
    filesTouched: number;
    delta: AgentFlowMetricDelta | null;
    stopReason?: string;
    summary?: AgentFlowTurnSummary; // What the turn left behind (#1127, turn-summary.md); absent in older datasets.
}

/** A move of the agent from one file to the next (consecutive touched steps). */
export interface AgentFlowTransition {
    from: number;
    to: number;
    count: number;
}

/** Session-level process metrics (see docs/agent-flow/research.md §4.5). */
export interface AgentFlowSessionMetrics {
    turns: number;
    steps: number;
    footprint: number;
    reads: number;
    writes: number;
    searches: number;
    executes: number;
    failures: number;
    /** reads / writes, null without writes. */
    readWriteRatio: number | null;
    /** Share of read steps that hit a file already read, 0..1. */
    revisitRate: number;
    /** Written files that were never read before their first write. */
    blindWrites: number;
    /** Writes with no execute step after them in the same session. */
    unverifiedEdits: number;
    /** Dependents of written files the agent never touched, -1 when unknown. */
    unreadDependents: number;
    filesCreated: number;
    filesDeleted: number;
    durationMs: number;
    delta: AgentFlowMetricDelta | null;
}

export interface AgentFlowSessionInfo {
    id: string;
    source: AgentTraceSourceKind;
    agent: string;
    label: string;
    startedAt: number;
    updatedAt: number;
    live: boolean;
}

export const AGENT_FLOW_SCHEMA_VERSION = 1;

/** Table size in metres; maxHeight keeps the skyline under a standing viewer's eye line (runtime CITY mirrors it). */
export const AGENT_FLOW_TABLE = Object.freeze({ width: 4.7, depth: 2.35, maxHeight: 0.55, minHeight: 0.04 });

export interface AgentFlowDataset {
    schemaVersion: number;
    revision: number;
    generatedAt: string;
    /** Display name of the analysed root (its folder name, never an absolute path). */
    rootName: string;
    session: AgentFlowSessionInfo;
    /** The workers: `actors[0]` is the main agent. */
    actors: AgentFlowActor[];
    files: AgentFlowFile[];
    districts: AgentFlowDistrict[];
    /** The rise of one folder level (metres); absent in older replays, which tell it by their districts. */
    plateHeight?: number;
    turns: AgentFlowTurn[];
    steps: AgentFlowStep[];
    transitions: AgentFlowTransition[];
    metrics: AgentFlowSessionMetrics;
    /** For each written file, the files that import it (indexes), when a dependency graph exists. */
    blastRadius: Array<{ file: number; dependents: number[] }>;
    /** The MCP servers the agent had loaded (planets); empty when it used none. */
    mcpServers: AgentFlowMcpServer[];
    warnings: string[];
    /** Code Forecast joined to the city (#633, docs/agent-flow/forecast-weather.md); absent without one. */
    forecast?: AgentFlowForecast;
}

/** Code Forecast's sky over one building (forecastModels.ts ForecastWeather). */
export type AgentFlowWeather = 'storm' | 'rain' | 'cloud' | 'clear';

/** One reason of a forecast, as the card prints it ("3 bug-fix commits in the last 3 windows"). */
export interface AgentFlowForecastReason {
    /** The model feature (forecastModels.ts FORECAST_FEATURES id), for a short label. */
    feature?: string;
    label: string;
    value: number;
}

/** The forecast of one building of the city (only files under a cloud are listed). */
export interface AgentFlowForecastFile {
    /** Index into `files`. */
    file: number;
    weather: Exclude<AgentFlowWeather, 'clear'>;
    /** Probabilities of a bug-fix commit / any commit in the next window, 0..1. */
    pFix: number;
    pChange: number;
    rankFix: number;
    rankChange: number;
    recentChanges: number;
    recentFixes: number;
    /** The strongest reasons of the fix risk (storm) or the change risk (rain, cloud). */
    reasons: AgentFlowForecastReason[];
    /** Set when the city's file is a rename (by the agent) of the forecast's path. */
    forecastPath?: string;
}

/** A write step that landed on a storm building: a risky edit. */
export interface AgentFlowRiskyEdit {
    seq: number;
    turn: number;
    file: number;
}

/** What one turn did to the storm buildings: touched (any step), wrote into (indexes). */
export interface AgentFlowForecastTurn {
    turn: number;
    stormFiles: number[];
    riskyFiles: number[];
}

export interface AgentFlowForecast {
    /** `loading`: the forecast is being computed; `unavailable`: none (message says why). */
    status: 'ready' | 'loading' | 'unavailable';
    message?: string;
    /** The forecast dataset's revision and time (ms). */
    revision: number;
    generatedAt: number;
    files: AgentFlowForecastFile[];
    /** Storm buildings in the city. */
    storms: number;
    riskyEdits: AgentFlowRiskyEdit[];
    turns: AgentFlowForecastTurn[];
}

/** What a running agent has stopped for until the person acts: a permission, an answer, or it does not say. */
export type AgentWaiting = 'permission' | 'answer' | 'person';

/** The room entity that points the scene at the current dataset. */
export interface AgentFlowEntity {
    entityKind: 'agent-flow';
    entityId: 'main';
    status: 'idle' | 'loading' | 'ready' | 'error';
    revision: number;
    datasetUrl: string | null;
    sourceId: string | null;
    live: boolean;
    waiting?: AgentWaiting | null; // #1130: the open session has stopped for the person: the table warns.
    message?: string;
    sourcesRevision?: number; // Bumped when the session list changes (a chat started or deleted): the picker asks again.
    replay?: { turns: number; at: number }; // #1148: play the last turns again, asked at `at` (epoch ms); each page answers once, while recent.
}

/** One entry of the source picker. */
export interface AgentTraceSourceSummary {
    id: string;
    kind: AgentTraceSourceKind;
    agent: string;
    label: string;
    updatedAt: number;
    live: boolean;
}
