/**
 * Phase 1 of the Agent Flow builder: folds the trace events, in time order,
 * into steps, turns and actors (the main agent, then each sub-agent as it
 * first appears), plus the per-turn metric deltas a host measured.
 */
import {
    MAIN_ACTOR_ID,
    type AgentFlowActor,
    type AgentFlowMcpServer,
    type AgentFlowMetricDelta,
    type AgentFlowStep,
    type AgentFlowTurn,
    type AgentTraceEvent,
    type AgentTraceLineTouch,
} from './agentFlowModels';
import { placeOutside, relativeToRoot, titleRelativeToRoot } from './agentFlowPaths';
import { mcpServerKey, mcpServerLabel } from './mcpServers';
import { OUTSIDE } from './agentFlowTree';
import { failedWithoutEffect } from './shellCommandClassifier';
import { treeOpsOf } from './shellCommandEffects';
import type { LineOp, TreeOp } from './shellFileEffects';

export interface MutableStep extends AgentFlowStep {
    paths: string[];
    createdPaths: string[];
    deletedPaths: string[];
    /** What it moved, [from, to]. */
    movedPaths: Array<[string, string]>;
    /** What its command does to files and folders, in order (agentFlowTree.ts). */
    tree: LineOp[] | null;
    /** The lines it wrote or read, paths relative to the root (feeds the floors). */
    lineTouches: AgentTraceLineTouch[];
    /** Search hits, root-relative; the builder keeps those that are files of the city. */
    hitPaths: string[];
    /** An MCP step's server and tool, as the event named them. */
    mcpRef?: { server: string; tool: string };
}

type StepEvent = Extract<AgentTraceEvent, { type: 'step' }>;

export interface FoldedTrace {
    steps: MutableStep[];
    turns: AgentFlowTurn[];
    actors: AgentFlowActor[];
    turnDeltas: Map<number, Map<string, AgentFlowMetricDelta>>;
    /** Locations left out because they lie outside the analysed root. */
    outside: number;
    /** The MCP servers the agent had loaded, in first-seen order. */
    mcpServers: AgentFlowMcpServer[];
}

interface FoldState extends FoldedTrace {
    /** The names of the analysed root: as given, and as the disk names it. */
    roots: readonly string[];
    mcpByKey: Map<string, AgentFlowMcpServer>;
    stepById: Map<string, MutableStep>;
    /** When a step last began, went on or ended. */
    activeAt: number;
    actorById: Map<string, AgentFlowActor>;
}

/** Root-relative path of what an event names, by either name of the root; null outside it. */
function pathInRoot(state: FoldState, candidate: string, cwd?: string): string | null {
    for (const root of state.roots) {
        const rel = relativeToRoot(root, candidate, cwd);
        if (rel !== null) { return rel; }
    }
    return null;
}

function titleInRoot(state: FoldState, title: string): string {
    return state.roots.reduce((text, root) => titleRelativeToRoot(root, text), title);
}

function openTurn(state: FoldState, at: number, prompt: string): AgentFlowTurn {
    const turn: AgentFlowTurn = {
        index: state.turns.length, prompt, startedAt: at, endedAt: null, stepStart: -1, stepEnd: -1,
        reads: 0, writes: 0, searches: 0, executes: 0, filesTouched: 0, delta: null,
    };
    state.turns.push(turn);
    return turn;
}

function currentTurn(state: FoldState, at: number, background: boolean): AgentFlowTurn {
    const last = state.turns[state.turns.length - 1];
    // A sub-agent left working in the background goes on after the turn ended: it is not a new turn.
    return last && (last.endedAt === null || background) ? last : openTurn(state, at, '');
}

function resolvePaths(state: FoldState, cwd: string | undefined, locations: ReadonlyArray<{ path: string }> | undefined): string[] {
    const out: string[] = [];
    for (const location of locations ?? []) {
        const rel = pathInRoot(state, location.path, cwd);
        if (rel === null) { state.outside += 1; continue; }
        if (!out.includes(rel)) { out.push(rel); }
    }
    return out;
}

/** Where a word of a command is: from the root ('' is the root itself), or a path outside of it, which is told apart. */
function placeOf(state: FoldState, path: string, cwd: string | undefined, orAbove: boolean): string {
    const inRoot = path === '' ? '' : pathInRoot(state, path, cwd);
    if (inRoot !== null) { return inRoot; }
    const places = state.roots.map((root) => placeOutside(root, path, cwd));
    if (places.some((place) => place.path === '' || orAbove && place.holdsRoot)) { return ''; }
    return OUTSIDE + places[0].path;
}

const GIT_OPS = new Set<TreeOp['op']>(['restore', 'stage', 'unstage']);

