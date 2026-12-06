import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseAgentCost } from '@codexr/core/agent-prompts/agentActivity';
import type {
    AuthMethod,
    AvailableCommand,
    ContentBlock,
    SessionConfigOption,
    SessionModeState,
    SessionUpdate,
    StopReason,
    ToolCallContent,
    ToolCallLocation,
    ToolCallUpdate,
} from '@agentclientprotocol/sdk';
import { MAX_PROMPT_SUGGESTION_LENGTH, MAX_PROMPT_SUGGESTIONS } from '../../shared/agentSession.ts';
import type {
    AuthMethodView,
    CompactionStatusView,
    ConfigOptionView,
    ModeView,
    PlanEntryView,
    PromptSuggestionView,
    SessionEvent,
    SlashCommandView,
    SubagentStateView,
    ToolContentView,
    ToolKind,
    ToolStatus,
    TranscriptItem,
} from '../../shared/agentSession.ts';

/**
 * AF1: the pure translation between the Agent Client Protocol (v1) and the
 * IDE's transcript model (`shared/agentSession.ts`). Every `session/update`
 * kind the agent may send becomes zero or more `SessionEvent`s; unknown kinds
 * and content the chat cannot show are dropped rather than thrown on, so a
 * newer agent never breaks an older IDE. No I/O here: the connection and the
 * service feed it, and the unit tests drive it directly.
 */

/** What a terminal the IDE runs for an agent holds right now (so a tool card shows it at once). */
export interface TerminalSnapshot {
    readonly output: string;
    readonly exitCode: number | null;
    readonly truncated: boolean;
}

export interface MappingContext {
    /** A fresh id for notices. */
    newId(): string;
    /** The output so far of a terminal the IDE runs for this session. */
    terminal?(terminalId: string): TerminalSnapshot | undefined;
}

const TOOL_KINDS: ReadonlySet<string> = new Set<ToolKind>(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other']);
const TOOL_STATUSES: ReadonlySet<string> = new Set<ToolStatus>(['pending', 'in_progress', 'completed', 'failed']);
const MAX_RAW_INPUT = 8000;

export function toolKindOf(value: unknown): ToolKind {
    return typeof value === 'string' && TOOL_KINDS.has(value) ? (value as ToolKind) : 'other';
}

function toolStatusOf(value: unknown): ToolStatus | undefined {
    return typeof value === 'string' && TOOL_STATUSES.has(value) ? (value as ToolStatus) : undefined;
}

/** #586: a `file:` URI under `root` as a workspace-relative path (forward slashes), else null. */
function workspaceFile(uri: string, root: string | null): string | null {
    if (!root || !uri.startsWith('file:')) {
        return null;
    }
    let absolute: string;
    try {
        absolute = fileURLToPath(uri);
    } catch {
        return null;
    }
    const relative = path.relative(root, absolute);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        return null;
    }
    return relative.split(path.sep).join('/');
}

/**
 * #586 (D2): an unstable `prompt_suggestions_update` as the chat's chips, or
 * null when it is malformed (ignored, never thrown on). Each suggestion's
 * `text` blocks are joined; a `resource_link` to a file of the workspace
 * (`root`) becomes a file mention and its path stands in the text, any other
 * link stays a Markdown link. Other block types (we advertise none) and
 * suggestions left empty are dropped. An empty list withdraws the chips.
 */
