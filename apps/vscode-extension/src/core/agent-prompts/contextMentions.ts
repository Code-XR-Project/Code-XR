/**
 * #522 (O20): analysis-aware `@` mentions of an agent chat's composer
 * (`@hotspots`, `@problems`, `@diff`, `@terminal`, `@metrics:<file>`) and the
 * images a message may carry.
 *
 * Pure and host-neutral on purpose: no `vscode`, no Node, no DOM and no
 * runtime imports, so the Code-XR IDE loads it in its renderer and in its main
 * process, and the VS Code extension's chat can reuse it as is. A host
 * parses what the person typed here, gathers the live data its own way (the
 * analysis, git, the Problems panel, the terminal) and formats it here, so
 * every host sends the agent the same blocks under the same size cap.
 */

/** What a context mention attaches. */
export type ContextMentionKind = 'hotspots' | 'problems' | 'diff' | 'terminal' | 'metrics';

export const CONTEXT_MENTION_KINDS: readonly ContextMentionKind[] = ['hotspots', 'problems', 'diff', 'terminal', 'metrics'];

export function isContextMentionKind(value: unknown): value is ContextMentionKind {
    return typeof value === 'string' && (CONTEXT_MENTION_KINDS as readonly string[]).includes(value);
}

/** One parsed mention: `@metrics:src/a.ts` is `{ kind: 'metrics', argument: 'src/a.ts' }`. */
export interface ContextMention {
    readonly kind: ContextMentionKind;
    /** `metrics` only: a project-relative file, with forward slashes. */
    readonly argument?: string;
}

/** The kinds whose data lives with the host's UI (the Problems panel, the terminal's screen): the UI sends a snapshot. */
export function isSnapshotKind(kind: ContextMentionKind): boolean {
    return kind === 'problems' || kind === 'terminal';
}

/** A project-relative path as mentions write it: forward slashes, no leading `./` or `/`. */
export function normalizeMentionPath(value: string): string {
    return value.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '').trim();
}

/**
 * `@hotspots`, `@problems`, `@diff`, `@terminal` or `@metrics:<file>` (the
 * leading `@` optional) as a mention; null for anything else, a file
 * mention included. `@metrics` without a file, or with one that climbs out
 * of the project (`..`) or is absolute, is not a mention.
 */
export function parseContextMention(token: string): ContextMention | null {
    const body = token.startsWith('@') ? token.slice(1) : token;
    const colon = body.indexOf(':');
    const name = (colon < 0 ? body : body.slice(0, colon)).toLowerCase();
    if (!isContextMentionKind(name)) {
        return null;
    }
    if (name !== 'metrics') {
        return colon < 0 ? { kind: name } : null;
    }
    const argument = colon < 0 ? null : mentionFile(body.slice(colon + 1));
    return argument ? { kind: 'metrics', argument } : null;
}

/** A mention's file argument, normalized; null when empty, absolute, too long or climbing out of the project. */
function mentionFile(raw: string): string | null {
    if (/^(?:[a-zA-Z]:)?[\\/]/.test(raw)) {
        return null;
    }
    const argument = normalizeMentionPath(raw);
    return argument && argument.length <= 1000 && !argument.split('/').includes('..') ? argument : null;
}

/** How a mention is written (and the chip's label): `@hotspots`, `@metrics:src/a.ts`. */
export function contextMentionLabel(mention: ContextMention): string {
    return mention.kind === 'metrics' ? `@metrics:${mention.argument ?? ''}` : `@${mention.kind}`;
}

/** Every context mention written in `text`, each starting the text or after white space, in order, without repeats. */
export function findContextMentions(text: string): ContextMention[] {
    const found: ContextMention[] = [];
    const seen = new Set<string>();
    for (const match of text.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
        // Punctuation that ends a sentence is not part of the mention: "see @diff, then...".
        const mention = parseContextMention((match[1] ?? '').replace(/[.,;:!?)\]}'"]+$/, ''));
        if (mention && !seen.has(contextMentionLabel(mention))) {
            seen.add(contextMentionLabel(mention));
            found.push(mention);
        }
    }
    return found;
}

/**
 * The context mentions the `@` popup offers for what the person typed after
 * the `@`: every kind whose name starts with it (`@m` offers `metrics:`).
 * Typing `metrics:` and more offers nothing here: the popup lists files then.
 */
export function contextMentionSuggestions(query: string): ContextMentionKind[] {
    const typed = query.toLowerCase();
    if (typed.includes(':')) {
        return [];
    }
    return CONTEXT_MENTION_KINDS.filter((kind) => kind.startsWith(typed));
}

/** `metrics:` and what follows it in the popup's query, or null: the person is choosing the file. */
export function metricsFileQuery(query: string): string | null {
    return /^metrics:/i.test(query) ? query.slice('metrics:'.length) : null;
}

// ---- Formatting under the size cap -----------------------------------------

/** The most context one message may carry: about 30k tokens, the same budget as the built-in agent's attachments (A6). */
export const CONTEXT_BUDGET_CHARS = 120_000;

const TRUNCATED = '\n... (truncated to fit the context budget)';

/** One block for the agent: the source and its text, delimited so the agent tells context from the message. */
export function formatContextBlock(label: string, body: string): string {
    return `<context source="${label.replace(/"/g, "'")}">\n${body}\n</context>`;
}

