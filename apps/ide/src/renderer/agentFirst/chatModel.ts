import { sceneNoteLabel } from '@codexr/core/agent-prompts/sceneNotes';
import { pageElementLabel } from '@codexr/core/agent-prompts/pageElements';
import { startsTurn, type AgentSessionState, type PromptAttachment, type PromptCommandView, type SlashCommandView, type TranscriptItem } from '../../shared/agentSession.ts';
import type { ChatAttachment } from '../../shared/agents.ts';
import { CONTEXT_BUDGET_CHARS, contextMentionLabel, findContextMentions, MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES, PROMPT_IMAGE_TYPES } from '@codexr/core/agent-prompts/contextMentions';
import { matchPromptCommand, type PromptPlaceholder } from '@codexr/core/agent-prompts/promptLibrary';
import { reviewLines } from '@codexr/core/agent-review/hunkReview';
import { diffLines } from '../../shared/lineDiff.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';

/**
 * Pure helpers of the agent-first chat (AF3): what the composer suggests,
 * how a tool card summarises itself, how a diff is drawn as lines. No DOM, so
 * they are unit-tested in Node and the chat view stays a thin renderer.
 */

/** The slash commands that match what the person typed (`/` at the start of the message). */
export function slashSuggestions(text: string, commands: readonly SlashCommandView[], limit = 8): SlashCommandView[] {
    const match = /^\/([\w:.-]*)$/.exec(text);
    if (!match) {
        return [];
    }
    const typed = (match[1] ?? '').toLowerCase();
    return commands
        .filter((command) => command.name.toLowerCase().startsWith(typed))
        .slice(0, limit);
}

/** A tool card's one-line status for screen readers and the collapsed card. */
export function toolStatusLabel(status: Extract<TranscriptItem, { kind: 'tool' }>['status']): string {
    switch (status) {
        case 'pending':
            return t('chat.tool.pending');
        case 'in_progress':
            return t('chat.tool.inProgress');
        case 'completed':
            return t('chat.tool.completed');
        case 'failed':
            return t('chat.tool.failed');
    }
}

/** SVG path data (24x24) per tool kind. */
export const TOOL_ICONS: Readonly<Record<Extract<TranscriptItem, { kind: 'tool' }>['toolKind'], string>> = {
    read: 'M4 4h11l5 5v11H4zM14 4v6h6',
    edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
    delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
    move: 'M4 12h14M13 6l6 6-6 6',
    search: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM15.5 15.5L21 21',
    execute: 'M4 5h16v14H4zM7 9l3 3-3 3M12 15h5',
    think: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5V16h8v-2.5A6 6 0 0 0 12 3z',
    fetch: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
    switch_mode: 'M7 7h13M17 4l3 3-3 3M17 17H4M7 14l-3 3 3 3',
    other: 'M12 8v4M12 16h.01M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z',
};

export type DiffLine = { readonly kind: 'context' | 'add' | 'remove' | 'gap'; readonly text: string };

/**
 * The lines of a compact unified diff: changed lines with `context` lines
 * around them, and a `gap` line where unchanged lines are skipped. Capped so
 * a rewritten 5,000-line file does not freeze the chat.
 */
export function diffLinesForCard(oldText: string | null, newText: string, context = 2, maxLines = 400): DiffLine[] {
    const before = oldText ?? '';
    const lines: DiffLine[] = [];
    if (oldText === null) {
        for (const text of reviewLines(newText)) {
            lines.push({ kind: 'add', text });
        }
        return cap(lines, maxLines);
    }
    const original = reviewLines(before);
    const hunks = diffLines(before, newText);
    let cursor = 0;
    hunks.forEach((hunk, hunkIndex) => {
        const start = Math.max(cursor, hunk.originalStart - context);
        if (start > cursor && lines.length > 0) {
            lines.push({ kind: 'gap', text: '' });
        } else if (start > 0 && lines.length === 0) {
            lines.push({ kind: 'gap', text: '' });
        }
        for (let index = start; index < hunk.originalStart; index += 1) {
            lines.push({ kind: 'context', text: original[index] ?? '' });
        }
        for (const text of original.slice(hunk.originalStart, hunk.originalStart + hunk.originalCount)) {
            lines.push({ kind: 'remove', text });
        }
        for (const text of hunk.lines) {
            lines.push({ kind: 'add', text });
        }
        const after = hunk.originalStart + hunk.originalCount;
        // Trailing context stops where the next hunk starts, or a line would show twice.
        const end = Math.min(original.length, after + context, hunks[hunkIndex + 1]?.originalStart ?? Number.POSITIVE_INFINITY);
        for (let index = after; index < end; index += 1) {
            lines.push({ kind: 'context', text: original[index] ?? '' });
        }
        cursor = Math.max(end, after);
    });
    if (cursor < original.length && lines.length > 0) {
        lines.push({ kind: 'gap', text: '' });
    }
    return cap(lines, maxLines);
}