export function mapPromptSuggestions(update: unknown, root: string | null): PromptSuggestionView[] | null {
    const list = update && typeof update === 'object' ? (update as { suggestions?: unknown }).suggestions : undefined;
    if (!Array.isArray(list)) {
        return null;
    }
    const out: PromptSuggestionView[] = [];
    for (const suggestion of list) {
        const prompt = suggestion && typeof suggestion === 'object' ? (suggestion as { prompt?: unknown }).prompt : undefined;
        if (!Array.isArray(prompt)) {
            continue;
        }
        let text = '';
        const files: string[] = [];
        for (const block of prompt as unknown[]) {
            const record = block && typeof block === 'object' ? (block as Record<string, unknown>) : {};
            if (record['type'] === 'text' && typeof record['text'] === 'string') {
                text += record['text'];
            } else if (record['type'] === 'resource_link' && typeof record['uri'] === 'string') {
                const file = workspaceFile(record['uri'], root);
                const name = typeof record['name'] === 'string' ? record['name'] : record['uri'];
                if (file) {
                    text += file;
                    if (!files.includes(file)) {
                        files.push(file);
                    }
                } else {
                    text += `[${typeof record['title'] === 'string' ? record['title'] : name}](${record['uri']})`;
                }
            }
        }
        const trimmed = text.trim().slice(0, MAX_PROMPT_SUGGESTION_LENGTH);
        if (trimmed) {
            out.push({ text: trimmed, ...(files.length > 0 ? { files } : {}) });
        }
        if (out.length >= MAX_PROMPT_SUGGESTIONS) {
            break;
        }
    }
    return out;
}

/** A content block as chat text: text as is, links as Markdown links, anything else as a short placeholder. */
export function contentBlockText(block: ContentBlock): string {
    switch (block.type) {
        case 'text':
            return block.text;
        case 'resource_link':
            return `[${block.title ?? block.name}](${block.uri})`;
        case 'resource':
            return 'text' in block.resource ? block.resource.text : `[${block.resource.uri}]`;
        case 'image':
            return '[image]';
        case 'audio':
            return '[audio]';
        default:
            return '';
    }
}

export function mapToolContent(content: readonly ToolCallContent[], ctx: MappingContext): ToolContentView[] {
    const views: ToolContentView[] = [];
    for (const item of content) {
        if (item.type === 'content') {
            const text = contentBlockText(item.content);
            if (text) {
                views.push({ type: 'text', text });
            }
        } else if (item.type === 'diff') {
            views.push({ type: 'diff', path: item.path, oldText: item.oldText ?? null, newText: item.newText });
        } else if (item.type === 'terminal') {
            const snapshot = ctx.terminal?.(item.terminalId);
            views.push({
                type: 'terminal',
                terminalId: item.terminalId,
                output: snapshot?.output ?? '',
                exitCode: snapshot?.exitCode ?? null,
                ...(snapshot?.truncated ? { truncated: true } : {}),
            });
        }
    }
    return views;
}

function mapLocations(locations: readonly ToolCallLocation[]): { path: string; line?: number }[] {
    return locations.map((location) => (typeof location.line === 'number' ? { path: location.path, line: location.line } : { path: location.path }));
}

/** The tool's raw input as compact JSON for the expanded card, capped. */
export function rawInputText(value: unknown): string | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    let text: string;
    try {
        text = typeof value === 'string' ? value : JSON.stringify(value);
    } catch {
        return undefined;
    }
    return text.length > MAX_RAW_INPUT ? `${text.slice(0, MAX_RAW_INPUT)}...` : text;
}

/**
 * What Claude Code's adapter stamps on a tool update's `_meta.claudeCode`: the
 * tool's own name (`Agent`, `Read`...) and, for a call a sub-agent made, the
 * Agent/Task call it belongs to. Agent Flow needs both to draw sub-agents.
 */
export function claudeCodeToolMeta(meta: unknown): { toolName?: string; parentToolUseId?: string } {
    const claudeCode = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).claudeCode : undefined;
    if (!claudeCode || typeof claudeCode !== 'object') {
        return {};
    }
    const { toolName, parentToolUseId } = claudeCode as Record<string, unknown>;
    return {
        ...(typeof toolName === 'string' && toolName ? { toolName } : {}),
        ...(typeof parentToolUseId === 'string' && parentToolUseId ? { parentToolUseId } : {}),
    };
}