/**
 * Formats each `{ label, body }` as a block, in order, all of them within
 * `budget` characters together: a body that does not fit is cut (with a note
 * saying so) and the ones after it get a one-line "left out" block, so the
 * agent always learns what it was given and what it was not.
 */
export function fitContextBlocks(entries: readonly { readonly label: string; readonly body: string }[], budget: number = CONTEXT_BUDGET_CHARS): { readonly label: string; readonly text: string }[] {
    const blocks: { label: string; text: string }[] = [];
    let left = budget;
    for (const entry of entries) {
        const full = formatContextBlock(entry.label, entry.body);
        if (full.length <= left) {
            blocks.push({ label: entry.label, text: full });
            left -= full.length;
            continue;
        }
        const overhead = formatContextBlock(entry.label, TRUNCATED).length;
        if (left - overhead >= 200) {
            const text = formatContextBlock(entry.label, `${entry.body.slice(0, left - overhead)}${TRUNCATED}`);
            blocks.push({ label: entry.label, text });
            left -= text.length;
            continue;
        }
        blocks.push({ label: entry.label, text: formatContextBlock(entry.label, '(left out: the message already carries as much context as it may)') });
    }
    return blocks;
}

/** One problem as a host's Problems panel holds it (the fields every host has). */
export interface MentionProblem {
    readonly path: string;
    readonly severity: 'error' | 'warning' | 'info';
    readonly message: string;
    /** 1-based. */
    readonly startLine: number;
    readonly startColumn?: number;
    readonly source?: string;
    readonly code?: string | number;
}

const SEVERITY_RANK = { error: 0, warning: 1, info: 2 } as const;
const CONTEXT_SEVERITIES = ['error', 'warning', 'info'] as const;

/** `@problems`: errors first, then warnings and infos, by file and line; at most `limit`, saying how many were left out. */
export function formatProblems(problems: readonly MentionProblem[], limit = 200): string {
    if (problems.length === 0) {
        return 'No problems are reported.';
    }
    const sorted = [...problems].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.path.localeCompare(b.path) || a.startLine - b.startLine);
    const lines = sorted.slice(0, limit).map((problem) => {
        const where = `${problem.path.replace(/\\/g, '/')}:${problem.startLine}${problem.startColumn ? `:${problem.startColumn}` : ''}`;
        const origin = [problem.source, problem.code === undefined || problem.code === '' ? '' : String(problem.code)].filter(Boolean).join(' ');
        return `${problem.severity} ${where} ${problem.message.replace(/\s+/g, ' ').trim()}${origin ? ` [${origin}]` : ''}`;
    });
    const counts = CONTEXT_SEVERITIES.map((severity) => `${problems.filter((problem) => problem.severity === severity).length} ${severity === 'info' ? 'infos' : `${severity}s`}`).join(', ');
    return [`${problems.length} problems (${counts}):`, ...lines, ...(sorted.length > limit ? [`... and ${sorted.length - limit} more`] : [])].join('\n');
}

/** Terminal escape sequences (colours, cursor moves, titles) a screen draws but an agent should not read. */
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/** `@terminal`: the terminal's text without escape sequences, carriage-return overwrites resolved, its last `maxLines` lines. */
export function cleanTerminalOutput(text: string, maxLines = 200): string {
    const lines = text.replace(ANSI, '').replace(/\r\n/g, '\n').split('\n')
        .map((line) => line.slice(line.lastIndexOf('\r') + 1).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trimEnd());
    while (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    const tail = lines.slice(-maxLines);
    return tail.length === 0 ? 'The terminal is empty.' : tail.join('\n');
}

// ---- Images --------------------------------------------------------------

/** The image types a message may carry: what agents accept. */
export const PROMPT_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** The largest image a message may carry, decoded. */
export const MAX_PROMPT_IMAGE_BYTES = 5 * 1024 * 1024;

/** The most images one message may carry. */
export const MAX_PROMPT_IMAGES = 8;

/** The largest thumbnail (a `data:` URL) kept on the person's message in the transcript. */
export const MAX_IMAGE_THUMBNAIL_CHARS = 48 * 1024;

/** The bytes a base64 string decodes to (padding counted). */
export function base64ByteLength(data: string): number {
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    return Math.floor((data.length * 3) / 4) - padding;
}

/** Why an image cannot be sent, or null when it can. */
export type ImageProblem = 'type' | 'size' | 'data';

export function checkPromptImage(mimeType: unknown, data: unknown): ImageProblem | null {
    if (typeof mimeType !== 'string' || !PROMPT_IMAGE_TYPES.includes(mimeType)) {
        return 'type';
    }
    if (typeof data !== 'string' || data.length === 0 || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
        return 'data';
    }
    return base64ByteLength(data) > MAX_PROMPT_IMAGE_BYTES ? 'size' : null;
}

/** A thumbnail the transcript may show: a small base64 `data:` URL of one of the accepted types. */
export function isImageThumbnail(value: unknown): value is string {
    if (typeof value !== 'string' || value.length > MAX_IMAGE_THUMBNAIL_CHARS) {
        return false;
    }
    const match = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    return !!match && PROMPT_IMAGE_TYPES.includes(match[1] ?? '');
}
