/**
 * The codebook of the Agent Flow process metrics (#1129): every column of
 * steps.csv, turns.csv and session.json with its unit and meaning. The test
 * checks that each column the serializers write is documented here.
 */
import { AGENT_STEP_KINDS } from './agentFlowModels';

export interface AgentFlowCodebookEntry {
    readonly column: string;
    readonly unit: string;
    readonly meaning: string;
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
    { column: 'duration_ms', unit: 'ms', meaning: 'From the step start to the same actor\'s next step in the turn, or to the end of the turn for its last step. Empty while the turn is still open. It includes the agent\'s thinking before the next step, so it is the time the step held the actor, not the tool\'s run time. A permission wait ends when the person answers; the rest goes to the same actor\'s step before it, which is the one that asked unless several tools ran at once.' },
    { column: 'files', unit: 'paths', meaning: 'Files of the step, relative to the analysed folder, separated by ";". Files outside the folder are never listed.' },
    { column: 'file_count', unit: 'count', meaning: 'Number of files in files.' },
    { column: 'lines_added, lines_removed', unit: 'lines', meaning: 'Lines a write step added and removed, when the source states its diff; empty otherwise.' },
    { column: 'exit_code', unit: 'number', meaning: 'Exit code of a shell step when the source reports it.' },
    { column: 'is_test', unit: '0/1', meaning: '1 when a step ran a test command, 0 when the person rejected it (npm test, npm run test:*, pytest, go test, cargo test, jest, vitest, mocha, node --test, make test...).' },
    { column: 'test_result', unit: 'category', meaning: 'For a test step: pass (exit code 0, or done without a code), fail (non-zero exit code or failed), unknown; empty while running or for other steps. After a pipe or a ; the exit code is that of another command (npm test | tail), and a failed a && b does not say which one failed: then the result is read from the summary the test runner printed, and it is unknown without one.' },
    { column: 'mcp_server, mcp_tool', unit: 'text', meaning: 'For an mcp step: the MCP server and the tool of it the agent called.' },
    { column: 'command', unit: 'text', meaning: 'Only in an export made with commands included: the command text of an execute step. Off by default.' },
];

const TURN_CODEBOOK: AgentFlowCodebookEntry[] = [
    { column: 'turn', unit: 'index', meaning: '1-based turn.' },
    { column: 'start_ms', unit: 'ms', meaning: 'From the start of the session to the start of the turn (the prompt).' },
    { column: 'duration_ms', unit: 'ms', meaning: 'From the prompt to the end of the turn; empty while the turn is open. In a session that is over (live false), a turn that nobody closed ends when its last step began, went on or ended.' },
    { column: 'stop_reason', unit: 'text', meaning: 'Why the agent stopped, as the source reports it (end_turn, cancelled...).' },
    { column: 'steps', unit: 'count', meaning: 'Steps of the turn, every actor included.' },
    { column: AGENT_STEP_KINDS.map((kind) => `steps_${kind}`).join(', '), unit: 'count', meaning: 'Steps of the turn per kind (see kind in steps.csv).' },
    { column: 'files_touched', unit: 'count', meaning: 'Distinct files the turn read, wrote, searched or ran.' },
    { column: 'files_written', unit: 'count', meaning: 'Distinct files the turn wrote, created, moved or deleted.' },
    { column: 'failures', unit: 'count', meaning: 'Steps with status failed (a tool error, a failing command, a refused permission).' },
    { column: 'permission_waits', unit: 'count', meaning: 'Times the agent stopped for the person\'s permission (wait steps).' },
    { column: 'permission_wait_ms', unit: 'ms', meaning: 'Sum of the wait steps\' duration_ms: from each request to the person\'s answer.' },
    { column: 'time_to_first_write_ms', unit: 'ms', meaning: 'From the prompt to the turn\'s first write step; empty without writes. Time spent understanding before acting.' },
    { column: 'test_runs, tests_passed, tests_failed', unit: 'count', meaning: 'Test commands run in the turn and their results (see is_test).' },
    { column: 'subagents_spawned', unit: 'count', meaning: 'Delegate steps: sub-agents the turn started.' },
    { column: 'mcp_calls', unit: 'count', meaning: 'Calls to MCP server tools.' },
    { column: 'idle_ms, idle_gaps', unit: 'ms, count', meaning: 'Pauses: gaps between consecutive step starts of the turn (any actor, the prompt and the turn end included) longer than the idle threshold (session.json, default 30 s), summed in full, and how many there were. The time until a permission is answered is counted in permission_wait_ms instead.' },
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
    { column: 'filesCreated, filesDeleted', unit: 'count', meaning: 'Files the session created, and files it removed or moved away. A file written with a shell redirection (cat > a.ts) counts as written, not created: the command does not say that it is new.' },
    { column: 'durationMs', unit: 'ms', meaning: 'From the first prompt (or step, the earlier) to the last step or turn end.' },
    { column: 'activeMs', unit: 'ms', meaning: 'Sum of the turns\' durations: the agent at work.' },
    { column: 'betweenTurnsMs', unit: 'ms', meaning: 'Sum of the time from one turn\'s end to the next prompt: the person reading, testing or writing.' },
    { column: 'timeToFirstWriteMs', unit: 'ms', meaning: 'From the start of the session to its first write step; null without writes.' },
    { column: 'idleMs, idleGaps, idleThresholdMs', unit: 'ms, count, ms', meaning: 'The turns\' idle time and gaps summed (see idle_ms in turns.csv) and the threshold used.' },
    { column: 'permissionWaits, permissionWaitMs', unit: 'count, ms', meaning: 'Permission waits of all turns and their total time.' },
    { column: 'testRuns, testsPassed, testsFailed', unit: 'count', meaning: 'Test commands and their results over the session. The runs that neither passed nor failed have no known result.' },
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