/** A `tool_call` or `tool_call_update` (also the `toolCall` of a permission request) as a `tool` event. */
export function toolEvent(update: ToolCallUpdate, ctx: MappingContext, isNew: boolean): Extract<SessionEvent, { type: 'tool' }> {
    const status = toolStatusOf(update.status);
    const rawInput = rawInputText(update.rawInput);
    return {
        type: 'tool',
        id: update.toolCallId,
        ...(typeof update.title === 'string' && update.title ? { title: update.title } : {}),
        ...(update.kind ? { toolKind: toolKindOf(update.kind) } : isNew ? { toolKind: 'other' as const } : {}),
        ...(status ? { status } : isNew ? { status: 'pending' as const } : {}),
        ...(update.locations ? { locations: mapLocations(update.locations) } : {}),
        ...(update.content ? { content: mapToolContent(update.content, ctx) } : {}),
        ...(rawInput !== undefined ? { rawInput } : {}),
        ...claudeCodeToolMeta(update._meta),
    };
}

export function mapCommands(commands: readonly AvailableCommand[]): SlashCommandView[] {
    return commands.map((command) => ({
        name: command.name,
        description: command.description,
        ...(command.input && typeof command.input.hint === 'string' ? { hint: command.input.hint } : {}),
    }));
}

export function mapModes(modes: SessionModeState): { current: string; available: ModeView[] } {
    return {
        current: modes.currentModeId,
        available: modes.availableModes.map((mode) => ({ id: mode.id, name: mode.name, ...(mode.description ? { description: mode.description } : {}) })),
    };
}

/** Config options the chat shows as pickers. A boolean option becomes an On / Off choice (`true` / `false`). */
export function mapConfigOptions(options: readonly SessionConfigOption[]): ConfigOptionView[] {
    const views: ConfigOptionView[] = [];
    for (const option of options) {
        const base = { id: option.id, name: option.name, ...(option.category ? { category: option.category } : {}) };
        if (option.type === 'boolean') {
            views.push({ ...base, current: String(option.currentValue), values: [{ id: 'true', name: 'On' }, { id: 'false', name: 'Off' }] });
            continue;
        }
        if (option.type !== 'select') {
            continue;
        }
        const values: { id: string; name: string; description?: string }[] = [];
        for (const entry of option.options) {
            const group = 'group' in entry ? entry.options : [entry];
            for (const value of group) {
                values.push({ id: value.value, name: value.name, ...(value.description ? { description: value.description } : {}) });
            }
        }
        views.push({ ...base, current: option.currentValue, values });
    }
    return views;
}

function noticeLevel(severity: string): 'info' | 'warning' | 'error' {
    return severity === 'warning' || severity === 'error' ? severity : 'info';
}

/** One `session/update` as the events that change the transcript. */
export function mapSessionUpdate(update: SessionUpdate, ctx: MappingContext): SessionEvent[] {
    switch (update.sessionUpdate) {
        case 'agent_message_chunk': {
            const text = contentBlockText(update.content);
            return text ? [{ type: 'assistant-chunk', text }] : [];
        }
        case 'agent_thought_chunk': {
            const text = contentBlockText(update.content);
            return text ? [{ type: 'thought-chunk', text }] : [];
        }
        case 'tool_call':
            return [toolEvent(update, ctx, true)];
        case 'tool_call_update':
            return [toolEvent(update, ctx, false)];
        case 'plan':
            return [{ type: 'plan', entries: update.entries.map((entry): PlanEntryView => ({ content: entry.content, priority: entry.priority, status: entry.status })) }];
        case 'available_commands_update':
            return [{ type: 'commands', commands: mapCommands(update.availableCommands) }];
        case 'current_mode_update':
            return [{ type: 'modes', current: update.currentModeId }];
        case 'config_option_update':
            return [{ type: 'config', options: mapConfigOptions(update.configOptions) }];
        case 'session_info_update':
            return typeof update.title === 'string' && update.title.trim() ? [{ type: 'title', title: update.title.trim() }] : [];
        case 'usage_update': {
            // #523: the session's cumulative cost, when the agent reports one.
            const cost = parseAgentCost(update.cost);
            return [{ type: 'usage', used: update.used, size: update.size, ...(cost ? { cost } : {}) }];
        }
        case 'notice': {
            const text = update.description ? `${update.title}: ${update.description}` : update.title;
            return [{ type: 'notice', id: ctx.newId(), level: noticeLevel(update.severity), text }];
        }
        case 'subagent_update': {
            const event = subagentEvent(update);
            return event ? [event] : [];
        }
        case 'compaction_update': {
            const event = compactionEvent(update);
            return event ? [event] : [];
        }
        case 'compaction_summary_chunk': {
            const id = compactionIdOf(update.compactionId);
            const text = update.content && typeof update.content === 'object' ? contentBlockText(update.content) : '';
            return id && text ? [{ type: 'compaction-chunk', id, text }] : [];
        }
        default:
            // user_message_chunk (the IDE records the person's messages itself), plan_update and
            // session messages (capabilities the IDE does not advertise), and any kind a newer
            // protocol adds.
            return [];
    }
}

