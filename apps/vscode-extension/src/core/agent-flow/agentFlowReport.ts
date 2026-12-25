/**
 * Agent Flow process metrics for the TFM user study (#1129, docs/agent-flow/process-metrics.md):
 * one dataset of the scene turned into three tables a researcher can load in
 * R, Python or a spreadsheet: one row per step, one row per turn and one
 * record for the session, with a codebook that defines every column.
 *
 * Privacy, the same rules as the experiment mode (packages/experiment-mode):
 * no prompt text (not even its length: transcripts cut prompts), no step
 * titles, no sub-agent descriptions, no session label (it is often the first
 * prompt), no absolute paths (the dataset's paths are already relative to the
 * analysed folder), no time of day (times are milliseconds since the session
 * started) and no command text unless `includeCommands` is set: a command is
 * only reported by its classified kind and, for a test run, its result.
 *
 * Pure and vscode-free: the IDE imports it through `@codexr/core/agent-flow/agentFlowReport`.
 */
import {
    AGENT_STEP_KINDS,
    type AgentFlowDataset,
    type AgentFlowStep,
    type AgentFlowTurn,
    type AgentStepKind,
    type AgentStepStatus,
} from './agentFlowModels';
import { agentFlowCodebookMarkdown } from './agentFlowReportCodebook';
import { isTestCommand, isTestStep, stepCommand } from './testCommands';
import { testResultOf } from './testOutput';

export { AGENT_FLOW_CODEBOOK, agentFlowCodebookMarkdown, type AgentFlowCodebookEntry } from './agentFlowReportCodebook';
export { isTestCommand };

export const AGENT_FLOW_REPORT_FORMAT = 'codexr-agent-flow-report';
export const AGENT_FLOW_REPORT_VERSION = 1;
/** A pause longer than this between two steps of a turn counts as idle time. */
export const DEFAULT_IDLE_THRESHOLD_MS = 30_000;

export interface AgentFlowReportOptions {
    /** Gaps between consecutive step starts above this count as idle (ms, default 30 s). */
    idleThresholdMs?: number;
    /** Keeps the command text of execute steps (off by default: commands can name people, hosts or secrets). */
    includeCommands?: boolean;
}

/** `unknown`: the exit code is that of another command (`npm test | tail`) and the output does not say it. */
export type AgentFlowReportTestResult = 'pass' | 'fail' | 'unknown' | null;

export interface AgentFlowReportStep {
    /** 1-based position in the session. */
    step: number;
    /** 1-based turn. */
    turn: number;
    /** 0: the main agent; 1.. the sub-agents in the order they appeared. */
    actor: number;
    actorKind: 'main' | 'subagent';
    kind: AgentStepKind;
    tool: string;
    status: AgentStepStatus;
    /** Milliseconds from the session start to the step start. */
    startMs: number;
    /** Until the same actor's next step in the turn, or the turn's end; null while unknown (a live turn). */
    durationMs: number | null;
    /** Files of the step, relative to the analysed folder. */
    files: string[];
    linesAdded: number | null;
    linesRemoved: number | null;
    exitCode: number | null;
    /** True when an execute step ran a test command. */
    isTest: boolean;
    testResult: AgentFlowReportTestResult;
    mcpServer: string | null;
    mcpTool: string | null;
    /** Only with `includeCommands`. */
    command?: string | null;
}

export interface AgentFlowReportTurn {
    turn: number;
    startMs: number;
    durationMs: number | null;
    stopReason: string | null;
    steps: number;
    /** Steps per kind, one key per AGENT_STEP_KINDS entry. */
    stepsByKind: Record<AgentStepKind, number>;
    filesTouched: number;
    filesWritten: number;
    failures: number;
    permissionWaits: number;
    permissionWaitMs: number;
    /** From the turn start to its first write step; null without writes. */
    timeToFirstWriteMs: number | null;
    testRuns: number;
    testsPassed: number;
    testsFailed: number;
    subagentsSpawned: number;
    mcpCalls: number;
    idleMs: number;
    idleGaps: number;
    deltaCodeLines: number | null;
    deltaComplexity: number | null;
}