/** What the command does to the tree, its paths seen from the root. */
function resolveTree(state: FoldState, event: StepEvent): LineOp[] | null {
    const ops = event.kind === 'wait' ? null : treeOpsOf(event.command);
    // `git restore .` above the root brings back what is in it.
    const place = (path: string, orAbove = false): string => placeOf(state, path, event.cwd, orAbove);
    return ops?.map((op): LineOp => ('to' in op ? { ...op, path: place(op.path), to: place(op.to) } : { ...op, path: place(op.path, GIT_OPS.has(op.op)) })) ?? null;
}

function resolveMoves(state: FoldState, event: StepEvent): Array<[string, string]> {
    return (event.moved ?? []).map((pair) => pair.map((path) => pathInRoot(state, path, event.cwd)))
        .filter((pair): pair is [string, string] => pair.every((path) => path !== null));
}

/** Search hits as root-relative paths; a hit outside the root is not a miss worth a warning. */
function resolveHits(state: FoldState, cwd: string | undefined, hits: readonly string[] | undefined): string[] {
    const out: string[] = [];
    for (const hit of hits ?? []) {
        const rel = pathInRoot(state, hit, cwd);
        if (rel !== null && !out.includes(rel)) { out.push(rel); }
    }
    return out;
}

/** Line touches with root-relative paths; those outside the root are dropped. */
function resolveLineTouches(state: FoldState, cwd: string | undefined, touches: ReadonlyArray<AgentTraceLineTouch> | undefined): AgentTraceLineTouch[] {
    const out: AgentTraceLineTouch[] = [];
    for (const touch of touches ?? []) {
        const rel = pathInRoot(state, touch.path, cwd);
        if (rel !== null) { out.push({ ...touch, path: rel }); }
    }
    return out;
}

function asLocations(paths: string[] | undefined): Array<{ path: string }> | undefined {
    return paths?.map((path) => ({ path }));
}

function actorFor(state: FoldState, id: string | undefined, label?: string): AgentFlowActor {
    const key = id || MAIN_ACTOR_ID;
    let actor = state.actorById.get(key);
    if (!actor) {
        actor = {
            index: state.actors.length, id: key, label: label || `Sub-agent ${state.actors.length}`, kind: 'subagent',
            parent: 0, spawnStep: null, firstSeq: -1, lastSeq: -1, steps: 0,
        };
        state.actors.push(actor);
        state.actorById.set(key, actor);
    } else if (label && actor.kind === 'subagent' && /^Sub-agent \d+$/.test(actor.label)) {
        actor.label = label;
    }
    return actor;
}

/** Ties the sub-agent a delegate step spawns to that step; returns its index. */
function linkSpawn(state: FoldState, spawns: { id: string; label?: string }, parent: number, seq: number): number {
    const spawned = actorFor(state, spawns.id, spawns.label);
    spawned.parent = parent;
    spawned.spawnStep = seq;
    return spawned.index;
}

function foldTurnStart(state: FoldState, at: number, prompt: string | undefined): void {
    const last = state.turns[state.turns.length - 1];
    if (last && last.endedAt === null) { last.endedAt = at; }
    openTurn(state, at, prompt ?? '');
}

function foldTurnEnd(state: FoldState, at: number, stopReason: string | undefined): void {
    const last = state.turns[state.turns.length - 1];
    if (last && last.endedAt === null) {
        last.endedAt = at;
        if (stopReason) { last.stopReason = stopReason; }
    }
}

type MetricDeltaEvent = Extract<AgentTraceEvent, { type: 'metric-delta' }>;

/** The turn a measure is of: the one that ended when it says, else the last one. */
function measuredTurn(state: FoldState, event: MetricDeltaEvent): number {
    const ended = event.turnEndedAt === undefined ? undefined : state.turns.filter((turn) => turn.endedAt === event.turnEndedAt).pop();
    return (ended ?? state.turns[state.turns.length - 1])?.index ?? 0;
}

function foldMetricDelta(state: FoldState, event: MetricDeltaEvent): void {
    const target = measuredTurn(state, event);
    const map = state.turnDeltas.get(target) ?? new Map<string, AgentFlowMetricDelta>();
    for (const file of event.files) {
        const rel = pathInRoot(state, file.path);
        if (!rel) { continue; }
        map.set(rel, { codeLines: file.codeLines ?? 0, complexity: file.complexity ?? 0 });
    }
    state.turnDeltas.set(target, map);
}

/**
 * The server a name stands for, added (loaded from step `since` on) when it
 * is new. Two spellings of one server (`plugin:a:b`, `plugin_a_b`) share it.
 */
