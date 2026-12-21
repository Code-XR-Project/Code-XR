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

export type AgentFlowTestResult = 'pass' | 'fail' | null;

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
    testResult: AgentFlowTestResult;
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

export interface AgentFlowCodebookEntry {
    readonly column: string;
    readonly unit: string;
    readonly meaning: string;
}

export interface AgentFlowReport {
    format: typeof AGENT_FLOW_REPORT_FORMAT;
    formatVersion: number;
    options: { idleThresholdMs: number; includeCommands: boolean };
    session: AgentFlowReportSession;
    turns: AgentFlowReportTurn[];
    steps: AgentFlowReportStep[];
}

// ---- Test commands ----------------------------------------------------------

const TEST_COMMAND_PATTERNS: ReadonlyArray<RegExp> = [
    /(^|[\s;&|(])(npm|pnpm|yarn|bun)\s+(run\s+|run-script\s+)?(test|t)(\b|:)/,
    /(^|[\s;&|(/])(jest|vitest|mocha|ava|tap|karma|pytest|py\.test|phpunit|rspec|ctest|tox|nox)(\s|$|;|&|\|)/,
    /(^|[\s;&|(])python[0-9.]*\s+-m\s+(pytest|unittest)\b/,
    /(^|[\s;&|(])(go|cargo|dotnet|mvn|mix|swift|deno|bun|zig)\s+test\b/,
    /(^|[\s;&|(/])gradlew?\s+(\S+\s+)*(test|check)\b/,
    /(^|[\s;&|(])node\s+(\S+\s+)*--test\b/,
    /(^|[\s;&|(])make\s+(test|check)\b/,
    /(^|[\s;&|(])(npx|pnpx|bunx)\s+(jest|vitest|mocha|playwright\s+test)\b/,
];

/** True when a shell command runs a test suite (npm test, pytest, go test, cargo test...). */
export function isTestCommand(command: string | undefined | null): boolean {
    if (!command) { return false; }
    const text = command.trim();
    return TEST_COMMAND_PATTERNS.some((pattern) => pattern.test(text));
}

function testResultOf(step: AgentFlowStep): AgentFlowTestResult {
    if (typeof step.exitCode === 'number') { return step.exitCode === 0 ? 'pass' : 'fail'; }
    if (step.status === 'failed') { return 'fail'; }
    return step.status === 'done' ? 'pass' : null;
}

/** The command a step ran: its own field, or an execute step's title (the IDE's ACP chats). */
function commandOf(step: AgentFlowStep): string | undefined {
    return step.command ?? (step.kind === 'execute' ? step.title : undefined);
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
    return durations;
}

function stepsOfTurn(dataset: AgentFlowDataset, turn: AgentFlowTurn): AgentFlowStep[] {
    return dataset.steps.filter((step) => step.turn === turn.index);
}

/**
 * Pauses in a turn: gaps between consecutive step starts (any actor), from
 * the turn's start to its end, longer than the threshold. A gap that starts
 * at a permission wait is the person's time and counted there instead.
 */
function turnIdle(turn: AgentFlowTurn, steps: AgentFlowStep[], thresholdMs: number): { idleMs: number; idleGaps: number } {
    const marks: Array<{ at: number; wait: boolean }> = [{ at: turn.startedAt, wait: false }];
    for (const step of [...steps].sort((a, b) => a.at - b.at || a.seq - b.seq)) { marks.push({ at: step.at, wait: step.kind === 'wait' }); }
    if (turn.endedAt !== null) { marks.push({ at: turn.endedAt, wait: false }); }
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
    return dataset.actors[step.actor]?.kind ?? (step.actor === 0 ? 'main' : 'subagent');
}

function stepFiles(dataset: AgentFlowDataset, step: AgentFlowStep): string[] {
    return step.files.map((index) => dataset.files[index]?.path).filter((path): path is string => typeof path === 'string');
}

function mcpServerOf(dataset: AgentFlowDataset, step: AgentFlowStep): string | null {
    return step.mcp !== undefined ? dataset.mcpServers[step.mcp]?.name ?? null : null;
}

function reportStep(dataset: AgentFlowDataset, step: AgentFlowStep, index: number, t0: number, durationMs: number | null): AgentFlowReportStep {
    const isTest = step.kind === 'execute' && isTestCommand(commandOf(step));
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
        testResult: isTest ? testResultOf(step) : null,
        mcpServer: mcpServerOf(dataset, step),
        mcpTool: step.mcpTool ?? null,
    };
}

function reportSteps(dataset: AgentFlowDataset, t0: number, durations: Array<number | null>, includeCommands: boolean): AgentFlowReportStep[] {
    return dataset.steps.map((step, index) => {
        const row = reportStep(dataset, step, index, t0, durations[index] ?? null);
        if (includeCommands) { row.command = step.kind === 'execute' ? commandOf(step) ?? null : null; }
        return row;
    });
}

function reportTurn(dataset: AgentFlowDataset, turn: AgentFlowTurn, rows: AgentFlowReportStep[], t0: number, thresholdMs: number): AgentFlowReportTurn {
    const steps = stepsOfTurn(dataset, turn);
    const own = rows.filter((row) => row.turn === turn.index + 1);
    const stepsByKind = emptyKindCounts();
    for (const step of steps) { stepsByKind[step.kind] += 1; }
    const written = new Set<number>();
    for (const step of steps) { if (step.kind === 'write') { step.files.forEach((file) => written.add(file)); } }
    const waits = own.filter((row) => row.kind === 'wait');
    const firstWrite = steps.find((step) => step.kind === 'write');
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
    const firstWrite = dataset.steps.find((step) => step.kind === 'write');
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
        subagents: dataset.actors.filter((actor) => actor.kind === 'subagent').length,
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
        mcpServersLoaded: dataset.mcpServers.length,
        mcpServersCalled: dataset.mcpServers.filter((server) => server.calls > 0).length,
        deltaCodeLines: m.delta?.codeLines ?? null,
        deltaComplexity: m.delta?.complexity ?? null,
    };
}

/** The process metrics of one Agent Flow dataset (see the module comment for what is left out). */
export function buildAgentFlowReport(dataset: AgentFlowDataset, options: AgentFlowReportOptions = {}): AgentFlowReport {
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

const KIND_COLUMNS = AGENT_STEP_KINDS.map((kind) => `steps_${kind}`);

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

const STEP_CODEBOOK: AgentFlowCodebookEntry[] = [
    { column: 'session_key', unit: 'text', meaning: 'Short hash (FNV-1a) of the agent session id: the same session gives the same key in every export. Joins the three tables.' },
    { column: 'step', unit: 'index', meaning: '1-based position of the step in the session, in start order.' },
    { column: 'turn', unit: 'index', meaning: '1-based turn (one prompt of the person and the agent\'s work on it).' },
    { column: 'actor', unit: 'index', meaning: '0 the main agent; 1, 2... the sub-agents in the order they appeared.' },
    { column: 'actor_kind', unit: 'category', meaning: 'main or subagent.' },
    { column: 'kind', unit: 'category', meaning: 'What the step did: read, write, search, execute, think, fetch, delegate (spawned a sub-agent), wait (stopped for the person\'s permission), mcp (called an MCP server tool), other. Shell commands are classified by what they do (cat is a read, rg a search).' },
    { column: 'tool', unit: 'text', meaning: 'The agent\'s own tool name (Read, Edit, Bash, shell...).' },
    { column: 'status', unit: 'category', meaning: 'done, failed, running or pending (the last two only while a live session is open).' },
    { column: 'start_ms', unit: 'ms', meaning: 'From the start of the session (its first turn or step) to the start of the step.' },
    { column: 'duration_ms', unit: 'ms', meaning: 'From the step start to the same actor\'s next step in the turn, or to the end of the turn for its last step. Empty while the turn is still open. It includes the agent\'s thinking before the next step, so it is the time the step held the actor, not the tool\'s run time.' },
    { column: 'files', unit: 'paths', meaning: 'Files of the step, relative to the analysed folder, separated by ";". Files outside the folder are never listed.' },
    { column: 'file_count', unit: 'count', meaning: 'Number of files in files.' },
    { column: 'lines_added, lines_removed', unit: 'lines', meaning: 'Lines a write step added and removed, when the source states its diff; empty otherwise.' },
    { column: 'exit_code', unit: 'number', meaning: 'Exit code of a shell step when the source reports it.' },
    { column: 'is_test', unit: '0/1', meaning: '1 when an execute step ran a test command (npm test, npm run test:*, pytest, go test, cargo test, jest, vitest, mocha, node --test, make test...).' },
    { column: 'test_result', unit: 'category', meaning: 'For a test step: pass (exit code 0, or done without a code), fail (non-zero exit code or failed); empty while running or for other steps.' },
    { column: 'mcp_server, mcp_tool', unit: 'text', meaning: 'For an mcp step: the MCP server and the tool of it the agent called.' },
    { column: 'command', unit: 'text', meaning: 'Only in an export made with commands included: the command text of an execute step. Off by default.' },
];

const TURN_CODEBOOK: AgentFlowCodebookEntry[] = [
    { column: 'turn', unit: 'index', meaning: '1-based turn.' },
    { column: 'start_ms', unit: 'ms', meaning: 'From the start of the session to the start of the turn (the prompt).' },
    { column: 'duration_ms', unit: 'ms', meaning: 'From the prompt to the end of the turn; empty while the turn is open.' },
    { column: 'stop_reason', unit: 'text', meaning: 'Why the agent stopped, as the source reports it (end_turn, cancelled...).' },
    { column: 'steps', unit: 'count', meaning: 'Steps of the turn, every actor included.' },
    { column: KIND_COLUMNS.join(', '), unit: 'count', meaning: 'Steps of the turn per kind (see kind in steps.csv).' },
    { column: 'files_touched', unit: 'count', meaning: 'Distinct files the turn read, wrote, searched or ran.' },
    { column: 'files_written', unit: 'count', meaning: 'Distinct files the turn wrote, created, moved or deleted.' },
    { column: 'failures', unit: 'count', meaning: 'Steps with status failed (a tool error, a failing command, a refused permission).' },
    { column: 'permission_waits', unit: 'count', meaning: 'Times the agent stopped for the person\'s permission (wait steps).' },
    { column: 'permission_wait_ms', unit: 'ms', meaning: 'Sum of the wait steps\' duration_ms: the time the agent waited for the person.' },
    { column: 'time_to_first_write_ms', unit: 'ms', meaning: 'From the prompt to the turn\'s first write step; empty without writes. Time spent understanding before acting.' },
    { column: 'test_runs, tests_passed, tests_failed', unit: 'count', meaning: 'Test commands run in the turn and their results (see is_test).' },
    { column: 'subagents_spawned', unit: 'count', meaning: 'Delegate steps: sub-agents the turn started.' },
    { column: 'mcp_calls', unit: 'count', meaning: 'Calls to MCP server tools.' },
    { column: 'idle_ms, idle_gaps', unit: 'ms, count', meaning: 'Pauses: gaps between consecutive step starts of the turn (any actor, the prompt and the turn end included) longer than the idle threshold (session.json, default 30 s), summed in full, and how many there were. A gap that starts at a permission wait is counted in permission_wait_ms instead.' },
    { column: 'delta_code_lines, delta_complexity', unit: 'lines, complexity', meaning: 'Change of code lines and cyclomatic complexity the turn caused, as Code-XR measured it (or from the diff line counts when there was no re-analysis); empty when unknown.' },
];

const SESSION_CODEBOOK: AgentFlowCodebookEntry[] = [
    { column: 'sessionKey, source, agent, rootName, live', unit: 'text', meaning: 'Session key (see session_key), source kind (ide-acp, claude-code, codex), agent name, the analysed folder\'s name, and whether the session was still live when exported.' },
    { column: 'turns, steps, subagents', unit: 'count', meaning: 'Turns, steps and sub-agents of the session.' },
    { column: 'footprint', unit: 'count', meaning: 'Distinct files the agent touched (read, wrote, searched or ran).' },
    { column: 'reads, writes, searches, executes', unit: 'count', meaning: 'Steps of each touching kind.' },
    { column: 'failures', unit: 'count', meaning: 'Failed steps.' },
    { column: 'readWriteRatio', unit: 'ratio', meaning: 'reads / writes; null without writes. "Investigate before acting".' },
    { column: 'revisitRate', unit: '0-1', meaning: 'Share of read steps that read a file already read: a disorientation signal.' },
    { column: 'blindWrites', unit: 'count', meaning: 'Existing files written before the agent ever read them.' },
    { column: 'unverifiedEdits', unit: 'count', meaning: 'Write steps with no execute step (test, build, run) after them in the session.' },
    { column: 'unreadDependents', unit: 'count', meaning: 'Files that import a written file and that the agent never read nor wrote; -1 without a dependency graph.' },
    { column: 'filesCreated, filesDeleted', unit: 'count', meaning: 'Files the session created and deleted.' },
    { column: 'durationMs', unit: 'ms', meaning: 'From the first step (or turn) to the last step or turn end.' },
    { column: 'activeMs', unit: 'ms', meaning: 'Sum of the turns\' durations: the agent at work.' },
    { column: 'betweenTurnsMs', unit: 'ms', meaning: 'Sum of the time from one turn\'s end to the next prompt: the person reading, testing or writing.' },
    { column: 'timeToFirstWriteMs', unit: 'ms', meaning: 'From the start of the session to its first write step; null without writes.' },
    { column: 'idleMs, idleGaps, idleThresholdMs', unit: 'ms, count, ms', meaning: 'The turns\' idle time and gaps summed (see idle_ms in turns.csv) and the threshold used.' },
    { column: 'permissionWaits, permissionWaitMs', unit: 'count, ms', meaning: 'Permission waits of all turns and their total time.' },
    { column: 'testRuns, testsPassed, testsFailed', unit: 'count', meaning: 'Test commands and their results over the session.' },
    { column: 'mcpCalls, mcpServersLoaded, mcpServersCalled', unit: 'count', meaning: 'MCP tool calls, MCP servers the agent had loaded, and how many of them it called.' },
    { column: 'deltaCodeLines, deltaComplexity', unit: 'lines, complexity', meaning: 'Net change of code lines and complexity over the session; null when unknown.' },
];

export const AGENT_FLOW_CODEBOOK = Object.freeze({ steps: STEP_CODEBOOK, turns: TURN_CODEBOOK, session: SESSION_CODEBOOK });

function codebookTable(title: string, entries: readonly AgentFlowCodebookEntry[]): string[] {
    return [`## ${title}`, '', '| Column | Unit | Meaning |', '|---|---|---|', ...entries.map((entry) => `| ${entry.column} | ${entry.unit} | ${entry.meaning} |`), ''];
}

/** codebook.md: every column of the three tables. */
export function agentFlowCodebookMarkdown(): string {
    return [
        '# Agent Flow process metrics: codebook',
        '',
        'Columns of the Code-XR Agent Flow metrics export (docs/agent-flow/process-metrics.md). Times are milliseconds since the session started; no time of day, prompt text, step title or absolute path is exported.',
        '',
        ...codebookTable('steps.csv', STEP_CODEBOOK),
        ...codebookTable('turns.csv', TURN_CODEBOOK),
        ...codebookTable('session.json', SESSION_CODEBOOK),
    ].join('\n');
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
