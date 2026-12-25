/**
 * Agent Client Protocol chats (the Code-XR IDE's agents: Claude Code, Codex,
 * Gemini, local models) as agent trace events. The IDE already reduces every
 * ACP `session/update` to its own session events; this maps the structural
 * subset Agent Flow needs, so the IDE side stays a thin adapter and the rules
 * (what an ACP tool kind means on the table) live once, next to the dataset.
 *
 * The input types are structural on purpose: core cannot import the IDE.
 */
import type { AgentStepKind, AgentStepStatus, AgentTraceEvent, AgentTraceLineTouch, AgentTraceLocation } from './agentFlowModels';
import { statusInBackground } from './backgroundCommands';
import { changedLineCounts } from './stepLines';
import { touchFromCreatedContent } from './lineTouches';
import { classifyShellCommand, foundNothing, searchHitsFromOutput, searchHitsFromText } from './shellCommandClassifier';
import { printedResult } from './testOutput';
import { parseMcpToolName } from './mcpServers';
import { commandLineOf } from './shellWords';
import { parseRecord } from '../common/jsonRecord';

export type AcpToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'switch_mode' | 'other';
export type AcpToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export type AcpToolContent =
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'diff'; readonly path: string; readonly oldText: string | null; readonly newText: string }
    | { readonly type: 'terminal'; readonly terminalId: string; readonly output?: string; readonly exitCode?: number | null };

/** The IDE session events Agent Flow reads (a subset of `SessionEvent`). */
export type AcpSessionEventLike =
    | { readonly type: 'user'; readonly text: string; readonly at?: string }
    | {
        readonly type: 'tool';
        readonly id: string;
        readonly title?: string;
        readonly toolKind?: AcpToolKind;
        readonly status?: AcpToolStatus;
        readonly locations?: readonly { readonly path: string; readonly line?: number }[];
        readonly content?: readonly AcpToolContent[];
        readonly rawInput?: string;
        /** The agent's own tool name (Claude Code's `_meta.claudeCode.toolName`: `Agent`, `Task`, `Read`...). */
        readonly toolName?: string;
        /** The Agent/Task call a sub-agent's tool belongs to (Claude Code's `_meta.claudeCode.parentToolUseId`). */
        readonly parentToolUseId?: string;
    }
    | { readonly type: 'terminal-output'; readonly terminalId: string; readonly output?: string; readonly exitCode?: number | null }
    /** The agent asks the person before a tool runs; resolved by `permission-resolved`. */
    | { readonly type: 'permission'; readonly id: string; readonly toolCallId?: string; readonly title: string }
    | { readonly type: 'permission-resolved'; readonly id: string; readonly outcome: string }
    | { readonly type: 'turn-end'; readonly id?: string; readonly stopReason?: string; readonly at?: string }
    /** The MCP servers the chat's agent was started with (the host's own configuration). */
    | { readonly type: 'mcp-servers'; readonly servers: readonly string[] }
    | {
        readonly type: 'metric-delta';
        /** The `turn-end` it measures: the re-analysis can finish once the next prompt is sent. */
        readonly turnId?: string;
        readonly delta: {
            readonly files: readonly {
                readonly path: string;
                readonly changes: readonly { readonly metric: string; readonly before: number | null; readonly after: number | null }[];
            }[];
        };
    }
    | { readonly type: string };

export function acpKindToStep(kind: AcpToolKind | undefined): AgentStepKind {
    switch (kind) {
        case 'read': return 'read';
        case 'edit': case 'delete': case 'move': return 'write';
        case 'search': return 'search';
        case 'execute': return 'execute';
        case 'think': case 'switch_mode': return 'think';
        case 'fetch': return 'fetch';
        default: return 'other';
    }
}

function acpStatus(status: AcpToolStatus | undefined): AgentStepStatus | undefined {
    switch (status) {
        case 'pending': return 'pending';
        case 'in_progress': return 'running';
        case 'completed': return 'done';
        case 'failed': return 'failed';
        default: return undefined;
    }
}

/** What a shell tool runs, and the folder it runs in when it names one. */
interface RawCommand {
    line: string;
    cwd?: string;
}

