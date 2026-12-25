/**
 * OpenAI Codex CLI session rollouts (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`)
 * as agent trace events. Codex works through a shell and `apply_patch`, so the
 * shell commands are classified (cat/sed -n -> read, rg/find -> search) and the
 * patch headers name the files it edits, creates and deletes. Pure: no fs.
 */
import type { AgentTraceEvent } from './agentFlowModels';
import { openTerminal, statusInBackground } from './backgroundCommands';
import { printedResult } from './testOutput';
import { parseApplyPatch } from './applyPatch';
import { classifyShellCommand, foundNothing, searchHitsFromOutput } from './shellCommandClassifier';
import { under } from './shellFolders';
import { commandLineOf, simpleCommands } from './shellWords';
import { parseCodexMcpToolName } from './mcpServers';
import { asRecord, parseRecord, type JsonRecord as Json } from '../common/jsonRecord';

function str(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function parseJson(value: unknown): Json | null {
    return typeof value === 'string' ? parseRecord(value) : asRecord(value);
}

function commandText(command: unknown): string | undefined {
    if (Array.isArray(command)) {
        return commandLineOf(command.map(String));
    }
    return str(command);
}

const SYNTHETIC_PREFIXES = ['<environment_context>', '<user_instructions>', '<permissions', '# AGENTS.md', '<turn_aborted>', '<skill>', '<subagent_notification>', '<user_shell_command>'];
const CALL_TYPES = new Set(['function_call', 'custom_tool_call', 'local_shell_call']);
const OUTPUT_TYPES = new Set(['function_call_output', 'custom_tool_call_output', 'local_shell_call_output']);
const ENVELOPE_TYPES = new Set(['session_meta', 'turn_context', 'event_msg']);
const TURN_END_EVENTS = new Set(['task_complete', 'turn_complete', 'turn_aborted']);

type StepEvent = Extract<AgentTraceEvent, { type: 'step' }>;
type CallKind = 'execute' | 'write' | 'read' | 'search' | 'mcp';

function userText(item: Json): string {
    return (Array.isArray(item.content) ? item.content : [])
        .map((part) => str(asRecord(part)?.text) ?? '')
        .join(' ')
        .trim();
}

/** A call's arguments: a custom tool's raw input, a local shell's action, or the JSON arguments. */
function callArguments(kind: string, item: Json): Json {
    if (kind === 'custom_tool_call') { return { input: item.input }; }
    if (kind === 'local_shell_call') { return asRecord(item.action) ?? {}; }
    return parseJson(item.arguments) ?? {};
}

/** A call's exit code, from the output's metadata or the output itself. */
function outputExitCode(output: Json | null): number | undefined {
    const metadata = asRecord(output?.metadata);
    const code = metadata?.exit_code ?? output?.exit_code;
    return typeof code === 'number' ? code : undefined;
}

/** The exit code current versions write above the output, as text (`Exit code: 1`, `Process exited with code 1`). */
function textExitCode(output: unknown): number | undefined {
    if (typeof output !== 'string') { return undefined; }
    const head = output.slice(0, 1000).split(/^Output:/m)[0];
    const match = /^(?:Exit code:|Process exited with code) (-?\d+)/m.exec(head);
    return match ? Number(match[1]) : undefined;
}

/** How a call ended: by its exit code, or by what its text says. */
function outputStatus(parsed: Json | null, raw: unknown): Pick<StepEvent, 'status' | 'exitCode'> {
    const exitCode = outputExitCode(parsed) ?? textExitCode(parsed ? parsed.output : raw);
    if (exitCode !== undefined) { return { status: exitCode === 0 ? 'done' : 'failed', exitCode }; }
    return { status: /^(error|failed)/i.test(String(raw ?? '')) ? 'failed' : 'done' };
}

function shortTitle(command: string): string {
    return command.length > 80 ? `${command.slice(0, 77)}...` : command;
}

/** An apply_patch call's patch: its own body, or one embedded in a shell command. */
function patchOf(name: string, args: Json, command: string | undefined): string | undefined {
    const patchBody = name === 'apply_patch'
        ? str(args.input) ?? str(args.patch)
        : undefined;
    const embeddedPatch = !patchBody && command?.includes('*** Begin Patch') ? command : undefined;
    return patchBody ?? embeddedPatch;
}

/** `cd src && apply_patch <<EOF`: the folder the patch starts from. */
function patchFolder(command: string | undefined): string {
    return simpleCommands(command ?? '').find(({ words }) => words[0] === 'apply_patch')?.dir ?? '';
}

function patchStep(id: string, at: number, patch: string, dir: string): StepEvent {
    const { plus, minus, moved, ...files } = parseApplyPatch(patch);
    const [updated, added, deleted] = [files.updated, files.added, files.deleted].map((paths) => paths.map((path) => under(dir, path))) as [string[], string[], string[]];
    const touched = [...updated, ...added, ...deleted];
    const names = touched.map((p) => p.replace(/^.*[/\\]/, '')).join(', ');
    return {
        type: 'step', at, id, kind: 'write', tool: 'apply_patch', status: 'running',
        title: `apply_patch ${names}`.trim(),
        locations: touched.map((path) => ({ path })),
        created: added,
        deleted,
        moved: moved.map(([from, to]) => [under(dir, from), under(dir, to)]),
        added: plus,
        removed: minus,
    };
}

const CALL_KINDS = new Set<string>(['read', 'search', 'write']);

/** A shell call, read as the step it really was: a read, a search, a change to the tree, or a run. */
function shellStep(id: string, at: number, name: string, command: string, cwd: string | undefined): StepEvent {
    const classified = classifyShellCommand(command, cwd);
    const step: StepEvent = { type: 'step', at, id, kind: classified.kind, tool: name, status: 'running', title: shortTitle(command), command };
    if (classified.paths.length > 0) { step.locations = classified.paths.map((path) => ({ path })); }
    if (classified.created?.length) { step.created = classified.created; }
    if (classified.deleted?.length) { step.deleted = classified.deleted; }
    return step;
}

/** What the person typed in a user message, or null for the context Codex adds as theirs. */
export function rolloutPrompt(item: Record<string, unknown>): string | null {
    // Current versions say what each part is: `user.text`, `skills.selected_skill_instructions`...
    const kinds = asRecord(item.internal_chat_message_metadata_passthrough)?.content_item_kinds;
    if (Array.isArray(kinds) && kinds.length > 0 && !kinds.some((kind) => kind === 'unknown' || String(kind).startsWith('user.'))) { return null; }
    const text = userText(item);
    return text && !SYNTHETIC_PREFIXES.some((prefix) => text.startsWith(prefix)) ? text : null;
}

export class CodexRolloutParser {
    private readonly calls = new Map<string, CallKind>();
    /** A search's command, until its output names the hits. */
    private readonly searchCommands = new Map<string, string>();
    /** MCP servers already announced. */
    private readonly mcpServers = new Set<string>();
    /** The folder the agent works in now, and the one each open call ran in. */
    private folder: string | undefined;
    private readonly folders = new Map<string, string>();
    private turnOpen = false;
    private lastAt = 0;
    /** When the agent last did something: a turn that nobody closed ended there, not at the next prompt. */
    private activeAt = 0;
    /** Commands of shell calls, those left running by their terminal, and the calls that ask a terminal how it goes. */
    private readonly commandLines = new Map<string, string>();
    private readonly terminals = new Map<string, { id: string; kind: CallKind }>();
    private readonly terminalCalls = new Map<string, string>();
    public sessionId: string | null = null;
    public cwd: string | null = null;
    /** The rollout of a sub-agent: Codex gives each one a file like a chat's. */
    public isSubagent = false;

    public pushLine(line: string): AgentTraceEvent[] {
        const trimmed = line.trim();
        if (!trimmed) {
            return [];
        }
        const entry = parseJson(trimmed);
        return entry ? this.pushEntry(entry) : [];
    }

    public pushEntry(entry: Json): AgentTraceEvent[] {
        const parsed = Date.parse(String(entry.timestamp ?? ''));
        // The file's order is the real one: a clock set back must not reorder the session.
        const at = Number.isFinite(parsed) ? Math.max(this.lastAt, parsed) : this.lastAt;
        this.lastAt = at;
        // Current rollouts wrap each item as {timestamp, type, payload}; early ones wrote items bare.
        const type = str(entry.type);
        const payload = asRecord(entry.payload);
        if (payload && type && ENVELOPE_TYPES.has(type)) {
            return this.envelopeEvents(type, payload, at);
        }
        const item = type === 'response_item' ? payload : entry;
        return item ? this.responseItem(item, at) : [];
    }

    /** Session metadata, turn context and event messages: only a turn's end yields an event. */
    private envelopeEvents(type: string, payload: Json, at: number): AgentTraceEvent[] {
        if (type !== 'event_msg') {
            this.readContext(type, payload);
            return [];
        }
        const kind = str(payload.type);
        if (kind === 'mcp_tool_call_begin') {
            return this.mcpCallBegin(payload, at);
        }
        if (kind && TURN_END_EVENTS.has(kind) && this.turnOpen) {
            this.turnOpen = false;
            return [{ type: 'turn-end', at, stopReason: kind === 'turn_aborted' ? 'cancelled' : 'end_turn' }];
        }
        return [];
    }

    /** The session's id, and the folder it works in from here on. */
    private readContext(type: string, payload: Json): void {
        if (type === 'session_meta' && this.sessionId === null) {
            this.sessionId = str(payload.id) ?? null;
            this.isSubagent = payload.thread_source === 'subagent' || asRecord(payload.source)?.subagent !== undefined;
        }
        this.folder = str(payload.cwd) ?? this.folder;
        this.cwd ??= this.folder ?? null;
    }

    /**
     * Codex announces every MCP call with its server and tool
     * (`mcp_tool_call_begin`): the step it belongs to (same call_id) becomes
     * an `mcp` step, and a server not seen yet joins the loaded ones.
     */
    private mcpCallBegin(payload: Json, at: number): AgentTraceEvent[] {
        const invocation = asRecord(payload.invocation);
        const server = str(invocation?.server);
        const tool = str(invocation?.tool);
        const id = str(payload.call_id);
        if (!server || !tool || !id) { return []; }
        const events: AgentTraceEvent[] = [];
        if (!this.mcpServers.has(server)) {
            this.mcpServers.add(server);
            events.push({ type: 'mcp-servers', at, servers: [server] });
        }
        this.openTurnIfNeeded(at, events);
        if (!this.calls.has(id)) { this.calls.set(id, 'mcp'); }
        events.push({ type: 'step', at, id, kind: 'mcp', tool: `${server}__${tool}`, status: 'running', title: `${server}: ${tool}`, mcp: { server, tool } });
        return events;
    }

    private openTurnIfNeeded(at: number, events: AgentTraceEvent[]): void {
        if (!this.turnOpen) {
            this.turnOpen = true;
            events.push({ type: 'turn-start', at, prompt: '' });
        }
    }

    private responseItem(item: Json, at: number): AgentTraceEvent[] {
        const kind = str(item.type);
        if (kind === 'message' && item.role === 'user') {
            return this.userMessage(item, at);
        }
        this.activeAt = at;
        if (kind && CALL_TYPES.has(kind)) {
            return this.call(kind, item, at);
        }
        if (kind && OUTPUT_TYPES.has(kind)) {
            return this.callOutput(item, at);
        }
        return [];
    }

    private userMessage(item: Json, at: number): AgentTraceEvent[] {
        const text = rolloutPrompt(item);
        if (!text) {
            return [];
        }
        const events: AgentTraceEvent[] = [];
        if (this.turnOpen) {
            events.push({ type: 'turn-end', at: this.activeAt });
        }
        this.activeAt = at;
        this.turnOpen = true;
        events.push({ type: 'turn-start', at, prompt: text.replace(/\s+/g, ' ').slice(0, 160) });
        return events;
    }

    private call(kind: string, item: Json, at: number): AgentTraceEvent[] {
        const id = str(item.call_id) ?? str(item.id);
        if (!id) {
            return [];
        }
        const events: AgentTraceEvent[] = [];
        this.openTurnIfNeeded(at, events);
        // `namespace: "mcp__figma"`, `name: "get_file"`: the older `mcp__figma__get_file`.
        const space = str(item.namespace);
        const own = str(item.name) ?? (kind === 'local_shell_call' ? 'shell' : 'tool');
        const name = space?.startsWith('mcp__') ? `${space}__${own}` : own;
        const args = callArguments(kind, item);
        if (name === 'write_stdin') { this.terminalCalls.set(id, String(args.session_id)); }
        const folder = this.folderOf(args);
        const step = this.callStep(id, name, args, at);
        if (folder) { this.folders.set(id, folder); step.cwd = folder; }
        events.push(step);
        return events;
    }

    /** The folder a call runs in: its own, absolute or from the session's. */
    private folderOf(args: Json): string | undefined {
        const own = str(args.workdir) ?? str(args.working_directory) ?? str(args.cwd);
        if (!own || !this.folder || /^([A-Za-z]:|[\\/])/.test(own)) { return own ?? this.folder; }
        return `${this.folder}/${own}`;
    }

    private callOutput(item: Json, at: number): AgentTraceEvent[] {
        const id = str(item.call_id);
        const stepKind = id ? this.calls.get(id) : undefined;
        if (!id || !stepKind) {
            return [];
        }
        this.calls.delete(id);
        const parsedOutput = parseJson(item.output);
        const step: StepEvent = { type: 'step', at, id, kind: stepKind, ...outputStatus(parsedOutput, item.output) };
        if (foundNothing(this.searchCommands.get(id) ?? '', step.exitCode ?? 0)) { step.status = 'done'; }
        const folder = this.folders.get(id);
        if (folder) { step.cwd = folder; this.folders.delete(id); }
        this.addSearchHits(step, id, parsedOutput, item.output);
        return this.answered(step, str(parsedOutput ? parsedOutput.output : item.output) ?? '');
    }

    /** The command ended, or it goes on in a terminal. */
    private answered(step: StepEvent, output: string): StepEvent[] {
        const terminal = this.terminalCalls.get(step.id);
        const started = terminal === undefined ? step.id : this.terminals.get(terminal)?.id;
        Object.assign(step, printedResult(this.commandLines.get(started ?? ''), output));
        return terminal === undefined ? [this.leftRunning(step, openTerminal(output))] : this.terminalAnswer(step, openTerminal(output));
    }

    /** The answer came with the command still running in a terminal. */
    private leftRunning(step: StepEvent, terminal: string | undefined): StepEvent {
        const command = this.commandLines.get(step.id);
        if (terminal === undefined || command === undefined) { this.commandLines.delete(step.id); return step; }
        this.terminals.set(terminal, { id: step.id, kind: step.kind as CallKind });
        return { ...step, status: statusInBackground(command) };
    }

    /** `write_stdin` asks a terminal how it goes: how its command ended belongs to the call that ran it. */
    private terminalAnswer(step: StepEvent, stillOpen: string | undefined): StepEvent[] {
        const terminal = this.terminalCalls.get(step.id) ?? '';
        this.terminalCalls.delete(step.id);
        const started = this.terminals.get(terminal);
        if (!started || stillOpen !== undefined || step.exitCode === undefined) { return [step]; }
        this.terminals.delete(terminal);
        this.commandLines.delete(started.id);
        const { exitCode, printed, ...asked } = step;
        return [{ ...asked, status: 'done' }, { type: 'step', at: step.at, ...started, status: step.status, exitCode, ...(printed ? { printed } : {}), ...(step.cwd ? { cwd: step.cwd } : {}) }];
    }

    /** A shell search's output names the files it found. */
    private addSearchHits(step: StepEvent, id: string, parsed: Json | null, raw: unknown): void {
        const searched = this.searchCommands.get(id);
        if (searched === undefined) { return; }
        this.searchCommands.delete(id);
        const hits = searchHitsFromOutput(searched, str(parsed?.output) ?? str(raw) ?? '');
        if (hits.length > 0) { step.locations = hits.map((path) => ({ path })); }
    }

    private callStep(id: string, name: string, args: Json, at: number): StepEvent {
        const command = commandText(args.command) ?? commandText(args.cmd);
        const patch = patchOf(name, args, command);
        if (patch) {
            this.calls.set(id, 'write');
            return patchStep(id, at, patch, patchFolder(command));
        }
        if (command) {
            const step = shellStep(id, at, name, command, this.cwd ?? undefined);
            this.commandLines.set(id, command);
            this.calls.set(id, CALL_KINDS.has(step.kind) ? step.kind as CallKind : 'execute');
            if (step.kind === 'search') { this.searchCommands.set(id, command); }
            return step;
        }
        this.calls.set(id, 'execute');
        const mcp = parseCodexMcpToolName(name);
        if (mcp) {
            this.calls.set(id, 'mcp');
            return { type: 'step', at, id, kind: 'mcp', tool: name, status: 'running', title: `${mcp.server}: ${mcp.tool}`, mcp };
        }
        return { type: 'step', at, id, kind: name.startsWith('mcp') ? 'fetch' : 'other', tool: name, status: 'running', title: name };
    }
}

export function parseCodexRollout(text: string): { events: AgentTraceEvent[]; sessionId: string | null; cwd: string | null } {
    const parser = new CodexRolloutParser();
    const events: AgentTraceEvent[] = [];
    for (const line of text.split(/\r?\n/)) {
        events.push(...parser.pushLine(line));
    }
    return { events, sessionId: parser.sessionId, cwd: parser.cwd };
}