function cap(lines: DiffLine[], maxLines: number): DiffLine[] {
    if (lines.length <= maxLines) {
        return lines;
    }
    return [...lines.slice(0, maxLines), { kind: 'gap', text: `${lines.length - maxLines} more lines` }];
}

/** Added and removed line counts of a change, for the "+3 -1" labels. */
export function changeCounts(oldText: string | null, newText: string): { readonly added: number; readonly removed: number } {
    if (oldText === null) {
        return { added: reviewLines(newText).length, removed: 0 };
    }
    let added = 0;
    let removed = 0;
    for (const hunk of diffLines(oldText, newText)) {
        added += hunk.lines.length;
        removed += hunk.originalCount;
    }
    return { added, removed };
}

/** A path for display: relative to the project when it is inside it, with forward slashes. */
export function displayPath(path: string, root: string | null): string {
    const normalized = path.replace(/\\/g, '/');
    if (!root) {
        return normalized;
    }
    const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
    return normalized.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? normalized.slice(base.length + 1) : normalized;
}

/** What the composer's send button does right now. */
export function composerAction(state: Pick<AgentSessionState, 'status'> & { readonly worktree?: { readonly removed?: boolean } | null }, text: string): 'send' | 'queue' | 'stop' | 'none' {
    const running = state.status === 'running' || state.status === 'awaiting';
    // #1063: a chat whose worktree was discarded (or adopted by the Futures board) is read-only.
    if (state.worktree?.removed) {
        return running ? 'stop' : 'none';
    }
    if (text.trim()) {
        return running ? 'queue' : 'send';
    }
    return running ? 'stop' : 'none';
}

/** The files a turn changed, from its tool cards' diffs, newest version of each file last wins. */
export function turnChanges(items: readonly TranscriptItem[], fromIndex: number): { readonly path: string; readonly oldText: string | null; readonly newText: string }[] {
    const byPath = new Map<string, { path: string; oldText: string | null; newText: string }>();
    for (const item of items.slice(fromIndex)) {
        if (item.kind !== 'tool') {
            continue;
        }
        for (const block of item.content) {
            if (block.type !== 'diff') {
                continue;
            }
            const previous = byPath.get(block.path);
            byPath.set(block.path, { path: block.path, oldText: previous ? previous.oldText : block.oldText, newText: block.newText });
        }
    }
    return [...byPath.values()];
}

/** Index of the last user message (the start of the current turn), or -1. */
export function lastUserIndex(items: readonly TranscriptItem[]): number {
    for (let index = items.length - 1; index >= 0; index -= 1) {
        if (startsTurn(items[index])) {
            return index;
        }
    }
    return -1;
}

/** The label of an attachment chip. */
export function attachmentLabel(item: PromptAttachment): string {
    switch (item.kind) {
        case 'selection':
            return item.startLine !== undefined ? `${item.path}:${item.startLine}-${item.endLine ?? item.startLine}` : item.path;
        case 'context':
            return contextMentionLabel(item.context === 'metrics' ? { kind: 'metrics', argument: item.path ?? '' } : { kind: item.context });
        case 'image':
            return item.name ?? 'image';
        case 'scene-note':
            return sceneNoteLabel(item.note);
        case 'page-element':
            return pageElementLabel(item.element);
        default:
            return item.path;
    }
}

/** "12k / 200k" for the context meter. */
export function formatTokens(used: number, size: number): string {
    const short = (value: number): string => (value >= 1_000_000 ? `${Math.round(value / 100_000) / 10}M` : value >= 1000 ? `${Math.round(value / 1000)}k` : String(value));
    return `${short(used)} / ${short(size)}`;
}

// ---- #510 (O8) / #511 (O9): states, starters, Esc, announcements -------------

/** What the chat's transcript area shows: a skeleton, the empty prompt, the conversation, or the load error. */
export type ChatPhase = 'loading' | 'empty' | 'ready' | 'error';

/**
 * #510: the transcript's phase. Until the first load resolves there is no
 * state, so a restored chat shows a skeleton instead of flashing the empty
 * prompt. A load error only takes over when nothing was ever loaded: a failed
 * retry of a chat already on screen keeps its transcript.
 */