function mcpServerFor(state: FoldState, name: string, since: number): AgentFlowMcpServer {
    const key = mcpServerKey(name);
    let server = state.mcpByKey.get(key);
    if (!server) {
        server = { index: state.mcpServers.length, name, label: mcpServerLabel(name), since, calls: 0, tools: [] };
        state.mcpServers.push(server);
        state.mcpByKey.set(key, server);
    }
    return server;
}

function foldMcpServers(state: FoldState, servers: readonly string[]): void {
    for (const name of servers) {
        if (typeof name === 'string' && name.trim()) { mcpServerFor(state, name.trim(), state.steps.length); }
    }
}

/** Ties an MCP step to its server (loading the server at this step if nothing listed it before). */
function noteMcpCall(state: FoldState, step: MutableStep, ref: { server: string; tool: string }): void {
    const server = mcpServerFor(state, ref.server, step.seq);
    step.mcpRef = ref;
    step.mcp = server.index;
    step.mcpTool = ref.tool;
    server.calls += 1;
    if (!server.tools.includes(ref.tool)) { server.tools.push(ref.tool); }
}

/** The first event naming an MCP tool makes its step an `mcp` step of that server. */
function applyStepMcp(state: FoldState, step: MutableStep, event: StepEvent): void {
    if (!event.mcp || step.mcpRef !== undefined) { return; }
    step.kind = 'mcp';
    noteMcpCall(state, step, event.mcp);
}

function appendUnique(target: string[], values: string[]): void {
    for (const value of values) {
        if (!target.includes(value)) { target.push(value); }
    }
}

/** An update can be the first to say what the call does: a card opened as `other` that turns out to be an edit. */
function applyStepKind(step: MutableStep, event: StepEvent): void {
    const vague = step.kind === 'other' || step.kind === 'execute';
    if ((vague && event.kind !== 'other' && event.kind !== 'execute') || event.kind === 'delegate') { step.kind = event.kind; }
}

/** A second event with the same id updates the step instead of adding one. */
function updateStep(state: FoldState, existing: MutableStep, event: StepEvent): void {
    applyStepKind(existing, event);
    if (event.title) { existing.title = titleInRoot(state, event.title); }
    applyOutcome(existing, event);
    // An update that only now names its files (search hits, a diff) adds them.
    appendUnique(existing.paths, resolvePaths(state, event.cwd, event.locations));
    appendUnique(existing.createdPaths, resolvePaths(state, event.cwd, asLocations(event.created)));
    appendUnique(existing.deletedPaths, resolvePaths(state, event.cwd, asLocations(event.deleted)));
    existing.tree = resolveTree(state, event) ?? existing.tree;
    existing.movedPaths.push(...resolveMoves(state, event));
    appendUnique(existing.hitPaths, resolveHits(state, event.cwd, event.hits));
    // A result that states the lines (a patch, a read window) replaces what the call guessed.
    const touches = resolveLineTouches(state, event.cwd, event.lines);
    if (touches.length > 0) {
        const named = new Set(touches.map((touch) => touch.path));
        existing.lineTouches = [...existing.lineTouches.filter((touch) => !named.has(touch.path)), ...touches];
    }
    // A later event may be the first to say a call was an MCP tool (Codex's mcp_tool_call_begin).
    applyStepMcp(state, existing, event);
    if (event.spawns && existing.spawns === undefined) {
        existing.spawns = linkSpawn(state, event.spawns, existing.actor, existing.seq);
    }
}

/** The person answered a permission request: the wait ends there, whatever the agent does next. */
function noteAnswer(existing: MutableStep, event: StepEvent): void {
    const answered = event.status === 'done' || event.status === 'failed';
    if (existing.kind === 'wait' && answered && existing.waitMs === undefined) { existing.waitMs = Math.max(0, event.at - existing.at); }
}

/** How the call is going: what an update says of it wins. */
function applyOutcome(existing: MutableStep, event: StepEvent): void {
    noteAnswer(existing, event);
    if (event.status) { existing.status = event.status; }
    if (event.exitCode !== undefined) { existing.exitCode = event.exitCode; }
    if (event.printed) { existing.printed = event.printed; }
    if (event.command) { existing.command = event.command; }
    if (event.notRun) { existing.notRun = true; }
    if (event.added !== undefined) { existing.added = event.added; }
    if (event.removed !== undefined) { existing.removed = event.removed; }
}

