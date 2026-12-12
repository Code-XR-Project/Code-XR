import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import { mcpEn } from '../../shared/i18n/mcp.en.ts';
import type { McpServerView } from '../../shared/agents.ts';

/**
 * #709 / #710: the MCP panel's decisions, kept apart from the DOM so the
 * unit tests check them: what a card's status says, its tool counts, its
 * monogram, and how the environment rows of the form become what the main
 * process stores.
 */

export type StatusTone = 'ok' | 'busy' | 'idle' | 'crit';

/** The status word and its dot: never the colour alone. */
export function serverStatus(server: Pick<McpServerView, 'enabled' | 'status'>): { readonly tone: StatusTone; readonly key: MessageKey } {
    if (!server.enabled) {
        return { tone: 'idle', key: 'mcp.status.off' };
    }
    switch (server.status) {
        case 'ready': return { tone: 'ok', key: 'mcp.status.ready' };
        case 'connecting': return { tone: 'busy', key: 'mcp.status.connecting' };
        case 'error': return { tone: 'crit', key: 'mcp.status.error' };
        default: return { tone: 'idle', key: 'mcp.status.stopped' };
    }
}

export function toolCounts(server: Pick<McpServerView, 'tools'>): { readonly total: number; readonly off: number } {
    return { total: server.tools.length, off: server.tools.filter((tool) => !tool.enabled).length };
}

/** Two letters for a server's tile: its catalogue monogram, else the initials of its name. */
export function monogramOf(name: string, catalogMonogram?: string): string {
    if (catalogMonogram) {
        return catalogMonogram;
    }
    const words = name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
    const letters = words.length >= 2 ? `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}` : (words[0] ?? '').slice(0, 2);
    return (letters || 'MC').toUpperCase();
}

/** The first line of an error, for the card's strip (the rest is in the log). */
export function firstLine(text: string, max = 160): string {
    const line = text.split(/\r?\n/).find((part) => part.trim()) ?? '';
    return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line.trim();
}

/** The target line a card shows: the command line, or the URL. */
export function targetOf(server: Pick<McpServerView, 'transport' | 'command' | 'args' | 'url'>, joinArgs: (args: readonly string[]) => string): string {
    return server.transport === 'stdio' ? `${server.command} ${joinArgs(server.args)}`.trimEnd() : server.url;
}

export interface EnvRow {
    readonly name: string;
    readonly value: string;
}

export type EnvResult =
    | { readonly ok: true; readonly env: Readonly<Record<string, string | null>> }
    | { readonly ok: false; readonly error: 'invalid' | 'duplicate'; readonly name: string };

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The form's variable rows as the main process takes them: a typed value is
 * new, an empty value keeps a stored one (null), an empty new one stays
 * unset (''). Blank rows are ignored; a bad or repeated name stops the save.
 */
export function envFromRows(rows: readonly EnvRow[], stored: readonly string[]): EnvResult {
    const env: Record<string, string | null> = {};
    for (const row of rows) {
        const name = row.name.trim();
        if (!name && !row.value) {
            continue;
        }
        if (!ENV_NAME.test(name)) {
            return { ok: false, error: 'invalid', name };
        }
        if (Object.hasOwn(env, name)) {
            return { ok: false, error: 'duplicate', name };
        }
        env[name] = row.value === '' && stored.includes(name) ? null : row.value;
    }
    return { ok: true, env };
}

/**
 * #709 review: an import problem or refusal in the display language. The
 * package and the main process give a stable `code` (and `subject`); the
 * English `fallback` is only used for a code this page does not know.
 */
export function problemText(code: string, subject: string | undefined, fallback: string): string {
    const subjectKey = `mcp.problem.${code}.subject`;
    const key = subject !== undefined && hasMessage(subjectKey) ? subjectKey : `mcp.problem.${code}`;
    if (!hasMessage(key)) {
        return fallback;
    }
    return t(key as MessageKey, { subject: subject ?? '' });
}

function hasMessage(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(mcpEn, key);
}

/** The focus key a control carries (`data-focus-key`), or its nearest keyed ancestor's. */
export function focusKeyOf(node: { closest(selector: string): { getAttribute(name: string): string | null } | null }): string | null {
    return node.closest('[data-focus-key]')?.getAttribute('data-focus-key') ?? null;
}

/**
 * #710 review: where focus goes when the control that had it is gone after a
 * redraw (All on is disabled once every tool is on, the log's Close removes
 * the log...): its counterpart first, then the card's "More actions" button,
 * which every card has.
 */
export function focusFallbacks(key: string): string[] {
    const counterpart: Record<string, string> = {
        'all-on': 'all-off',
        'all-off': 'all-on',
        // Back to the error strip's View log when there is one; else More actions, where View log lives.
        'log-close': 'view-log',
        'view-log': 'log-reload',
        'test-dismiss': 'tools',
        'test-empty': 'tools',
    };
    const first = counterpart[key];
    return first ? [first, 'more'] : ['more'];
}