export function chatPhase(state: Pick<AgentSessionState, 'items'> | null, error: string | null): ChatPhase {
    if (!state) {
        return error ? 'error' : 'loading';
    }
    return state.items.length === 0 ? 'empty' : 'ready';
}

/** #510: the starter prompts of an empty chat, as message keys: each chip puts its text in the composer. */
export function starterPrompts(): readonly MessageKey[] {
    return ['chat.starter.architecture', 'chat.starter.complexity', 'chat.starter.tests', 'chat.starter.review'];
}

/** #510: how long the first Esc stays armed, in milliseconds. */
export const ESCAPE_STOP_WINDOW_MS = 1500;

/**
 * #510: what Esc in the composer does. Nothing when no turn runs; the first
 * press arms ("Press Esc again to stop") and a second one within
 * `ESCAPE_STOP_WINDOW_MS` stops the turn, so one stray key never ends a long
 * turn. `armedAt` is the time of the arming press, or null.
 */
export function escapeIntent(status: AgentSessionState['status'], armedAt: number | null, now: number): 'arm' | 'stop' | 'none' {
    if (status !== 'running' && status !== 'awaiting') {
        return 'none';
    }
    return armedAt !== null && now >= armedAt && now - armedAt <= ESCAPE_STOP_WINDOW_MS ? 'stop' : 'arm';
}

type AnnouncedState = Pick<AgentSessionState, 'status' | 'items'>;

/** The newest permission request still waiting for an answer, if any. */
function pendingPermission(state: AnnouncedState): Extract<TranscriptItem, { kind: 'permission' }> | undefined {
    for (let index = state.items.length - 1; index >= 0; index -= 1) {
        const item = state.items[index];
        if (item?.kind === 'permission' && item.outcome === undefined) {
            return item;
        }
    }
    return undefined;
}

/**
 * #511: what the chat's screen-reader status region says when the state goes
 * from `prev` to `next`, or null. Only transitions speak: the turn finished
 * (or was stopped), a permission is requested, the turn failed. Streaming
 * deltas, and the first load (`prev` null), say nothing.
 */
export function chatAnnouncement(prev: AnnouncedState | null, next: AnnouncedState): string | null {
    if (!prev) {
        return null;
    }
    const permission = pendingPermission(next);
    if (next.status === 'awaiting' && permission && pendingPermission(prev)?.id !== permission.id) {
        return t('chat.announce.permission', { title: permission.title });
    }
    if (next.status === prev.status) {
        return null;
    }
    if (next.status === 'error') {
        return t('chat.announce.error');
    }
    if (next.status === 'idle' && (prev.status === 'running' || prev.status === 'awaiting')) {
        const last = next.items.at(-1);
        return last?.kind === 'turn-end' && last.stopReason === 'cancelled' ? t('chat.announce.stopped') : t('chat.announce.finished');
    }
    return null;
}

// ---- #522 (O20) / #528 (O26): context mentions, images, the prompt library -----

/** A slash suggestion: the agent's own command, or (#528) a prompt of the library. */
export interface SlashSuggestion extends SlashCommandView {
    readonly library?: 'builtin' | 'project';
}

/**
 * #528: the agent's commands, then the library's prompts whose names the
 * agent does not already use (its own commands are never shadowed).
 */
export function mergeSlashCommands(agent: readonly SlashCommandView[], prompts: readonly PromptCommandView[]): SlashSuggestion[] {
    const taken = new Set(agent.map((command) => command.name.toLowerCase()));
    return [
        ...agent,
        ...prompts.filter((prompt) => !taken.has(prompt.name.toLowerCase())).map((prompt): SlashSuggestion => ({ name: prompt.name, description: prompt.description, library: prompt.source })),
    ];
}

/** What the window can snapshot for a message: the editor and the panels (#522, #528). */
export interface ComposerSnapshots {
    selection(): Extract<ChatAttachment, { kind: 'selection' }> | null;
    /** The active editor's file (workspace path), or null. */
    activeFile(): string | null;
    /** The Problems panel, formatted (`formatProblems`). */
    problems(): string;
    /** The active terminal's recent text. */
    terminal(): string;
}

/**
 * The composer's chips as the `prompt` call's attachments, plus what the text
 * needs: `@problems` / `@terminal` (chips or typed) carry the window's
 * snapshot, and a library command (#528) gets the snapshots its placeholders
 * use as inline attachments (they fill the prompt and are not sent on their own).
 */