export interface AgentFlowReportSession {
    /** A short hash of the session id: joins exports of the same session without naming its file. */
    sessionKey: string;
    source: string;
    agent: string;
    /** The analysed folder's name (never its path). */
    rootName: string;
    live: boolean;
    turns: number;
    steps: number;
    subagents: number;
    footprint: number;
    reads: number;
    writes: number;
    searches: number;
    executes: number;
    failures: number;
    readWriteRatio: number | null;
    revisitRate: number;
    blindWrites: number;
    unverifiedEdits: number;
    unreadDependents: number;
    filesCreated: number;
    filesDeleted: number;
    durationMs: number;
    /** Sum of the turns' durations (the agent at work). */
    activeMs: number;
    /** Time between one turn's end and the next one's start (the person's time). */
    betweenTurnsMs: number;
    timeToFirstWriteMs: number | null;
    idleMs: number;
    idleGaps: number;
    idleThresholdMs: number;
    permissionWaits: number;
    permissionWaitMs: number;
    testRuns: number;
    testsPassed: number;
    testsFailed: number;
    mcpCalls: number;
    mcpServersLoaded: number;
    mcpServersCalled: number;
    deltaCodeLines: number | null;
    deltaComplexity: number | null;
}

export interface AgentFlowReport {
    format: typeof AGENT_FLOW_REPORT_FORMAT;
    formatVersion: number;
    options: { idleThresholdMs: number; includeCommands: boolean };
    session: AgentFlowReportSession;
    turns: AgentFlowReportTurn[];
    steps: AgentFlowReportStep[];
}

// ---- Helpers ----------------------------------------------------------------

