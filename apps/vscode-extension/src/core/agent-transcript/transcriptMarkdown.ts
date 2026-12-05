/**
 * #538 (O35): an agent chat as a Markdown document, to share or archive it.
 *
 * The document has the chat's title, the agent, when it started and last
 * moved, then each message in order (the person's under "You", the agent's
 * under its name), every tool call summarised in one line, and at the end the
 * list of files the agent edited. The agent's thinking is left out, as is any
 * tool output: an export is the conversation, not a log.
 *
 * Pure and host-neutral: no `vscode`, no Node, no DOM and no runtime imports.
 * The types are structural (the Code-XR IDE's `AgentSessionState` fits), the
 * labels come from the host's language, and the host writes the file.
 */

/** What the export reads of a transcript item. */
export interface ExportTranscriptItem {
    readonly kind: string;
    readonly text?: string;
    readonly at?: string;
    readonly attachments?: readonly string[];
    readonly images?: readonly unknown[];
    readonly title?: string;
    readonly toolKind?: string;
    readonly toolName?: string;
    readonly status?: string;
    readonly locations?: readonly { readonly path: string; readonly line?: number }[];
    readonly content?: readonly { readonly type: string; readonly path?: string }[];
    readonly level?: string;
    readonly outcome?: string;
    readonly options?: readonly { readonly id: string; readonly name: string }[];
    readonly stopReason?: string;
}

/** What the export reads of a chat. */
export interface ExportableChat {
    readonly title: string;
    readonly agentName: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    /** The project folder: paths under it are written relative to it. */
    readonly workspaceRoot: string | null;
    readonly items: readonly ExportTranscriptItem[];
}

/** Every text the document carries besides the chat's own; English by default. */
export interface TranscriptMarkdownLabels {
    readonly agent: string;
    readonly started: string;
    readonly lastActivity: string;
    readonly you: string;
    readonly attached: string;
    /** `{count}` is replaced. */
    readonly images: string;
    readonly editedFiles: string;
    readonly noEditedFiles: string;
    readonly approval: string;
    readonly toolPending: string;
    readonly toolRunning: string;
    readonly toolFailed: string;
    /** `{reason}` is replaced. */
    readonly turnEnded: string;
    readonly stopReasons: Readonly<Record<string, string>>;
    readonly exportedBy: string;
}

export const DEFAULT_TRANSCRIPT_LABELS: TranscriptMarkdownLabels = {
    agent: 'Agent',
    started: 'Started',
    lastActivity: 'Last activity',
    you: 'You',
    attached: 'Attached',
    images: '{count} image(s)',
    editedFiles: 'Edited files',
    noEditedFiles: 'The agent edited no files.',
    approval: 'Approval',
    toolPending: 'pending',
    toolRunning: 'did not finish',
    toolFailed: 'failed',
    turnEnded: 'The turn ended: {reason}.',
    stopReasons: {
        max_tokens: 'the answer reached its length limit',
        max_turn_requests: 'the agent reached its step limit',
        refusal: 'the agent refused',
        cancelled: 'stopped',
        error: 'an error',
    },
    exportedBy: 'Exported from Code-XR.',
};

export interface TranscriptMarkdownOptions {
    readonly labels?: Partial<TranscriptMarkdownLabels>;
    /** How a time is written; ISO date and minutes, in UTC, by default. */
    readonly formatDate?: (iso: string) => string;
}

const EDIT_KINDS = new Set(['edit', 'delete', 'move']);

function defaultDate(iso: string): string {
    const time = Date.parse(iso);
    return Number.isFinite(time) ? `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC` : iso;
}

/** One line: newlines and runs of whitespace become one space. */
function oneLine(text: string): string {
    return text.replace(/\s+/gu, ' ').trim();
}