function parseRawCommand(rawInput: string | undefined): RawCommand | undefined {
    if (!rawInput) { return undefined; }
    const parsed = parseRecord(rawInput);
    const command = parsed?.command ?? parsed?.cmd;
    const line = Array.isArray(command) ? commandLineOf(command.map(String)) : command;
    if (typeof line !== 'string') { return undefined; }
    const cwd = parsed?.cwd ?? parsed?.workdir;
    return typeof cwd === 'string' && cwd ? { line, cwd } : { line };
}

const DELTA_CODE_LINES = new Set(['codeLines', 'code lines', 'loc']);
const DELTA_COMPLEXITY = new Set(['cyclomaticComplexityNumber', 'complexity', 'maxComplexity']);

function change(changes: readonly { metric: string; before: number | null; after: number | null }[], names: Set<string>): number | undefined {
    const hit = changes.find((entry) => names.has(entry.metric));
    if (!hit) { return undefined; }
    return (hit.after ?? 0) - (hit.before ?? 0);
}

type StepEvent = Extract<AgentTraceEvent, { type: 'step' }>;

/** Claude Code's tools that launch a sub-agent. */
const DELEGATE_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task']);

/** The name a delegate step gives its sub-agent: the task's description, else its type, else the card title. */
function spawnLabel(rawInput: string | undefined, title: string | undefined): string | undefined {
    if (rawInput) {
        try {
            const parsed = JSON.parse(rawInput) as Record<string, unknown>;
            for (const key of ['description', 'subagent_type']) {
                const value = parsed[key];
                if (typeof value === 'string' && value.trim()) { return value.trim(); }
            }
        } catch {
            // A capped or partial input: fall back to the title.
        }
    }
    return title?.trim() ? title.trim() : undefined;
}
type AcpEventOf<T extends string> = Extract<AcpSessionEventLike, { type: T }>;

function metricDeltaEvent(event: AcpEventOf<'metric-delta'>, at: number, turnEndedAt: number | undefined): AgentTraceEvent {
    return {
        type: 'metric-delta',
        at,
        ...(turnEndedAt === undefined ? {} : { turnEndedAt }),
        files: event.delta.files.map((file) => ({
            path: file.path,
            codeLines: change(file.changes, DELTA_CODE_LINES),
            complexity: change(file.changes, DELTA_COMPLEXITY),
        })),
    };
}

function wasRejected(outcome: string): boolean {
    return /reject|deny|cancel/i.test(outcome);
}

function permissionResolvedEvent(done: AcpEventOf<'permission-resolved'>, at: number): AgentTraceEvent {
    const rejected = wasRejected(done.outcome);
    return { type: 'step', at, id: `permission:${done.id}`, kind: 'wait', status: rejected ? 'failed' : 'done' };
}

/** What a tool's content says: the files a diff names or creates, its line counts. */
interface ToolContentSummary {
    kind: AgentStepKind;
    created: string[];
    lines: AgentTraceLineTouch[];
    added?: number;
    removed?: number;
}

/** The optional fields of a tool step, set only when known (in this order). */
interface ToolStepFields {
    status?: AgentStepStatus;
    title?: string;
    tool?: string;
    locations: AgentTraceLocation[];
    created: string[];
    deleted: string[];
    added?: number;
    removed?: number;
    command?: string;
}

/**
 * The lines a read or write tool names (the function floors): a created
 * file's whole content, else the line its location points at.
 */
function withLineTouches(step: StepEvent, locations: AgentTraceLocation[], created: AgentTraceLineTouch[]): StepEvent {
    if (step.kind !== 'read' && step.kind !== 'write') { return step; }
    const touches = [...created];
    for (const loc of locations) {
        if (loc.line && loc.line > 0 && !touches.some((touch) => touch.path === loc.path)) {
            touches.push({ path: loc.path, start: loc.line, end: loc.line });
        }
    }
    if (touches.length > 0) { step.lines = touches; }
    return step;
}

/** A terminal command read as the step it really was (a read, a search, a change to the tree). */
function applyShellCommand({ line, cwd }: { line: string; cwd?: string }, locations: AgentTraceLocation[], created: string[], deleted: string[]): AgentStepKind {
    const classified = classifyShellCommand(line, cwd);
    for (const path of classified.paths) { locations.push({ path }); }
    created.push(...(classified.created ?? []));
    deleted.push(...(classified.deleted ?? []));
    return classified.kind;
}

/** What a tool printed. */
function textOf(item: AcpToolContent): string {
    return (item.type === 'text' ? item.text : item.type === 'terminal' ? item.output : undefined) ?? '';
}