/** The optional fields of a new step, copied only when the event carries them. */
function applyStepExtras(step: MutableStep, event: StepEvent, actor: AgentFlowActor): void {
    const line = event.locations?.find((loc) => loc.line !== undefined)?.line;
    if (line !== undefined) { step.line = line; }
    if (event.command) { step.command = event.command; }
    if (event.exitCode !== undefined) { step.exitCode = event.exitCode; }
    if (event.printed) { step.printed = event.printed; }
    if (event.notRun) { step.notRun = true; }
    if (event.subagent || actor.index > 0) { step.subagent = true; }
}

function addStep(state: FoldState, event: StepEvent): void {
    const actor = actorFor(state, event.actor, event.actorLabel);
    const turn = currentTurn(state, event.at, actor.index > 0);
    const step: MutableStep = {
        actor: actor.index,
        seq: state.steps.length,
        turn: turn.index,
        at: event.at,
        kind: event.kind,
        tool: event.tool ?? event.kind,
        title: event.title ? titleInRoot(state, event.title) : (event.tool ?? event.kind),
        status: event.status ?? 'running',
        files: [],
        paths: resolvePaths(state, event.cwd, event.locations),
        createdPaths: resolvePaths(state, event.cwd, asLocations(event.created)),
        deletedPaths: resolvePaths(state, event.cwd, asLocations(event.deleted)),
        movedPaths: resolveMoves(state, event),
        tree: resolveTree(state, event),
        lineTouches: resolveLineTouches(state, event.cwd, event.lines),
        hitPaths: resolveHits(state, event.cwd, event.hits),
    };
    applyStepExtras(step, event, actor);
    if (event.spawns) { step.spawns = linkSpawn(state, event.spawns, actor.index, step.seq); }
    applyStepMcp(state, step, event);
    if (actor.firstSeq < 0) { actor.firstSeq = step.seq; }
    actor.lastSeq = step.seq;
    actor.steps += 1;
    if (event.added !== undefined) { step.added = event.added; }
    if (event.removed !== undefined) { step.removed = event.removed; }
    state.steps.push(step);
    state.stepById.set(event.id, step);
    if (turn.stepStart < 0) { turn.stepStart = step.seq; }
    turn.stepEnd = step.seq;
}

function foldEvent(state: FoldState, event: AgentTraceEvent): void {
    switch (event.type) {
        case 'turn-start': foldTurnStart(state, event.at, event.prompt); return;
        case 'turn-end': foldTurnEnd(state, event.at, event.stopReason); return;
        case 'metric-delta': foldMetricDelta(state, event); return;
        case 'mcp-servers': foldMcpServers(state, event.servers); return;
        default: break;
    }
    const existing = state.stepById.get(event.id);
    state.activeAt = event.at;
    if (existing) {
        updateStep(state, existing, event);
    } else {
        addStep(state, event);
    }
}

/**
 * A step says what it will do when it starts; once it failed without doing it
 * (a rejected edit, a file that is not there), what it said is taken back: no
 * file created, deleted, written or read. A shell line that got part of its
 * work done keeps it.
 */
function dropEffectsOfFailures(steps: MutableStep[]): void {
    for (const step of steps) {
        if ((step.status !== 'failed' && !step.notRun) || !['read', 'write', 'search', 'execute'].includes(step.kind)) { continue; }
        if (step.command && !step.notRun && !failedWithoutEffect(step.command)) { continue; }
        step.noEffect = true;
        step.createdPaths = [];
        step.deletedPaths = [];
        step.lineTouches = [];
        delete step.added;
        delete step.removed;
    }
}

export function foldTraceEvents(roots: readonly string[], agentLabel: string, events: ReadonlyArray<AgentTraceEvent>): FoldedTrace {
    const main: AgentFlowActor = {
        index: 0, id: MAIN_ACTOR_ID, label: agentLabel || 'Agent', kind: 'main',
        parent: null, spawnStep: null, firstSeq: -1, lastSeq: -1, steps: 0,
    };
    const state: FoldState = {
        roots,
        steps: [],
        turns: [],
        actors: [main],
        turnDeltas: new Map(),
        outside: 0,
        mcpServers: [],
        mcpByKey: new Map(),
        activeAt: 0,
        stepById: new Map(),
        actorById: new Map([[MAIN_ACTOR_ID, main]]),
    };
    // Sub-agents are read from files of their own and land out of order: fold
    // in time order (stable, so events of one moment keep their source order).
    const ordered = events
        .map((event, order) => ({ event, order }))
        .sort((a, b) => a.event.at - b.event.at || a.order - b.order)
        .map((entry) => entry.event);
    for (const event of ordered) { foldEvent(state, event); }
    dropEffectsOfFailures(state.steps);
    const last = state.turns[state.turns.length - 1];
    if (last?.endedAt === null) { last.activeAt = Math.max(last.startedAt, state.activeAt); }
    return state;
}