/** Text that must not turn into Markdown (a title, a tool's summary). */
export function escapeInline(text: string): string {
    return oneLine(text).replace(/([\\`*_[\]<>#|~])/gu, '\\$1');
}

function isAbsolutePath(value: string): boolean {
    return value.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('\\\\');
}

/**
 * A path as the document shows it: relative to the project (forward slashes)
 * when it is inside it, else as it came. Windows paths compare without case.
 */
export function displayPath(filePath: string, root: string | null): string {
    const slashed = filePath.replace(/\\/gu, '/');
    if (!root) {
        return slashed;
    }
    const base = root.replace(/\\/gu, '/').replace(/\/+$/u, '');
    const windows = /^[A-Za-z]:\//u.test(base);
    const same = (a: string, b: string): boolean => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
    if (slashed.length > base.length + 1 && slashed[base.length] === '/' && same(slashed.slice(0, base.length), base)) {
        return slashed.slice(base.length + 1);
    }
    return slashed;
}

/** The files one tool call changed: its diffs, and the locations of an edit, delete or move. */
function toolPaths(item: ExportTranscriptItem): string[] {
    const diffs = (item.content ?? []).filter((part) => part.type === 'diff' && typeof part.path === 'string').map((part) => part.path as string);
    const locations = EDIT_KINDS.has(item.toolKind ?? '') ? (item.locations ?? []).map((location) => location.path) : [];
    return [...diffs, ...locations].filter((filePath) => filePath.trim() !== '');
}

/** Every file the agent's edit, delete and move calls touched, relative to the project, in the order first touched. */
export function editedFiles(items: readonly ExportTranscriptItem[], root: string | null): string[] {
    const seen = new Set<string>();
    for (const item of items) {
        if (item.kind !== 'tool' || item.status === 'failed') {
            continue;
        }
        for (const filePath of toolPaths(item)) {
            seen.add(displayPath(filePath, root));
        }
    }
    return [...seen];
}

/** Replaces the project folder inside a free text (a tool's title) by nothing, so it reads as a relative path. */
function relativizeText(text: string, root: string | null): string {
    if (!root || !isAbsolutePath(root)) {
        return text;
    }
    const base = root.replace(/[\\/]+$/u, '');
    const variants = new Set([base, base.replace(/\\/gu, '/'), base.replace(/\//gu, '\\')]);
    let out = text;
    for (const variant of variants) {
        out = out.split(`${variant}/`).join('').split(`${variant}\\`).join('');
    }
    return out;
}

function toolName(item: ExportTranscriptItem): string {
    const name = item.toolName ?? item.toolKind ?? 'tool';
    return name.length > 0 ? `${name[0]?.toUpperCase() ?? ''}${name.slice(1)}` : name;
}

/** The status a tool line ends with; nothing for a completed call. */
function toolStatusText(status: string | undefined, labels: TranscriptMarkdownLabels): string {
    switch (status) {
        case 'failed':
            return labels.toolFailed;
        case 'in_progress':
            return labels.toolRunning;
        case 'pending':
            return labels.toolPending;
        default:
            return '';
    }
}

/** The tool's first location, unless its title already names it. */
function toolLocation(item: ExportTranscriptItem, plainTitle: string, root: string | null): string {
    const location = item.locations?.[0];
    if (!location) {
        return '';
    }
    const shown = displayPath(location.path, root);
    if (plainTitle.replace(/\\/gu, '/').includes(shown)) {
        return '';
    }
    return ` \`${shown.replace(/`/gu, '')}${location.line !== undefined ? `:${location.line}` : ''}\``;
}

/** One tool call in one line: `- **Edit** src/a.ts (failed)`. */
export function toolSummaryLine(item: ExportTranscriptItem, root: string | null, labels: TranscriptMarkdownLabels = DEFAULT_TRANSCRIPT_LABELS): string {
    const name = toolName(item);
    let plainTitle = oneLine(relativizeText(item.title ?? '', root));
    // "Edit src/a.ts" under the name "Edit": the name is not said twice.
    if (plainTitle.toLowerCase().startsWith(`${name.toLowerCase()} `)) {
        plainTitle = plainTitle.slice(name.length + 1);
    }
    const title = plainTitle ? ` ${escapeInline(plainTitle)}` : '';
    const status = toolStatusText(item.status, labels);
    return `- **${escapeInline(name)}**${title}${toolLocation(item, plainTitle, root)}${status ? ` _(${status})_` : ''}`;
}

/** A message's text as a Markdown block; the person's lines are kept as typed. */
function block(text: string): string {
    return text.replace(/\r\n?/gu, '\n').trim();
}

/** Writes the document line by line, remembering whether the agent's heading and a tool list are open. */
class TranscriptWriter {
    readonly lines: string[] = [];
    private agentHeading = false;
    private inList = false;
    private readonly chat: ExportableChat;
    private readonly labels: TranscriptMarkdownLabels;
    private readonly formatDate: (iso: string) => string;

    // No parameter properties: the IDE runs the core with type stripping only.
    constructor(chat: ExportableChat, labels: TranscriptMarkdownLabels, formatDate: (iso: string) => string) {
        this.chat = chat;
        this.labels = labels;
        this.formatDate = formatDate;
    }

    header(): void {
        const { chat, labels } = this;
        this.lines.push(
            `# ${escapeInline(chat.title) || 'Chat'}`,
            '',
            `- **${labels.agent}:** ${escapeInline(chat.agentName)}`,
            `- **${labels.started}:** ${this.formatDate(chat.createdAt)}`,
            `- **${labels.lastActivity}:** ${this.formatDate(chat.updatedAt)}`,
        );
    }

    private paragraph(text: string): void {
        this.lines.push('', text);
        this.inList = false;
    }

    private agentTurn(): void {
        if (!this.agentHeading) {
            this.lines.push('', `### ${escapeInline(this.chat.agentName)}`);
            this.agentHeading = true;
            this.inList = false;
        }
    }

    item(item: ExportTranscriptItem): void {
        switch (item.kind) {
            case 'user':
                this.user(item);
                break;
            case 'assistant':
                this.assistant(item);
                break;
            case 'tool':
                this.tool(item);
                break;
            case 'permission':
                this.permission(item);
                break;
            case 'notice':
                this.notice(item);
                break;
            case 'turn-end':
                this.turnEnd(item);
                break;
            default:
                break;
        }
    }

    private user(item: ExportTranscriptItem): void {
        const { labels } = this;
        this.lines.push('', '---', '', `### ${labels.you}${item.at ? ` · ${this.formatDate(item.at)}` : ''}`);
        this.agentHeading = false;
        const text = block(item.text ?? '');
        if (text) {
            this.paragraph(text);
        }
        const extras: string[] = [];
        if (item.attachments && item.attachments.length > 0) {
            extras.push(`${labels.attached}: ${item.attachments.map((label) => `\`${label.replace(/`/gu, '')}\``).join(', ')}`);
        }
        if (item.images && item.images.length > 0) {
            extras.push(labels.images.replace('{count}', String(item.images.length)));
        }
        if (extras.length > 0) {
            this.paragraph(`_${extras.join(' · ')}_`);
        }
    }

    private assistant(item: ExportTranscriptItem): void {
        const text = block(item.text ?? '');
        if (text) {
            this.agentTurn();
            this.paragraph(text);
        }
    }

    private tool(item: ExportTranscriptItem): void {
        this.agentTurn();
        if (!this.inList) {
            this.lines.push('');
            this.inList = true;
        }
        this.lines.push(toolSummaryLine(item, this.chat.workspaceRoot, this.labels));
    }

    private permission(item: ExportTranscriptItem): void {
        this.agentTurn();
        const chosen = item.options?.find((option) => option.id === item.outcome)?.name ?? item.outcome;
        this.paragraph(`> **${this.labels.approval}:** ${escapeInline(relativizeText(item.title ?? '', this.chat.workspaceRoot))}${chosen ? ` → ${escapeInline(chosen)}` : ''}`);
    }

    private notice(item: ExportTranscriptItem): void {
        if (item.text) {
            this.paragraph(`> ${block(item.text).split('\n').join('\n> ')}`);
        }
    }

    private turnEnd(item: ExportTranscriptItem): void {
        if (item.stopReason && item.stopReason !== 'end_turn') {
            this.paragraph(`_${this.labels.turnEnded.replace('{reason}', this.labels.stopReasons[item.stopReason] ?? item.stopReason)}_`);
        }
    }

    footer(): void {
        const { labels } = this;
        const files = editedFiles(this.chat.items, this.chat.workspaceRoot);
        this.lines.push('', '---', '', `## ${labels.editedFiles}`, '');
        if (files.length === 0) {
            this.lines.push(`_${labels.noEditedFiles}_`);
        } else {
            this.lines.push(...files.map((file) => `- \`${file.replace(/`/gu, '')}\``));
        }
        this.lines.push('', `_${labels.exportedBy}_`, '');
    }
}