/**
 * The files a search printed (#457, #323). A shell search (`grep -rn`, `rg`,
 * `find`) is read with its command line, which says how its output names
 * files; Claude Code's Grep tool answers with text (`Found N files` and a
 * path per line, or `path:line:text`). Output arrives as text (Claude Code
 * fences a command's console output) or as a terminal.
 */
function searchHitsOf(content: readonly AcpToolContent[] | undefined, command: string | undefined): string[] {
    const hits: string[] = [];
    for (const item of content ?? []) {
        const text = textOf(item);
        if (!text) { continue; }
        const found = command ? searchHitsFromOutput(command, text.replace(/^```[^\n]*\n?|\n?```\s*$/g, '')) : searchHitsFromText(text);
        for (const hit of found) { if (!hits.includes(hit)) { hits.push(hit); } }
    }
    return hits;
}

/** The files a search printed, or the result of the tests. */
function saidByOutput(kind: AgentStepKind, content: readonly AcpToolContent[], command: string | undefined): Pick<StepEvent, 'hits' | 'printed'> {
    const hits = kind === 'search' ? searchHitsOf(content, command) : [];
    return { ...(hits.length > 0 ? { hits } : {}), ...printedResult(command, content.map(textOf).join('\n')) };
}

/** A created diff's lines (every line new), when it has any. */
function createdTouch(path: string, newText: string, into: AgentTraceLineTouch[]): void {
    const touch = touchFromCreatedContent(path, newText);
    if (touch) { into.push(touch); }
}

/** What one diff creates and how many lines it changes, added to the tool's summary. */
function readDiff(diff: { path: string; oldText: string | null; newText: string }, summary: ToolContentSummary): void {
    if (diff.oldText === null) {
        summary.created.push(diff.path);
        createdTouch(diff.path, diff.newText, summary.lines);
    }
    const changed = changedLineCounts(diff.oldText ?? '', diff.newText);
    summary.added = (summary.added ?? 0) + changed.added;
    summary.removed = (summary.removed ?? 0) + changed.removed;
    if (summary.kind === 'other') { summary.kind = 'write'; }
}

function toolStep(id: string, kind: AgentStepKind, at: number, fields: ToolStepFields): StepEvent {
    const step: StepEvent = { type: 'step', at, id, kind };
    if (fields.status) { step.status = fields.status; }
    if (fields.title) { step.title = fields.title; }
    if (fields.tool) { step.tool = fields.tool; }
    if (fields.locations.length > 0) { step.locations = fields.locations; }
    if (fields.created.length > 0) { step.created = fields.created; }
    if (fields.deleted.length > 0) { step.deleted = fields.deleted; }
    if (fields.added !== undefined) { step.added = fields.added; }
    if (fields.removed !== undefined) { step.removed = fields.removed; }
    if (fields.command) { step.command = fields.command; }
    return step;
}

/**
 * Stateful mapper for one chat: remembers each tool's kind so an update that
 * omits it keeps the step's verb, and which terminal belongs to which tool.
 */
export class AcpSessionEventMapper {
    private readonly kinds = new Map<string, AgentStepKind>();
    private readonly terminals = new Map<string, string>();
    /** Where each tool works, so a permission asked for it waits at the same building. */
    private readonly locations = new Map<string, AgentTraceLocation[]>();
    /** Claude Code's tool name per tool, kept from the call for updates that omit it. */
    private readonly toolNames = new Map<string, string>();
    /** The sub-agent (its Agent/Task call id) each tool ran in. */
    private readonly owners = new Map<string, string>();
    /** The command line of each shell tool, kept for the update that brings its output. */
    private readonly commands = new Map<string, RawCommand>();
    /** How each terminal ended, and the command each tool ran in one: a stored chat says it in the tool, a live one apart (sometimes first). */
    private readonly terminalExits = new Map<string, number>();
    private readonly exits = new Map<string, number>();
    /** Tools that answered while their command goes on. */
    private readonly inBackground = new Set<string>();
    /** The tool each open permission request is for, and the tools the person rejected. */
    private readonly askedFor = new Map<string, string>();
    private readonly rejected = new Set<string>();
    /** When each turn ended, by the id of its `turn-end`. */
    private readonly turnEnds = new Map<string, number>();
    private turnOpen = false;

