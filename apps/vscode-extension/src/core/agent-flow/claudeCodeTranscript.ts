/**
 * Claude Code session transcripts (`~/.claude/projects/<encoded cwd>/<id>.jsonl`)
 * as agent trace events. Claude Code writes one JSON object per line while it
 * works, so a follower can feed lines as they land and the scene moves live,
 * whether Claude Code runs in the IDE, in a VS Code terminal or anywhere else.
 *
 * Only the structure is read: tool names, file paths, commands, exit status,
 * the line numbers an edit or a read covered (the function floors) and the
 * first characters of each prompt (the turn label). Pure: no fs.
 */
import { MAIN_ACTOR_ID, type AgentStepKind, type AgentTraceEvent, type AgentTraceLineTouch, type AgentTraceLocation } from './agentFlowModels';
import { classifyShellCommand, grepLinePaths, searchHitsFromOutput } from './shellCommandClassifier';
import { lineCount, patchLineCounts, touchFromCreatedContent, touchFromPatch, touchFromReadWindow } from './lineTouches';
import { mcpServersOfToolNames, parseMcpToolName } from './mcpServers';
import { asRecord, parseRecord, type JsonRecord as Json } from '../common/jsonRecord';

const PROMPT_LABEL_MAX = 160;

interface ToolUse {
    name: string;
    kind: AgentStepKind;
    /** The shell command, for a Bash call (its output names a search's hits). */
    command?: string;
    /** The folder it ran in, which its relative paths start from. */
    cwd?: string;
}

