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
import { MAIN_ACTOR_ID, type AgentStepKind, type AgentTraceEvent, type AgentTraceLocation } from './agentFlowModels';
import { endedCommands, wasStopped } from './backgroundCommands';
import { applyResultText, applyToolResult, isInBackground, type StepEvent, type ToolUse } from './claudeToolResults';
import { FileTexts, editedLineCounts, type LineCounts } from './fileTexts';
import { classifyShellCommand } from './shellCommandClassifier';
import { lineCount } from './lineTouches';
import { mcpServersOfToolNames, parseMcpToolName } from './mcpServers';
import { asRecord, parseRecord, type JsonRecord as Json } from '../common/jsonRecord';

const PROMPT_LABEL_MAX = 160;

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

/** The content blocks of a message that have the given type. */
function blocksOf(message: Json, type: string): Json[] {
    const blocks: Json[] = [];
    for (const raw of Array.isArray(message.content) ? message.content : []) {
        const block = asRecord(raw);
        if (block?.type === type) { blocks.push(block); }
    }
    return blocks;
}

/** Lines an Edit, MultiEdit or Write adds and removes, when the input says. */
function editLineCounts(name: string, input: Json): { added?: number; removed?: number } {
    if (name === 'Write') {
        return { added: lineCount(input.content) };
    }
    return editedLineCounts(name, input) ?? {};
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
function applyCommand(shape: ToolCallShape, command: string, cwd: string | undefined): void {
    shape.command = command;
    const classified = classifyShellCommand(command, cwd);
    shape.kind = classified.kind;
    for (const path of classified.paths) { shape.locations.push({ path }); }
    if (classified.created?.length) { shape.created = classified.created; }
    if (classified.deleted?.length) { shape.deleted = classified.deleted; }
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

function toolCallShape(name: string, input: Json, cwd: string | undefined): ToolCallShape {
    const shape: ToolCallShape = { kind: claudeToolKind(name), locations: [], title: name };
    applyFilePath(shape, name, input);
    if (shape.kind === 'search') { applySearch(shape, name, input); }
    const command = shape.kind === 'execute' ? str(input.command) : undefined;
    if (command) { applyCommand(shape, command, cwd); }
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
    /** The files as a sub-agent read and left them: its answers have no patch. */
    private readonly texts = new FileTexts();
    private turnOpen = false;
    private lastAt = 0;
    /** When the agent last did something: a turn that nobody closed ended there, not at the next prompt. */
    private activeAt = 0;
    /** Calls whose command goes on in the background. */
    private readonly background = new Map<string, ToolUse>();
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
        this.sessionId ??= str(entry.sessionId) ?? null;
        this.cwd ??= str(entry.cwd) ?? null;
        const message = asRecord(entry.message);
        if (!message) { return this.noticeEntry(entry, at); }
        // A notice can be written before older messages: only these move the clock.
        this.lastAt = at;
        const subagent = entry.isSidechain === true || this.actor !== undefined;
        const events = this.entryEvents(entry, message, at, subagent);
        const actor = this.actorOf(entry);
        if (actor && actor !== MAIN_ACTOR_ID) {
            this.assignActor(events, actor);
        }
        return events;
    }

    /** An entry that is no message of anybody. */
    private noticeEntry(entry: Json, at: number): AgentTraceEvent[] {
        if (entry.type === 'queue-operation') { return this.commandEnds(entry.content, at); }
        return entry.type === 'attachment' ? this.attachmentEntry(asRecord(entry.attachment), at) : [];
    }

    private entryEvents(entry: Json, message: Json, at: number, subagent: boolean): AgentTraceEvent[] {
        if (entry.type === 'user') { return this.userEntry(entry, message, at, subagent); }
        if (entry.type === 'assistant') {
            this.activeAt = at;
            // No more tries: a usage limit, or a service that does not answer. It writes no end of turn.
            if (entry.isApiErrorMessage === true && !subagent) { return this.closeTurn(at, 'error'); }
            return this.assistantEntry(message, at, subagent, str(entry.cwd));
        }
        return [];
    }

    /**
     * Claude Code records which MCP servers it loaded as attachments: the
     * servers that sent instructions (`mcp_instructions_delta`) and every
     * deferred `mcp__<server>__<tool>` it can call (`deferred_tools_delta`).
     * A sub-agent inherits its parent's servers: only the session's own count.
     */
    private attachmentEntry(attachment: Json | null, at: number): AgentTraceEvent[] {
        if (attachment?.type === 'queued_command') { return this.commandEnds(attachment.prompt, at); }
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

    /** The notice that a background command ended completes its step. It comes up to three times: only the first counts. */
    private commandEnds(notice: unknown, at: number): AgentTraceEvent[] {
        if (this.background.size === 0 || typeof notice !== 'string') { return []; }
        return endedCommands(notice).flatMap(({ id, exitCode, ...end }): StepEvent[] => {
            const tool = this.background.get(id);
            if (!tool) { return []; }
            this.background.delete(id);
            if (wasStopped(tool.command, exitCode)) { return []; }
            return [{ type: 'step', at, id, kind: tool.kind, tool: tool.name, ...end, ...(tool.cwd ? { cwd: tool.cwd } : {}), ...(exitCode === undefined ? {} : { exitCode }) }];
        });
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
        this.activeAt = at;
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
            return this.closeTurn(this.activeAt);
        }
        const typed = text.replace(WRAPPED_CONTEXT, ' ').replace(/\s+/g, ' ').trim();
        if (typed.startsWith(INTERRUPTED)) { return this.closeTurn(at, 'cancelled'); }
        if (!typed || isSyntheticPrompt(typed)) { return this.commandEnds(text, at); }
        const events = this.closeTurn(this.activeAt);
        this.activeAt = at;
        this.turnOpen = true;
        this.pendingCommand = null;
        const prompt = typed.slice(0, PROMPT_LABEL_MAX);
        this.firstPrompt ??= prompt;
        events.push({ type: 'turn-start', at, prompt });
        return events;
    }

    /** The end of the open turn; nothing when none is open. */
    private closeTurn(at: number, stopReason?: string): AgentTraceEvent[] {
        if (!this.turnOpen) { return []; }
        this.turnOpen = false;
        return [stopReason ? { type: 'turn-end', at, stopReason } : { type: 'turn-end', at }];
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
        const text = promptText(block.content) ?? '';
        applyResultText(update, tool, text, result);
        if (result) {
            applyToolResult(update, tool, result);
            this.rememberAgent(id, tool, result);
        } else if (!failed) {
            Object.assign(update, this.changedLines(tool, text));
        }
        if (isInBackground(tool, result)) { this.background.set(id, tool); }
        this.tools.delete(id);
        return update;
    }

    /** A result without a record: the lines it changed, from the texts of the calls. */
    private changedLines({ name, path, input }: ToolUse, answer: string): LineCounts | null {
        return path && input ? this.texts.done(name, path, input, answer) : null;
    }

    /** The result of an Agent call says the id its sub-agent writes under. */
    private rememberAgent(call: string, tool: ToolUse, result: Json): void {
        const agentId = tool.kind === 'delegate' ? str(result.agentId) : undefined;
        if (agentId) { this.agentCalls.set(agentId, call); }
    }

    private assistantEntry(message: Json, at: number, subagent: boolean, cwd: string | undefined): AgentTraceEvent[] {
        const events: AgentTraceEvent[] = [];
        if (!this.turnOpen && !subagent && this.opensTurn(message)) { events.push(this.openAnsweredTurn(at)); }
        for (const block of blocksOf(message, 'tool_use')) {
            const step = this.toolCall(block, at, subagent, cwd);
            if (step) { events.push(step); }
        }
        if (message.stop_reason === 'end_turn' && !subagent) {
            const end = this.closeTurn(at, 'end_turn');
            if (end.length > 0) { this.lastMessage = str(message.id) ?? null; }
            events.push(...end);
        }
        return events;
    }

    /**
     * With no prompt, an answer opens a turn when it answers a command or does
     * something. Only words (to the notice that a background task ended) are
     * no turn of anybody.
     */
    private opensTurn(message: Json): boolean {
        return !this.isLastMessage(message) && (this.pendingCommand !== null || blocksOf(message, 'tool_use').length > 0);
    }

    /** Another block of the message that ended the last turn. */
    private isLastMessage(message: Json): boolean {
        return this.lastMessage !== null && message.id === this.lastMessage;
    }

    /** A call opens a step, remembered until its result comes. */
    private toolCall(block: Json, at: number, subagent: boolean, cwd: string | undefined): StepEvent | null {
        const id = str(block.id);
        if (!id) { return null; }
        const name = str(block.name) ?? 'tool';
        const input = asRecord(block.input) ?? {};
        const step = this.toolStep(id, name, input, at, subagent, cwd);
        this.tools.set(id, { name, kind: step.kind, command: step.command, cwd, path: step.locations?.[0]?.path, input });
        if (cwd) { step.cwd = cwd; }
        return step;
    }

    /** The answer to a slash command opens its turn; a transcript picked up mid-session (or resumed) opens an unnamed one. */
    private openAnsweredTurn(at: number): AgentTraceEvent {
        this.turnOpen = true;
        const prompt = this.pendingCommand ?? '';
        this.pendingCommand = null;
        return { type: 'turn-start', at, prompt };
    }

    private toolStep(id: string, name: string, input: Json, at: number, subagent: boolean, cwd: string | undefined): StepEvent {
        const { kind, locations, title, command, created, deleted } = toolCallShape(name, input, cwd);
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