// ---- #587: subagents and #588: compaction -----------------------------------

const MAX_LABEL = 200;
const SUBAGENT_STATES: ReadonlySet<string> = new Set<SubagentStateView>(['running', 'requires_action', 'idle', 'unknown']);
const COMPACTION_STATUSES: ReadonlySet<string> = new Set<CompactionStatusView>(['in_progress', 'completed', 'failed', 'cancelled']);

/** A patch field: absent stays absent (unchanged), `null` or an empty string clears, text is trimmed and capped. */
function patchText(value: unknown): string | null | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== 'string' || !value.trim()) {
        return value === null || typeof value === 'string' ? null : undefined;
    }
    const text = value.replace(/\s+/g, ' ').trim();
    return text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 3)}...` : text;
}

/**
 * #587: a `subagent_update` as a `subagent` event, with ACP's patch
 * semantics kept (absent: unchanged, `null`: cleared). An unrecognised state
 * is `unknown`; the Stop button needs the child's own `capabilities.cancel`.
 */
export function subagentEvent(update: unknown): Extract<SessionEvent, { type: 'subagent' }> | null {
    if (!update || typeof update !== 'object') {
        return null;
    }
    const record = update as Record<string, unknown>;
    const sessionId = record['sessionId'];
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 500) {
        return null;
    }
    const title = patchText(record['title']);
    const description = patchText(record['description']);
    let state: Extract<SessionEvent, { type: 'subagent' }>['state'];
    const rawState = record['state'];
    if (rawState === null) {
        state = null;
    } else if (rawState && typeof rawState === 'object') {
        const work = rawState as Record<string, unknown>;
        const name = typeof work['state'] === 'string' && SUBAGENT_STATES.has(work['state']) ? (work['state'] as SubagentStateView) : 'unknown';
        const stopReason = name === 'idle' && typeof work['stopReason'] === 'string' && work['stopReason'] ? work['stopReason'].slice(0, 64) : undefined;
        state = { state: name, ...(stopReason ? { stopReason } : {}) };
    }
    let canCancel: boolean | undefined;
    const capabilities = record['capabilities'];
    if (capabilities === null) {
        canCancel = false;
    } else if (capabilities && typeof capabilities === 'object') {
        const cancel = (capabilities as Record<string, unknown>)['cancel'];
        canCancel = !!cancel && typeof cancel === 'object';
    }
    return {
        type: 'subagent',
        sessionId,
        ...(title !== undefined ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(state !== undefined ? { state } : {}),
        ...(canCancel !== undefined ? { canCancel } : {}),
    };
}

function compactionIdOf(value: unknown): string | null {
    return typeof value === 'string' && value && value.length <= 500 ? value : null;
}

/** #588: a `compaction_update` as a `compaction` event (`summary` replaces, `null` or `[]` clears). */
export function compactionEvent(update: unknown): Extract<SessionEvent, { type: 'compaction' }> | null {
    if (!update || typeof update !== 'object') {
        return null;
    }
    const record = update as Record<string, unknown>;
    const id = compactionIdOf(record['compactionId']);
    if (!id) {
        return null;
    }
    const status = typeof record['status'] === 'string' && COMPACTION_STATUSES.has(record['status']) ? (record['status'] as CompactionStatusView) : undefined;
    let summary: string | null | undefined;
    if (record['summary'] === null) {
        summary = null;
    } else if (Array.isArray(record['summary'])) {
        summary = record['summary']
            .filter((block): block is ContentBlock => !!block && typeof block === 'object')
            .map((block) => contentBlockText(block))
            .filter(Boolean)
            .join('\n\n');
    }
    const error = record['error'] === null ? null : typeof record['error'] === 'string' && record['error'] ? record['error'].slice(0, 2000) : undefined;
    return {
        type: 'compaction',
        id,
        ...(status ? { status } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(error !== undefined ? { error } : {}),
    };
}

type StopReasonView = Extract<TranscriptItem, { kind: 'turn-end' }>['stopReason'];
const STOP_REASONS: ReadonlySet<string> = new Set<StopReason>(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled']);

export function stopReasonOf(value: unknown): StopReasonView {
    return typeof value === 'string' && STOP_REASONS.has(value) ? (value as StopReasonView) : 'end_turn';
}

// ---- Authentication ---------------------------------------------------------

/** A login method as the agent advertised it, with what the IDE needs to run it. */
export interface AuthMethodSpec {
    readonly view: AuthMethodView;
    /** Terminal methods: the arguments to run the agent's own command with. */
    readonly args?: readonly string[];
    /** Terminal methods: a different command to run (the `terminal-auth` hint). */
    readonly command?: string;
    readonly env?: Readonly<Record<string, string>>;
}

function stringArray(value: unknown): string[] | undefined {
    return Array.isArray(value) && value.every((item) => typeof item === 'string') ? (value as string[]) : undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const entries = Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
    return Object.fromEntries(entries);
}

/**
 * #297: the environment variables an agent reads its provider's key from.
 * Codex reads `CODEX_API_KEY` before `OPENAI_API_KEY`, so both are set.
 */
export const API_KEY_ENV: Readonly<Record<string, readonly string[]>> = {
    openai: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
    google: ['GEMINI_API_KEY'],
    anthropic: ['ANTHROPIC_API_KEY'],
};

/**
 * The agent's `authMethods`: `type: "terminal"` (or a `terminal-auth` hint in
 * `_meta`) runs the agent's own login in a terminal, an environment-variable
 * method needs a key in the agent's environment, anything else is handled by
 * the agent itself through `authenticate`.
 */
export function mapAuthMethods(methods: readonly AuthMethod[] | readonly unknown[] | undefined): AuthMethodSpec[] {
    const specs: AuthMethodSpec[] = [];
    for (const raw of methods ?? []) {
        if (!raw || typeof raw !== 'object') {
            continue;
        }
        const method = raw as Record<string, unknown>;
        if (typeof method['id'] !== 'string' || typeof method['name'] !== 'string') {
            continue;
        }
        const meta = method['_meta'] && typeof method['_meta'] === 'object' ? (method['_meta'] as Record<string, unknown>) : {};
        const hint = meta['terminal-auth'] && typeof meta['terminal-auth'] === 'object' ? (meta['terminal-auth'] as Record<string, unknown>) : null;
        const declared = method['type'];
        // #297: Codex and Gemini CLI mark their key method with `_meta["api-key"].provider`.
        const keyMeta = meta['api-key'] && typeof meta['api-key'] === 'object' ? (meta['api-key'] as Record<string, unknown>) : null;
        const provider = typeof keyMeta?.['provider'] === 'string' && Object.hasOwn(API_KEY_ENV, keyMeta['provider']) ? keyMeta['provider'] : null;
        const type: AuthMethodView['type'] = declared === 'terminal' || hint ? 'terminal' : provider ? 'api-key' : declared === 'env_var' || declared === 'env' ? 'env' : 'agent';
        const view: AuthMethodView = {
            id: method['id'],
            name: method['name'],
            type,
            ...(type === 'api-key' && provider ? { provider } : {}),
            ...(typeof method['description'] === 'string' && method['description'] ? { description: method['description'] } : {}),
        };
        const args = stringArray(method['args']) ?? stringArray(hint?.['args']);
        const env = stringRecord(method['env']) ?? stringRecord(hint?.['env']);
        const command = typeof hint?.['command'] === 'string' ? hint['command'] : undefined;
        specs.push({ view, ...(args ? { args } : {}), ...(env ? { env } : {}), ...(command ? { command } : {}) });
    }
    return specs;
}

/** JSON-RPC `-32000` is ACP's "authentication required"; some agents only say it in words. */
export function isAuthRequiredError(error: unknown): boolean {
    if (error && typeof error === 'object' && (error as { code?: unknown }).code === -32000) {
        return true;
    }
    const message = errorMessage(error);
    return /authenticat|not logged in|log ?in required|sign ?in required|please (log|sign) ?in|unauthori[sz]ed/i.test(message);
}

export function errorMessage(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
        return (error as { message: string }).message;
    }
    return String(error);
}

// ---- Prompts and files ------------------------------------------------------

/** An attachment after the main process resolved and read it. */
export type ResolvedAttachment =
    | { readonly kind: 'file'; readonly absolutePath: string; readonly relativePath: string; readonly text: string | null }
    | { readonly kind: 'selection'; readonly absolutePath: string; readonly relativePath: string; readonly startLine?: number; readonly endLine?: number; readonly text: string };

/** The label the transcript shows for an attachment, as the chat's composer writes it. */
export function attachmentLabel(attachment: { readonly kind: 'file' | 'selection'; readonly path: string; readonly startLine?: number; readonly endLine?: number }): string {
    return attachment.kind === 'selection' && attachment.startLine !== undefined
        ? `${attachment.path}:${attachment.startLine}-${attachment.endLine ?? attachment.startLine}`
        : attachment.path;
}

/** #522: what a message carries besides files and selections, already resolved and capped. */
export interface PromptExtras {
    /** Context mentions as formatted blocks (`fitContextBlocks`), in order. */
    readonly contexts?: readonly { readonly label: string; readonly text: string }[];
    /** Images, only ever given for an agent that advertises `promptCapabilities.image`. */
    readonly images?: readonly { readonly mimeType: string; readonly data: string }[];
}

/**
 * The `session/prompt` content: the message, then each file as an embedded
 * text resource (when the agent accepts embedded context and the IDE could
 * read it) or a `resource_link`, then each selection as text naming its lines,
 * then (#522) each context mention as a text block and each image as an image block.
 */
export function buildPromptBlocks(text: string, attachments: readonly ResolvedAttachment[], embeddedContext: boolean, extras: PromptExtras = {}): ContentBlock[] {
    const blocks: ContentBlock[] = [{ type: 'text', text }];
    for (const attachment of attachments) {
        const uri = pathToFileURL(attachment.absolutePath).href;
        if (attachment.kind === 'file') {
            if (embeddedContext && attachment.text !== null) {
                blocks.push({ type: 'resource', resource: { uri, text: attachment.text, mimeType: 'text/plain' } });
            } else {
                blocks.push({ type: 'resource_link', uri, name: path.basename(attachment.absolutePath) });
            }
            continue;
        }
        const lines = attachment.startLine !== undefined ? ` (lines ${attachment.startLine}-${attachment.endLine ?? attachment.startLine})` : '';
        blocks.push({ type: 'text', text: `Selection from ${attachment.absolutePath}${lines}:\n\`\`\`\n${attachment.text}\n\`\`\`` });
    }
    for (const context of extras.contexts ?? []) {
        blocks.push({ type: 'text', text: context.text });
    }
    for (const image of extras.images ?? []) {
        blocks.push({ type: 'image', mimeType: image.mimeType, data: image.data });
    }
    return blocks;
}

/** `fs/read_text_file`'s `line` (1-based) and `limit`. */
export function sliceLines(text: string, line?: number | null, limit?: number | null): string {
    if ((line === undefined || line === null) && (limit === undefined || limit === null)) {
        return text;
    }
    const lines = text.split('\n');
    const start = Math.max(0, (line ?? 1) - 1);
    const end = limit === undefined || limit === null ? lines.length : start + Math.max(0, limit);
    return lines.slice(start, end).join('\n');
}