function str(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function timeOf(entry: Json, fallback: number): number {
    const parsed = Date.parse(String(entry.timestamp ?? ''));
    return Number.isFinite(parsed) ? parsed : fallback;
}

/** Claude Code tool names (lower-cased) and the verb each one is on the table. */
const CLAUDE_TOOL_KINDS = new Map<string, AgentStepKind>([
    ['read', 'read'], ['notebookread', 'read'],
    ['edit', 'write'], ['multiedit', 'write'], ['write', 'write'], ['notebookedit', 'write'],
    ['grep', 'search'], ['glob', 'search'], ['ls', 'search'], ['toolsearch', 'search'],
    ['bash', 'execute'], ['bashoutput', 'execute'], ['killshell', 'execute'], ['powershell', 'execute'],
    ['webfetch', 'fetch'], ['websearch', 'fetch'],
    ['task', 'delegate'], ['agent', 'delegate'],
    ['todowrite', 'think'], ['exitplanmode', 'think'],
]);

export function claudeToolKind(name: string): AgentStepKind {
    if (parseMcpToolName(name)) { return 'mcp'; }
    return CLAUDE_TOOL_KINDS.get(name.toLowerCase()) ?? 'other';
}

export function promptText(content: unknown): string | null {
    if (typeof content === 'string') {
        return content;
    }
    if (!Array.isArray(content)) {
        return null;
    }
    if (content.some((block) => asRecord(block)?.type === 'tool_result')) {
        return null;
    }
    const text = content.map((block) => str(asRecord(block)?.text) ?? '').join(' ').trim();
    return text || null;
}

/**
 * Context Claude Code wraps around what the person typed (`<system-reminder>`,
 * the editor's `<ide_selection>` / `<ide_opened_file>`): not part of the prompt.
 */
export const WRAPPED_CONTEXT = /<(system-reminder|ide_[a-z_]+)>[\s\S]*?<\/\1>/g;

/**
 * A slash command as Claude Code records it: `<command-name>/code-xr:code-xr</command-name>`
 * and `<command-args>stop</command-args>` (the command's body follows as a meta
 * message). Returns how the person typed it (`/code-xr stop`); a plugin
 * command named after its plugin (`/code-xr:code-xr`) is typed `/code-xr`.
 */
export function slashCommandLabel(text: string): string | null {
    const name = /<command-name>\s*([^<]*?)\s*<\/command-name>/.exec(text)?.[1];
    if (!name) { return null; }
    const pair = /^\/([^:\s]+):([^:\s]+)$/.exec(name);
    const typed = pair && pair[1] === pair[2] ? `/${pair[1]}` : (name.startsWith('/') ? name : `/${name}`);
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.replace(/\s+/g, ' ').trim();
    return args ? `${typed} ${args}` : typed;
}

/** What Claude Code records as the person's when they press Escape. */
const INTERRUPTED = '[Request interrupted';

export function isSyntheticPrompt(text: string): boolean {
    const trimmed = text.trimStart();
    return trimmed.startsWith('<local-command')
        || trimmed.startsWith('<command-')
        || trimmed.startsWith('<system-reminder>')
        || trimmed.startsWith('Caveat: The messages below')
        // A background task that finished, and a `!command` the person ran in the terminal.
        || trimmed.startsWith('<task-notification')
        || trimmed.startsWith('<bash-')
        || trimmed.startsWith(INTERRUPTED);
}

type StepEvent = Extract<AgentTraceEvent, { type: 'step' }>;

/** The content blocks of a message that have the given type. */
function blocksOf(message: Json, type: string): Json[] {
    const blocks: Json[] = [];
    for (const raw of Array.isArray(message.content) ? message.content : []) {
        const block = asRecord(raw);
        if (block?.type === type) { blocks.push(block); }
    }
    return blocks;
}

/** A search's hits, as the result lists them (at most 200). */
function searchHits(result: Json): AgentTraceLocation[] {
    let hits = Array.isArray(result.filenames) ? result.filenames.filter((f): f is string => typeof f === 'string') : [];
    // Grep in content mode lists no filenames: its lines name them.
    if (hits.length === 0 && result.mode === 'content' && typeof result.content === 'string') { hits = grepLinePaths(result.content); }
    return hits.slice(0, 200).map((path) => ({ path }));
}

/** An execute step's exit status: a non-zero code or an interruption fails it. */
function applyExecuteResult(update: StepEvent, result: Json): void {
    const code = result.exitCode ?? result.returnCode;
    if (typeof code === 'number') {
        update.exitCode = code;
        if (code !== 0) { update.status = 'failed'; }
    } else if (result.interrupted === true) {
        update.status = 'failed';
    }
}

/**
 * A failed call that never ran: the person rejected it, a permission rule
 * did, or the agent refused its input. A command that ran and failed says
 * its exit code.
 */
function neverRan(tool: ToolUse, block: Json): boolean {
    const text = (promptText(block.content) ?? '').trimStart();
    return !tool.command || !/^(Error: )?Exit code \d/.test(text)
        && /^<tool_use_error>|doesn't want to|was rejected|^Permission|permission to use|requires approval|\bblocked\b|hook error/i.test(text.slice(0, 600));
}

/** What a tool_result adds to its step, from the entry's `toolUseResult`. */
function applyToolResult(update: StepEvent, tool: ToolUse, result: Json): void {
    if (tool.kind === 'search') {
        // Grep/Glob list their hits; a `grep -rn` or `rg` run through Bash prints them.
        const hits = tool.command
            ? searchHitsFromOutput(tool.command, String(result.stdout ?? '')).slice(0, 200).map((path) => ({ path }))
            : searchHits(result);
        if (hits.length > 0) { update.locations = hits; }
    }
    if (tool.name === 'Write' && result.type === 'create' && str(result.filePath)) {
        update.created = [String(result.filePath)];
    }
    if (tool.kind === 'execute') { applyExecuteResult(update, result); }
    // The call names the whole new text; its patch, the lines that changed.
    const counts = tool.kind === 'write' ? patchLineCounts(result.structuredPatch) : null;
    if (counts) { Object.assign(update, counts); }
    const touch = lineTouchOf(tool, result);
    if (touch) { update.lines = [touch]; }
}

/** The lines a Read, Edit, MultiEdit or Write result states (feeds the function floors). */
function lineTouchOf(tool: ToolUse, result: Json): AgentTraceLineTouch | null {
    if (tool.kind === 'read') {
        const file = asRecord(result.file);
        const filePath = file ? str(file.filePath) : undefined;
        return filePath ? touchFromReadWindow(filePath, file?.startLine, file?.numLines) : null;
    }
    if (tool.kind !== 'write') { return null; }
    const filePath = str(result.filePath);
    if (!filePath) { return null; }
    if (tool.name === 'Write' && result.type === 'create') { return touchFromCreatedContent(filePath, result.content); }
    return touchFromPatch(filePath, result.structuredPatch);
}

/** Lines an Edit, MultiEdit or Write adds and removes, when the input says. */
function editLineCounts(name: string, input: Json): { added?: number; removed?: number } {
    if (name === 'Edit') {
        return { added: lineCount(input.new_string), removed: lineCount(input.old_string) };
    }
    if (name === 'MultiEdit' && Array.isArray(input.edits)) {
        let added = 0;
        let removed = 0;
        for (const edit of input.edits) {
            added += lineCount(asRecord(edit)?.new_string);
            removed += lineCount(asRecord(edit)?.old_string);
        }
        return { added, removed };
    }
    if (name === 'Write') {
        return { added: lineCount(input.content) };
    }
    return {};
}

/** A tool call as the step starts: its verb, the files it names, its label. */
interface ToolCallShape {
    kind: AgentStepKind;
    locations: AgentTraceLocation[];
    title: string;
    command?: string;
    created?: string[];
    deleted?: string[];
}

/** A shell command: its own label, and a read or search verb when it is one. */
function applyCommand(shape: ToolCallShape, command: string): void {
    shape.command = command;
    const classified = classifyShellCommand(command);
    if (classified.kind !== 'execute') {
        shape.kind = classified.kind;
        for (const path of classified.paths) { shape.locations.push({ path }); }
        if (classified.created?.length) { shape.created = classified.created; }
        if (classified.deleted?.length) { shape.deleted = classified.deleted; }
    }
    shape.title = command.length > 80 ? `${command.slice(0, 77)}...` : command;
}

/** The file a Read, Edit or Write names, and its label. */
function applyFilePath(shape: ToolCallShape, name: string, input: Json): void {
    const filePath = str(input.file_path) ?? str(input.notebook_path);
    if (!filePath) { return; }
    const line = typeof input.offset === 'number' ? input.offset : undefined;
    shape.locations.push(line ? { path: filePath, line } : { path: filePath });
    shape.title = `${name} ${filePath.replace(/^.*[/\\]/, '')}`;
}

/** A search: its scope folder and its pattern as the label. */
function applySearch(shape: ToolCallShape, name: string, input: Json): void {
    const pattern = str(input.pattern) ?? str(input.query) ?? '';
    const scope = str(input.path);
    if (scope) { shape.locations.push({ path: scope }); }
    shape.title = `${name} ${pattern}`.trim();
}

function toolCallShape(name: string, input: Json): ToolCallShape {
    const shape: ToolCallShape = { kind: claudeToolKind(name), locations: [], title: name };
    applyFilePath(shape, name, input);
    if (shape.kind === 'search') { applySearch(shape, name, input); }
    const command = shape.kind === 'execute' ? str(input.command) : undefined;
    if (command) { applyCommand(shape, command); }
    if ((shape.kind === 'think' || shape.kind === 'delegate') && str(input.description)) {
        shape.title = `${name}: ${String(input.description)}`;
    }
    return shape;
}

/** An `mcp__<server>__<tool>` call names its server and tool on the step. */
function applyMcpTool(step: StepEvent, name: string): void {
    const mcp = step.kind === 'mcp' ? parseMcpToolName(name) : null;
    if (!mcp) { return; }
    step.mcp = mcp;
    step.title = `${mcp.server}: ${mcp.tool}`;
}

/**
 * Incremental parser: feed it raw lines, get events back. Keeps the open tool
 * calls so a later tool_result completes the step it belongs to.
 */
export interface ClaudeCodeParserOptions {
    /**
     * Set for a sub-agent's own transcript (`<session>/subagents/agent-<id>.jsonl`):
     * every step is that actor's (the id of the Agent/Task call that spawned it),
     * and its prompts and turn ends are not the person's.
     */
    actor?: string;
    actorLabel?: string;
}

export class ClaudeCodeTranscriptParser {
    private readonly tools = new Map<string, ToolUse>();
    private turnOpen = false;
    private lastAt = 0;
    private readonly actor: string | undefined;
    private readonly actorLabel: string | undefined;
    /** Sub-agent ids (`agentId`) -> the Agent/Task call that spawned them, from the call's result. */
    private readonly agentCalls = new Map<string, string>();
    /** MCP servers already announced, so a repeated list adds no event. */
    private readonly mcpServers = new Set<string>();
    public sessionId: string | null = null;
    public cwd: string | null = null;
    /** The first prompt the person typed (null until one is read): the session's title. */
    public firstPrompt: string | null = null;
    /** The first slash command run (`/code-xr`): the title while no prompt was typed yet. */
    public firstCommand: string | null = null;
    /** A slash command whose turn has not opened yet: it names that turn. */
    private pendingCommand: string | null = null;
    /** The message that ended the last turn: Claude Code writes one line per block of it. */
    private lastMessage: string | null = null;

    constructor(options: ClaudeCodeParserOptions = {}) {
        this.actor = options.actor;
        this.actorLabel = options.actorLabel;
    }

    /** Who ran an entry's steps: this transcript's actor, the sub-agent a side-chain line names, or the main agent. */
    private actorOf(entry: Json): string | undefined {
        if (this.actor) { return this.actor; }
        if (entry.isSidechain !== true) { return undefined; }
        const agentId = str(entry.agentId);
        return agentId ? (this.agentCalls.get(agentId) ?? `agent:${agentId}`) : 'subagent';
    }

    public pushLine(line: string): AgentTraceEvent[] {
        const trimmed = line.trim();
        if (!trimmed) {
            return [];
        }
        const entry = parseRecord(trimmed);
        return entry ? this.pushEntry(entry) : [];
    }

    public pushEntry(entry: Json): AgentTraceEvent[] {
        // The file's order is the real one: a clock set back must not reorder the session.
        const at = Math.max(this.lastAt, timeOf(entry, this.lastAt));
        this.lastAt = at;
        this.sessionId ??= str(entry.sessionId) ?? null;
        this.cwd ??= str(entry.cwd) ?? null;
        if (entry.type === 'attachment') {
            return this.attachmentEntry(asRecord(entry.attachment), at);
        }
        const message = asRecord(entry.message);
        if (!message) {
            return [];
        }
        const subagent = entry.isSidechain === true || this.actor !== undefined;
        const events = this.entryEvents(entry, message, at, subagent);
        const actor = this.actorOf(entry);
        if (actor && actor !== MAIN_ACTOR_ID) {
            this.assignActor(events, actor);
        }
        return events;
    }

    private entryEvents(entry: Json, message: Json, at: number, subagent: boolean): AgentTraceEvent[] {
        if (entry.type === 'user') { return this.userEntry(entry, message, at, subagent); }
        if (entry.type === 'assistant') { return this.assistantEntry(message, at, subagent, str(entry.cwd)); }
        return [];
    }

    /**
     * Claude Code records which MCP servers it loaded as attachments: the
     * servers that sent instructions (`mcp_instructions_delta`) and every
     * deferred `mcp__<server>__<tool>` it can call (`deferred_tools_delta`).
     * A sub-agent inherits its parent's servers: only the session's own count.
     */
    private attachmentEntry(attachment: Json | null, at: number): AgentTraceEvent[] {
        if (!attachment || this.actor) { return []; }
        const servers: string[] = [];
        const add = (name: unknown): void => { if (typeof name === 'string' && name && !servers.includes(name) && !this.mcpServers.has(name)) { servers.push(name); } };
        if (attachment.type === 'mcp_instructions_delta' && Array.isArray(attachment.addedNames)) {
            attachment.addedNames.forEach(add);
        } else if (attachment.type === 'deferred_tools_delta' && Array.isArray(attachment.addedNames)) {
            mcpServersOfToolNames(attachment.addedNames).forEach(add);
        }
        if (servers.length === 0) { return []; }
        servers.forEach((server) => this.mcpServers.add(server));
        return [{ type: 'mcp-servers', at, servers }];
    }

    private assignActor(events: AgentTraceEvent[], actor: string): void {
        for (const event of events) {
            if (event.type === 'step') {
                event.actor = actor;
                if (this.actorLabel) { event.actorLabel = this.actorLabel; }
            }
        }
    }

    private userEntry(entry: Json, message: Json, at: number, subagent: boolean): AgentTraceEvent[] {
        const text = promptText(message.content);
        if (text !== null) {
            return this.promptEntry(entry, text, at, subagent);
        }
        const result = asRecord(entry.toolUseResult);
        const events: AgentTraceEvent[] = [];
        for (const block of blocksOf(message, 'tool_result')) {
            const update = this.toolResult(block, result, at, subagent);
            if (update) { events.push(update); }
        }
        return events;
    }

    /** A prompt the person typed opens a turn (closing the open one); anything else is skipped. */
    private promptEntry(entry: Json, text: string, at: number, subagent: boolean): AgentTraceEvent[] {
        // A compact summary is the agent's own, in the middle of its work.
        if (entry.isMeta === true || entry.isCompactSummary === true || subagent) {
            return [];
        }
        const command = slashCommandLabel(text);
        if (command) {
            // The command's turn opens when the agent answers (a local command such as /exit gets no answer).
            this.pendingCommand = command.slice(0, PROMPT_LABEL_MAX);
            this.firstCommand ??= this.pendingCommand;
            if (!this.turnOpen) { return []; }
            this.turnOpen = false;
            return [{ type: 'turn-end', at }];
        }
        const typed = text.replace(WRAPPED_CONTEXT, ' ').replace(/\s+/g, ' ').trim();
        if (typed.startsWith(INTERRUPTED) && this.turnOpen) {
            this.turnOpen = false;
            return [{ type: 'turn-end', at, stopReason: 'cancelled' }];
        }
        if (!typed || isSyntheticPrompt(typed)) {
            return [];
        }
        const events: AgentTraceEvent[] = [];
        if (this.turnOpen) {
            events.push({ type: 'turn-end', at });
        }
        this.turnOpen = true;
        this.pendingCommand = null;
        const prompt = typed.slice(0, PROMPT_LABEL_MAX);
        this.firstPrompt ??= prompt;
        events.push({ type: 'turn-start', at, prompt });
        return events;
    }

    /** A tool_result completes the open call it belongs to; null when none is open. */
    private toolResult(block: Json, result: Json | null, at: number, subagent: boolean): StepEvent | null {
        const id = str(block.tool_use_id);
        const tool = id ? this.tools.get(id) : undefined;
        if (!id || !tool) {
            return null;
        }
        const failed = block.is_error === true;
        const update: StepEvent = {
            type: 'step', at, id, kind: tool.kind, tool: tool.name, status: failed ? 'failed' : 'done', subagent,
        };
        if (tool.cwd) { update.cwd = tool.cwd; }
        if (failed && neverRan(tool, block)) { update.notRun = true; }
        if (result) {
            if (tool.kind === 'delegate' && str(result.agentId)) {
                this.agentCalls.set(String(result.agentId), id);
            }
            applyToolResult(update, tool, result);
        }
        this.tools.delete(id);
        return update;
    }

    private assistantEntry(message: Json, at: number, subagent: boolean, cwd: string | undefined): AgentTraceEvent[] {
        const events: AgentTraceEvent[] = [];
        const id = str(message.id) ?? null;
        const sameMessage = id !== null && id === this.lastMessage;
        if (!this.turnOpen && !subagent && !sameMessage) { events.push(this.openAnsweredTurn(at)); }
        for (const block of blocksOf(message, 'tool_use')) {
            const call = str(block.id);
            const name = str(block.name) ?? 'tool';
            if (!call) {
                continue;
            }
            const input = asRecord(block.input) ?? {};
            const step = this.toolStep(call, name, input, at, subagent);
            this.tools.set(call, { name, kind: step.kind, command: step.command, cwd });
            if (cwd) { step.cwd = cwd; }
            events.push(step);
        }
        if (message.stop_reason === 'end_turn' && !subagent && this.turnOpen) {
            this.turnOpen = false;
            this.lastMessage = id;
            events.push({ type: 'turn-end', at, stopReason: 'end_turn' });
        }
        return events;
    }

    /** The answer to a slash command opens its turn; a transcript picked up mid-session (or resumed) opens an unnamed one. */
    private openAnsweredTurn(at: number): AgentTraceEvent {
        this.turnOpen = true;
        const prompt = this.pendingCommand ?? '';
        this.pendingCommand = null;
        return { type: 'turn-start', at, prompt };
    }

    private toolStep(id: string, name: string, input: Json, at: number, subagent: boolean): StepEvent {
        const { kind, locations, title, command, created, deleted } = toolCallShape(name, input);
        const { added, removed } = editLineCounts(name, input);
        const step: StepEvent = {
            type: 'step', at, id, kind, tool: name, title, status: 'running', subagent,
        };
        applyMcpTool(step, name);
        if (kind === 'delegate') {
            const label = str(input.description) ?? str(input.subagent_type);
            step.spawns = label ? { id, label } : { id };
        }
        if (locations.length > 0) { step.locations = locations; }
        if (command) { step.command = command; }
        if (created) { step.created = created; }
        if (deleted) { step.deleted = deleted; }
        if (added !== undefined) { step.added = added; }
        if (removed !== undefined) { step.removed = removed; }
        return step;
    }
}

/** Parses a whole transcript. */
export function parseClaudeCodeTranscript(text: string): { events: AgentTraceEvent[]; sessionId: string | null; cwd: string | null } {
    const parser = new ClaudeCodeTranscriptParser();
    const events: AgentTraceEvent[] = [];
    for (const line of text.split(/\r?\n/)) {
        events.push(...parser.pushLine(line));
    }
    return { events, sessionId: parser.sessionId, cwd: parser.cwd };
}

/**
 * Claude Code's folder name for a working directory: every character that is
 * not a letter or digit becomes `-` (`/home/a/Code-XR` -> `-home-a-Code-XR`,
 * `C:\Users\A\x` -> `C--Users-A-x`).
 */
export function encodeClaudeProjectDir(cwd: string): string {
    return cwd.replace(/[^A-Za-z0-9]/g, '-');
}