    public map(event: AcpSessionEventLike, at: number): AgentTraceEvent[] {
        switch (event.type) {
            case 'user': return this.user(event as AcpEventOf<'user'>, at);
            case 'tool': return [this.tool(event as AcpEventOf<'tool'>, at)];
            case 'terminal-output': return this.terminalOutput(event as AcpEventOf<'terminal-output'>, at);
            case 'permission': return [this.permission(event as AcpEventOf<'permission'>, at)];
            case 'permission-resolved': return this.permissionResolved(event as AcpEventOf<'permission-resolved'>, at);
            case 'turn-end': return [this.turnEnd(event as AcpEventOf<'turn-end'>, at)];
            case 'metric-delta': return [this.metricDelta(event as AcpEventOf<'metric-delta'>, at)];
            case 'mcp-servers': return this.mcpServers(event as AcpEventOf<'mcp-servers'>, at);
            default: return [];
        }
    }

    private user(user: AcpEventOf<'user'>, at: number): AgentTraceEvent[] {
        const out: AgentTraceEvent[] = [];
        if (this.turnOpen) { out.push({ type: 'turn-end', at }); }
        this.turnOpen = true;
        out.push({ type: 'turn-start', at, prompt: user.text.replace(/\s+/g, ' ').trim().slice(0, 160) });
        return out;
    }

    private terminalOutput(output: AcpEventOf<'terminal-output'>, at: number): AgentTraceEvent[] {
        if (output.exitCode === undefined || output.exitCode === null) { return []; }
        this.terminalExits.set(output.terminalId, output.exitCode);
        const toolId = this.terminals.get(output.terminalId);
        if (!toolId) { return []; }
        this.exits.set(toolId, output.exitCode);
        return [{
            type: 'step', at, id: toolId, kind: 'execute', exitCode: output.exitCode,
            status: output.exitCode === 0 || this.foundNone(toolId) ? 'done' : 'failed',
            ...printedResult(this.commands.get(toolId)?.line, output.output ?? ''),
        }];
    }

    /** A search that ended with "nothing found": an answer, whatever its tool's status says. */
    private foundNone(toolId: string): boolean {
        return foundNothing(this.commands.get(toolId)?.line ?? '', this.exits.get(toolId) ?? 0);
    }

    private permission(ask: AcpEventOf<'permission'>, at: number): AgentTraceEvent {
        const step: StepEvent = {
            type: 'step', at, id: `permission:${ask.id}`, kind: 'wait', tool: 'permission', title: ask.title, status: 'running',
        };
        if (ask.toolCallId) { this.askedFor.set(ask.id, ask.toolCallId); }
        const locations = ask.toolCallId ? this.locations.get(ask.toolCallId) : undefined;
        if (locations && locations.length > 0) { step.locations = locations; }
        const owner = ask.toolCallId ? this.owners.get(ask.toolCallId) : undefined;
        if (owner) { step.actor = owner; step.subagent = true; }
        return step;
    }

    private permissionResolved(done: AcpEventOf<'permission-resolved'>, at: number): AgentTraceEvent[] {
        const answer = permissionResolvedEvent(done, at);
        const tool = this.askedFor.get(done.id);
        if (!tool || !wasRejected(done.outcome)) { return [answer]; }
        // The person said no: the tool never ran.
        this.rejected.add(tool);
        return this.kinds.has(tool) ? [answer, { type: 'step', at, id: tool, kind: 'other', notRun: true }] : [answer];
    }

    private metricDelta(event: AcpEventOf<'metric-delta'>, at: number): AgentTraceEvent {
        return metricDeltaEvent(event, at, event.turnId === undefined ? undefined : this.turnEnds.get(event.turnId));
    }

    private mcpServers(event: AcpEventOf<'mcp-servers'>, at: number): AgentTraceEvent[] {
        const servers = (event.servers ?? []).filter((name): name is string => typeof name === 'string' && name.length > 0);
        return servers.length > 0 ? [{ type: 'mcp-servers', at, servers: [...servers] }] : [];
    }

    private turnEnd(end: AcpEventOf<'turn-end'>, at: number): AgentTraceEvent {
        this.turnOpen = false;
        if (end.id) { this.turnEnds.set(end.id, at); }
        return { type: 'turn-end', at, ...(end.stopReason ? { stopReason: end.stopReason } : {}) };
    }