/** FNV-1a, 32 bits, as 8 hex digits. */
export function shortHash(text: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

function emptyKindCounts(): Record<AgentStepKind, number> {
    const counts = {} as Record<AgentStepKind, number>;
    for (const kind of AGENT_STEP_KINDS) { counts[kind] = 0; }
    return counts;
}

function sessionStart(dataset: AgentFlowDataset): number {
    const candidates = [dataset.turns[0]?.startedAt, dataset.steps[0]?.at].filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    return candidates.length > 0 ? Math.min(...candidates) : dataset.session.startedAt;
}

/**
 * A permission wait lasts until the person answers; what is left until the
 * next step is time of the tool that asked, the step before it.
 */
function splitAnsweredWaits(steps: AgentFlowStep[], durations: Array<number | null>): void {
    const askedBy = new Map<string, number>();
    steps.forEach((step, index) => {
        const key = `${step.turn}:${step.actor}`;
        const held = durations[index];
        if (step.kind !== 'wait') { askedBy.set(key, index); return; }
        if (step.waitMs === undefined || held === null || held <= step.waitMs) { return; }
        durations[index] = step.waitMs;
        const asker = askedBy.get(key);
        if (asker !== undefined) { durations[asker] = (durations[asker] ?? 0) + held - step.waitMs; }
    });
}

/** Each step's duration: until the same actor's next step in the turn, or the turn's end. */
function stepDurations(dataset: AgentFlowDataset): Array<number | null> {
    const durations: Array<number | null> = dataset.steps.map(() => null);
    const lastOfActor = new Map<string, number>();
    dataset.steps.forEach((step, index) => {
        const key = `${step.turn}:${step.actor}`;
        const previous = lastOfActor.get(key);
        if (previous !== undefined) { durations[previous] = Math.max(0, step.at - dataset.steps[previous].at); }
        lastOfActor.set(key, index);
    });
    for (const index of lastOfActor.values()) {
        const step = dataset.steps[index];
        const endedAt = dataset.turns[step.turn]?.endedAt;
        if (typeof endedAt === 'number') { durations[index] = Math.max(0, endedAt - step.at); }
    }
    splitAnsweredWaits(dataset.steps, durations);
    return durations;
}

function stepsOfTurn(dataset: AgentFlowDataset, turn: AgentFlowTurn): AgentFlowStep[] {
    return dataset.steps.filter((step) => step.turn === turn.index);
}

/** The moments of a turn a pause is measured between, in order. What a sub-agent does after the turn ended is outside it. */
function turnMarks(turn: AgentFlowTurn, steps: AgentFlowStep[]): Array<{ at: number; wait: boolean }> {
    const end = turn.endedAt ?? Infinity;
    const marks = [{ at: turn.startedAt, wait: false }];
    for (const step of steps) {
        marks.push({ at: step.at, wait: step.kind === 'wait' });
        if (step.waitMs !== undefined) { marks.push({ at: step.at + step.waitMs, wait: false }); }
    }
    const inside = marks.filter((mark) => mark.at <= end).sort((a, b) => a.at - b.at);
    return turn.endedAt === null ? inside : [...inside, { at: turn.endedAt, wait: false }];
}

/**
 * Pauses in a turn: gaps between consecutive step starts (any actor), from
 * the turn's start to its end, longer than the threshold. A gap that starts
 * at a permission wait is the person's time and counted there instead.
 */
function turnIdle(turn: AgentFlowTurn, steps: AgentFlowStep[], thresholdMs: number): { idleMs: number; idleGaps: number } {
    const marks = turnMarks(turn, steps);
    let idleMs = 0;
    let idleGaps = 0;
    for (let i = 1; i < marks.length; i += 1) {
        const gap = marks[i].at - marks[i - 1].at;
        if (gap > thresholdMs && !marks[i - 1].wait) {
            idleMs += gap;
            idleGaps += 1;
        }
    }
    return { idleMs, idleGaps };
}

// ---- The report -------------------------------------------------------------

function actorKindOf(dataset: AgentFlowDataset, step: AgentFlowStep): 'main' | 'subagent' {
    return dataset.actors?.[step.actor]?.kind ?? (step.actor === 0 ? 'main' : 'subagent');
}

function endedResult(step: AgentFlowStep): AgentFlowReportTestResult {
    const result = testResultOf(step);
    return result === 'none' ? null : result;
}

function stepFiles(dataset: AgentFlowDataset, step: AgentFlowStep): string[] {
    return step.files.map((index) => dataset.files[index]?.path).filter((path): path is string => typeof path === 'string');
}

function mcpServerOf(dataset: AgentFlowDataset, step: AgentFlowStep): string | null {
    return step.mcp !== undefined ? dataset.mcpServers?.[step.mcp]?.name ?? null : null;
}

function reportStep(dataset: AgentFlowDataset, step: AgentFlowStep, index: number, t0: number, durationMs: number | null): AgentFlowReportStep {
    const isTest = isTestStep(step);
    return {
        step: index + 1,
        turn: step.turn + 1,
        actor: step.actor,
        actorKind: actorKindOf(dataset, step),
        kind: step.kind,
        tool: step.tool,
        status: step.status,
        startMs: Math.max(0, step.at - t0),
        durationMs,
        files: stepFiles(dataset, step),
        linesAdded: step.added ?? null,
        linesRemoved: step.removed ?? null,
        exitCode: typeof step.exitCode === 'number' ? step.exitCode : null,
        isTest,
        testResult: isTest ? endedResult(step) : null,
        mcpServer: mcpServerOf(dataset, step),
        mcpTool: step.mcpTool ?? null,
    };
}

function reportSteps(dataset: AgentFlowDataset, t0: number, durations: Array<number | null>, includeCommands: boolean): AgentFlowReportStep[] {
    return dataset.steps.map((step, index) => {
        const row = reportStep(dataset, step, index, t0, durations[index] ?? null);
        if (includeCommands) { row.command = step.kind === 'execute' ? stepCommand(step) ?? null : null; }
        return row;
    });
}

/** A write that changed something (a rejected one did not). */
function isEdit(step: AgentFlowStep): boolean {
    return step.kind === 'write' && !step.noEffect;
}

function reportTurn(dataset: AgentFlowDataset, turn: AgentFlowTurn, rows: AgentFlowReportStep[], t0: number, thresholdMs: number): AgentFlowReportTurn {
    const steps = stepsOfTurn(dataset, turn);
    const own = rows.filter((row) => row.turn === turn.index + 1);
    const stepsByKind = emptyKindCounts();
    for (const step of steps) { stepsByKind[step.kind] += 1; }
    const written = new Set<number>();
    for (const step of steps) { if (isEdit(step)) { step.files.forEach((file) => written.add(file)); } }
    const waits = own.filter((row) => row.kind === 'wait');
    const firstWrite = steps.find(isEdit);
    const tests = own.filter((row) => row.isTest);
    return {
        turn: turn.index + 1,
        startMs: Math.max(0, turn.startedAt - t0),
        durationMs: turn.endedAt !== null ? Math.max(0, turn.endedAt - turn.startedAt) : null,
        stopReason: turn.stopReason ?? null,
        steps: steps.length,
        stepsByKind,
        filesTouched: turn.filesTouched,
        filesWritten: written.size,
        failures: steps.filter((step) => step.status === 'failed').length,
        permissionWaits: waits.length,
        permissionWaitMs: waits.reduce((sum, row) => sum + (row.durationMs ?? 0), 0),
        timeToFirstWriteMs: firstWrite ? Math.max(0, firstWrite.at - turn.startedAt) : null,
        testRuns: tests.length,
        testsPassed: tests.filter((row) => row.testResult === 'pass').length,
        testsFailed: tests.filter((row) => row.testResult === 'fail').length,
        subagentsSpawned: stepsByKind.delegate,
        mcpCalls: stepsByKind.mcp,
        ...turnIdle(turn, steps, thresholdMs),
        deltaCodeLines: turn.delta?.codeLines ?? null,
        deltaComplexity: turn.delta?.complexity ?? null,
    };
}

function sum(rows: AgentFlowReportTurn[], pick: (row: AgentFlowReportTurn) => number): number {
    return rows.reduce((total, row) => total + pick(row), 0);
}

function reportSession(dataset: AgentFlowDataset, turns: AgentFlowReportTurn[], rows: AgentFlowReportStep[], t0: number, thresholdMs: number): AgentFlowReportSession {
    const m = dataset.metrics;
    const firstWrite = dataset.steps.find(isEdit);
    let betweenTurnsMs = 0;
    for (let i = 1; i < dataset.turns.length; i += 1) {
        const previousEnd = dataset.turns[i - 1].endedAt;
        if (previousEnd !== null) { betweenTurnsMs += Math.max(0, dataset.turns[i].startedAt - previousEnd); }
    }
    const tests = rows.filter((row) => row.isTest);
    return {
        sessionKey: shortHash(dataset.session.id),
        source: dataset.session.source,
        agent: dataset.session.agent,
        rootName: dataset.rootName,
        live: dataset.session.live,
        turns: m.turns,
        steps: m.steps,
        subagents: (dataset.actors ?? []).filter((actor) => actor.kind === 'subagent').length,
        footprint: m.footprint,
        reads: m.reads,
        writes: m.writes,
        searches: m.searches,
        executes: m.executes,
        failures: m.failures,
        readWriteRatio: m.readWriteRatio,
        revisitRate: m.revisitRate,
        blindWrites: m.blindWrites,
        unverifiedEdits: m.unverifiedEdits,
        unreadDependents: m.unreadDependents,
        filesCreated: m.filesCreated,
        filesDeleted: m.filesDeleted,
        durationMs: m.durationMs,
        activeMs: sum(turns, (row) => row.durationMs ?? 0),
        betweenTurnsMs,
        timeToFirstWriteMs: firstWrite ? Math.max(0, firstWrite.at - t0) : null,
        idleMs: sum(turns, (row) => row.idleMs),
        idleGaps: sum(turns, (row) => row.idleGaps),
        idleThresholdMs: thresholdMs,
        permissionWaits: sum(turns, (row) => row.permissionWaits),
        permissionWaitMs: sum(turns, (row) => row.permissionWaitMs),
        testRuns: tests.length,
        testsPassed: tests.filter((row) => row.testResult === 'pass').length,
        testsFailed: tests.filter((row) => row.testResult === 'fail').length,
        mcpCalls: rows.filter((row) => row.kind === 'mcp').length,
        mcpServersLoaded: dataset.mcpServers?.length ?? 0,
        mcpServersCalled: (dataset.mcpServers ?? []).filter((server) => server.calls > 0).length,
        deltaCodeLines: m.delta?.codeLines ?? null,
        deltaComplexity: m.delta?.complexity ?? null,
    };
}

/** In a session that is over, a turn nobody closed (the terminal was) ended at the last thing the agent did. */
function withEndedTurns(dataset: AgentFlowDataset): AgentFlowDataset {
    if (dataset.session.live) { return dataset; }
    return { ...dataset, turns: dataset.turns.map((turn) => ({ ...turn, endedAt: turn.endedAt ?? turn.activeAt ?? null })) };
}

/** The process metrics of one Agent Flow dataset (see the module comment for what is left out). */
export function buildAgentFlowReport(source: AgentFlowDataset, options: AgentFlowReportOptions = {}): AgentFlowReport {
    const dataset = withEndedTurns(source);
    const idleThresholdMs = options.idleThresholdMs !== undefined && Number.isFinite(options.idleThresholdMs) && options.idleThresholdMs >= 0
        ? options.idleThresholdMs
        : DEFAULT_IDLE_THRESHOLD_MS;
    const includeCommands = options.includeCommands === true;
    const t0 = sessionStart(dataset);
    const steps = reportSteps(dataset, t0, stepDurations(dataset), includeCommands);
    const turns = dataset.turns.map((turn) => reportTurn(dataset, turn, steps, t0, idleThresholdMs));
    return {
        format: AGENT_FLOW_REPORT_FORMAT,
        formatVersion: AGENT_FLOW_REPORT_VERSION,
        options: { idleThresholdMs, includeCommands },
        session: reportSession(dataset, turns, steps, t0, idleThresholdMs),
        turns,
        steps,
    };
}

// ---- Serializers ------------------------------------------------------------

/** A CSV cell: quoted when needed, and a text a spreadsheet would run as a formula prefixed with `'` (as the experiment export). */
export function csvCell(value: unknown): string {
    if (value === null || value === undefined) { return ''; }
    if (typeof value === 'boolean') { return value ? '1' : '0'; }
    if (typeof value === 'number') { return Number.isFinite(value) ? String(value) : ''; }
    let text = typeof value === 'string' ? value : JSON.stringify(value);
    if (/^[=+\-@\t\r]/.test(text)) { text = `'${text}`; }
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csv(header: readonly string[], rows: ReadonlyArray<readonly unknown[]>): string {
    return `${[header.join(','), ...rows.map((row) => row.map(csvCell).join(','))].join('\n')}\n`;
}

export const KIND_COLUMNS: readonly string[] = AGENT_STEP_KINDS.map((kind) => `steps_${kind}`);

export const STEP_COLUMNS: readonly string[] = Object.freeze([
    'session_key', 'step', 'turn', 'actor', 'actor_kind', 'kind', 'tool', 'status', 'start_ms', 'duration_ms', 'files', 'file_count',
    'lines_added', 'lines_removed', 'exit_code', 'is_test', 'test_result', 'mcp_server', 'mcp_tool',
]);

export const TURN_COLUMNS: readonly string[] = Object.freeze([
    'session_key', 'turn', 'start_ms', 'duration_ms', 'stop_reason', 'steps', ...KIND_COLUMNS, 'files_touched', 'files_written', 'failures',
    'permission_waits', 'permission_wait_ms', 'time_to_first_write_ms', 'test_runs', 'tests_passed', 'tests_failed', 'subagents_spawned',
    'mcp_calls', 'idle_ms', 'idle_gaps', 'delta_code_lines', 'delta_complexity',
]);

/** steps.csv: one row per step; `files` joins the step's relative paths with `;`. */
export function stepsCsv(report: AgentFlowReport): string {
    const header = report.options.includeCommands ? [...STEP_COLUMNS, 'command'] : STEP_COLUMNS;
    return csv(header, report.steps.map((row) => {
        const cells: unknown[] = [
            report.session.sessionKey, row.step, row.turn, row.actor, row.actorKind, row.kind, row.tool, row.status, row.startMs, row.durationMs,
            row.files.join(';'), row.files.length, row.linesAdded, row.linesRemoved, row.exitCode, row.isTest, row.testResult, row.mcpServer, row.mcpTool,
        ];
        if (report.options.includeCommands) { cells.push(row.command ?? null); }
        return cells;
    }));
}

/** turns.csv: one row per turn. */
export function turnsCsv(report: AgentFlowReport): string {
    return csv(TURN_COLUMNS, report.turns.map((row) => [
        report.session.sessionKey, row.turn, row.startMs, row.durationMs, row.stopReason, row.steps, ...AGENT_STEP_KINDS.map((kind) => row.stepsByKind[kind]),
        row.filesTouched, row.filesWritten, row.failures, row.permissionWaits, row.permissionWaitMs, row.timeToFirstWriteMs, row.testRuns,
        row.testsPassed, row.testsFailed, row.subagentsSpawned, row.mcpCalls, row.idleMs, row.idleGaps, row.deltaCodeLines, row.deltaComplexity,
    ]));
}

/** session.json: the session record and the options it was computed with. */
export function sessionJson(report: AgentFlowReport): string {
    return `${JSON.stringify({ format: report.format, formatVersion: report.formatVersion, options: report.options, session: report.session }, null, 2)}\n`;
}

/** The whole report (the three tables) as one JSON document. */
export function reportJson(report: AgentFlowReport): string {
    return `${JSON.stringify(report, null, 2)}\n`;
}

export type AgentFlowReportFileName = 'agent-flow-report.json' | 'session.json' | 'steps.csv' | 'turns.csv' | 'codebook.md';

/** Every file of the export, by name. */
export function agentFlowReportFiles(report: AgentFlowReport): Record<AgentFlowReportFileName, string> {
    return {
        'agent-flow-report.json': reportJson(report),
        'session.json': sessionJson(report),
        'steps.csv': stepsCsv(report),
        'turns.csv': turnsCsv(report),
        'codebook.md': agentFlowCodebookMarkdown(),
    };
}