export function promptAttachmentsFor(text: string, items: readonly ChatAttachment[], snapshots: ComposerSnapshots, prompts: readonly PromptCommandView[], agentCommands: readonly SlashCommandView[]): PromptAttachment[] {
    const out: PromptAttachment[] = [];
    const snapshotOf = (context: 'problems' | 'terminal'): string => capSnapshot(context, context === 'problems' ? snapshots.problems() : snapshots.terminal());
    const hasContext = (context: string, path?: string): boolean => out.some((item) => item.kind === 'context' && !item.inline && item.context === context && (item.path ?? '') === (path ?? ''));
    for (const item of items) {
        switch (item.kind) {
            case 'file':
                out.push({ kind: 'file', path: item.path });
                break;
            case 'selection':
                out.push({ kind: 'selection', path: item.path, startLine: item.startLine, endLine: item.endLine, text: item.text });
                break;
            case 'context':
                if (!hasContext(item.context, item.path)) {
                    out.push(item.context === 'problems' || item.context === 'terminal'
                        ? { kind: 'context', context: item.context, text: snapshotOf(item.context) }
                        : { kind: 'context', context: item.context, ...(item.path ? { path: item.path } : {}) });
                }
                break;
            case 'image':
                out.push({ kind: 'image', mimeType: item.mimeType, data: item.data, name: item.name, thumbnail: item.thumbnail });
                break;
            case 'scene-note':
                out.push({ kind: 'scene-note', note: { kind: item.note.kind, path: item.note.path, metrics: [...item.note.metrics], text: item.note.text } });
                break;
            case 'page-element':
                out.push({ kind: 'page-element', element: item.element, ...(item.screenshot ? { screenshot: { mimeType: item.screenshot.mimeType, data: item.screenshot.data } } : {}) });
                break;
        }
    }
    for (const mention of findContextMentions(text)) {
        if ((mention.kind === 'problems' || mention.kind === 'terminal') && !hasContext(mention.kind)) {
            out.push({ kind: 'context', context: mention.kind, text: snapshotOf(mention.kind) });
        }
    }
    const command = matchPromptCommand(text, prompts.map((prompt) => ({ ...prompt, body: '' })), agentCommands.map((entry) => entry.name));
    for (const placeholder of command?.prompt.placeholders ?? []) {
        out.push(...placeholderAttachments(placeholder, snapshots));
    }
    return out;
}

/**
 * #537: a panel snapshot no larger than one message's whole context budget.
 * The main process refuses a longer one (and with it the message), while
 * the Problems panel of a big project, whose compiler messages can run to
 * kilobytes each, easily passes that. The terminal keeps its latest text,
 * the Problems list its first (errors come first).
 */
export function capSnapshot(context: 'problems' | 'terminal', text: string): string {
    if (text.length <= CONTEXT_BUDGET_CHARS) {
        return text;
    }
    return context === 'terminal' ? text.slice(text.length - CONTEXT_BUDGET_CHARS) : text.slice(0, CONTEXT_BUDGET_CHARS);
}

function placeholderAttachments(placeholder: PromptPlaceholder, snapshots: ComposerSnapshots): PromptAttachment[] {
    if (placeholder === 'selection') {
        const selection = snapshots.selection();
        return selection ? [{ kind: 'selection', path: selection.path, startLine: selection.startLine, endLine: selection.endLine, text: selection.text, inline: true }] : [];
    }
    if (placeholder === 'file') {
        const file = snapshots.activeFile();
        return file ? [{ kind: 'file', path: file, inline: true }] : [];
    }
    if (placeholder === 'problems') {
        return [{ kind: 'context', context: 'problems', text: capSnapshot('problems', snapshots.problems()), inline: true }];
    }
    // hotspots and diff are resolved by the main process.
    return [];
}

/** #522: why a pasted or dropped file cannot be attached as an image, as a message key, or null. */
export function imageRejection(type: string, size: number, imagesSoFar: number, agentAcceptsImages: boolean | undefined): MessageKey | null {
    if (agentAcceptsImages !== true) {
        return 'chat.image.unsupported';
    }
    if (!PROMPT_IMAGE_TYPES.includes(type)) {
        return 'chat.image.type';
    }
    if (size > MAX_PROMPT_IMAGE_BYTES) {
        return 'chat.image.size';
    }
    return imagesSoFar >= MAX_PROMPT_IMAGES ? 'chat.image.tooMany' : null;
}

/** #522: a thumbnail's size that keeps the image's proportions within `max` pixels on its longer side (never enlarged). */
export function thumbnailSize(width: number, height: number, max = 96): { readonly width: number; readonly height: number } {
    const scale = Math.min(1, max / Math.max(width, height, 1));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