/** The chat as a Markdown document (LF line endings, a final newline). */
export function renderTranscriptMarkdown(chat: ExportableChat, options: TranscriptMarkdownOptions = {}): string {
    const labels: TranscriptMarkdownLabels = { ...DEFAULT_TRANSCRIPT_LABELS, ...options.labels, stopReasons: { ...DEFAULT_TRANSCRIPT_LABELS.stopReasons, ...options.labels?.stopReasons } };
    const writer = new TranscriptWriter(chat, labels, options.formatDate ?? defaultDate);
    writer.header();
    for (const item of chat.items) {
        writer.item(item);
    }
    writer.footer();
    return writer.lines.join('\n');
}

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;

/**
 * A file name for the export, safe on Windows, macOS and Linux: the title
 * without characters a file name cannot hold, at most 80 characters, and `.md`.
 */
export function markdownFileName(title: string): string {
    let base = Array.from(oneLine(title), (char) => (char.charCodeAt(0) < 0x20 || '<>:"/\\|?*'.includes(char) ? '-' : char)).join('')
        .replace(/-{2,}/gu, '-')
        .slice(0, 80)
        .replace(/[\s.-]+$/u, '')
        .replace(/^[\s.-]+/u, '');
    if (base === '') {
        base = 'chat';
    }
    if (RESERVED_NAMES.test(base)) {
        base = `${base}-chat`;
    }
    return `${base}.md`;
}