    /** Reads the tool's diffs into `locations` and remembers which terminal it runs. */
    private readContent(event: AcpEventOf<'tool'>, initialKind: AgentStepKind, locations: AgentTraceLocation[]): ToolContentSummary {
        const summary: ToolContentSummary = { kind: initialKind, created: [], lines: [] };
        for (const content of event.content ?? []) {
            if (content.type === 'diff') {
                if (!locations.some((loc) => loc.path === content.path)) { locations.push({ path: content.path }); }
                readDiff(content, summary);
            } else if (content.type === 'terminal') {
                this.terminals.set(content.terminalId, event.id);
                const exit = content.exitCode ?? this.terminalExits.get(content.terminalId);
                if (exit !== undefined) { this.exits.set(event.id, exit); }
            } else if (content.type === 'text' && /^\W*Command running in background with ID/.test(content.text)) {
                this.inBackground.add(event.id);
            }
        }
        return summary;
    }

    private tool(event: AcpEventOf<'tool'>, at: number): AgentTraceEvent {
        if (event.toolName) { this.toolNames.set(event.id, event.toolName); }
        if (event.parentToolUseId) { this.owners.set(event.id, event.parentToolUseId); }
        const toolName = this.toolNames.get(event.id);
        // The agent's own tool name (`Bash`, `Grep`, `Edit`) when it gives one, as the
        // transcript source does; the ACP kind (`execute`, `search`) only as a fallback (#568).
        const step = this.toolBody(event, at, toolName ?? event.toolKind);
        if (toolName && DELEGATE_TOOLS.has(toolName)) {
            // Claude Code reports its Agent/Task call as a `think` tool: it launches a sub-agent.
            step.kind = 'delegate';
            this.kinds.set(event.id, 'delegate');
            const label = spawnLabel(event.rawInput, event.title);
            step.spawns = label ? { id: event.id, label } : { id: event.id };
        }
        // Claude Code names an MCP tool `mcp__<server>__<tool>`: the step calls that server's planet.
        const mcp = parseMcpToolName(toolName);
        if (mcp) {
            step.kind = 'mcp';
            this.kinds.set(event.id, 'mcp');
            step.mcp = mcp;
            if (!event.title) { step.title = `${mcp.server}: ${mcp.tool}`; }
        }
        return this.withKnown(step);
    }

    /** What is known of the tool from its other events: who ran it and where, whether the person let it run, how it ended. */
    private withKnown(step: StepEvent): StepEvent {
        const owner = this.owners.get(step.id);
        if (owner) { step.actor = owner; step.subagent = true; }
        const exitCode = this.exits.get(step.id);
        if (exitCode !== undefined) { step.exitCode = exitCode; }
        const cwd = this.commands.get(step.id)?.cwd;
        if (cwd) { step.cwd = cwd; }
        if (this.rejected.has(step.id)) { step.notRun = true; }
        step.status = this.realStatus(step);
        return step;
    }

    /** A search with no matches did not fail, and a command left in the background is not over. */
    private realStatus({ id, status }: StepEvent): AgentStepStatus | undefined {
        if (status === 'failed' && this.foundNone(id)) { return 'done'; }
        return status === 'done' && this.inBackground.has(id) ? statusInBackground(this.commands.get(id)?.line) : status;
    }

    private toolBody(event: AcpEventOf<'tool'>, at: number, stepTool: string | undefined): StepEvent {
        const initialKind = event.toolKind ? acpKindToStep(event.toolKind) : (this.kinds.get(event.id) ?? 'other');
        const locations: AgentTraceLocation[] = (event.locations ?? []).map((loc) => (loc.line ? { path: loc.path, line: loc.line } : { path: loc.path }));
        const content = this.readContent(event, initialKind, locations);
        let kind = content.kind;
        const deleted: string[] = event.toolKind === 'delete' ? locations.map((loc) => loc.path) : [];
        const command = kind === 'execute' ? parseRawCommand(event.rawInput) : undefined;
        if (command) {
            this.commands.set(event.id, command);
            kind = applyShellCommand(command, locations, content.created, deleted);
        }
        this.kinds.set(event.id, kind);
        if (locations.length > 0) { this.locations.set(event.id, locations); }
        const step = toolStep(event.id, kind, at, {
            status: acpStatus(event.status),
            title: event.title,
            tool: stepTool,
            locations,
            created: content.created,
            deleted,
            added: content.added,
            removed: content.removed,
            command: command?.line,
        });
        Object.assign(step, saidByOutput(kind, event.content ?? [], this.commands.get(event.id)?.line));
        return withLineTouches(step, locations, content.lines);
    }
}
