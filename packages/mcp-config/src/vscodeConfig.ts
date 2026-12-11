import type { McpCatalogEntry } from './catalog.ts';
import { stripJsonc } from './jsonc.ts';

/**
 * A catalogue entry as VS Code's `mcp.json` writes it (#709): the `servers`
 * entry and the `inputs` that make VS Code ask for each secret the first
 * time the server starts (stored by VS Code in its secret storage), so no
 * secret is ever written into the file. Paths become `promptString` inputs
 * too: the person types them in VS Code, not here.
 */

export interface VsCodeMcpInput {
    readonly type: 'promptString';
    readonly id: string;
    readonly description: string;
    readonly password?: true;
}

export interface VsCodeMcpServer {
    readonly type: 'stdio' | 'http';
    readonly command?: string;
    readonly args?: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
    readonly url?: string;
    readonly headers?: Readonly<Record<string, string>>;
}

export interface VsCodeMcpSnippet {
    /** The key under `servers`, unique against `takenNames`. */
    readonly name: string;
    readonly server: VsCodeMcpServer;
    readonly inputs: readonly VsCodeMcpInput[];
}

export function vsCodeSnippet(entry: McpCatalogEntry, takenNames: readonly string[] = [], takenInputIds: readonly string[] = []): VsCodeMcpSnippet {
    const name = uniqueKey(entry.id, takenNames);
    const inputs: VsCodeMcpInput[] = [];
    const inputId = (key: string): string => {
        return uniqueKey(`${entry.id}-${key.toLowerCase().replace(/_/g, '-')}`, [...takenInputIds, ...inputs.map((input) => input.id)]);
    };
    const ids = new Map<string, string>();
    for (const input of entry.inputs) {
        const id = inputId(input.key);
        ids.set(input.key, id);
        inputs.push({ type: 'promptString', id, description: `${entry.name}: ${input.label.en}`, ...(input.secret ? { password: true as const } : {}) });
    }
    if (entry.transport === 'http') {
        const token = entry.inputs.find((input) => input.kind === 'token');
        const tokenId = token ? ids.get(token.key) : undefined;
        return {
            name,
            server: { type: 'http', url: entry.url ?? '', ...(tokenId ? { headers: { Authorization: `Bearer \${input:${tokenId}}` } } : {}) },
            inputs,
        };
    }
    const env: Record<string, string> = {};
    for (const input of entry.inputs) {
        if (input.kind === 'env') {
            env[input.key] = `\${input:${ids.get(input.key) ?? input.key}}`;
        }
    }
    const args = (entry.args ?? []).map((arg) => arg.replace(/\$\{([a-zA-Z0-9_-]+)\}/g, (match, key: string) => {
        const id = ids.get(key);
        return id ? `\${input:${id}}` : match;
    }));
    return {
        name,
        server: { type: 'stdio', command: entry.command ?? '', args, ...(Object.keys(env).length > 0 ? { env } : {}) },
        inputs,
    };
}

/**
 * Adds a snippet to the text of an `mcp.json` (an empty file included) and
 * returns the new text. Only plain JSON is rewritten structurally; a file
 * with comments is refused (null) so the host can show the snippet instead
 * of destroying the person's comments.
 */
export function addToVsCodeMcpJson(fileText: string, snippet: VsCodeMcpSnippet): string | null {
    let root: Record<string, unknown> = {};
    if (fileText.trim()) {
        if (/\/\/|\/\*/.test(fileText.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) {
            return null;
        }
        try {
            const parsed: unknown = JSON.parse(fileText);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return null;
            }
            root = parsed as Record<string, unknown>;
        } catch {
            return null;
        }
    }
    const servers = root['servers'] && typeof root['servers'] === 'object' && !Array.isArray(root['servers']) ? root['servers'] as Record<string, unknown> : {};
    const inputs = Array.isArray(root['inputs']) ? root['inputs'] as unknown[] : [];
    const next = {
        ...root,
        inputs: [...inputs, ...snippet.inputs],
        servers: { ...servers, [snippet.name]: snippet.server },
    };
    if (snippet.inputs.length === 0 && inputs.length === 0) {
        delete (next as { inputs?: unknown }).inputs;
    }
    return `${JSON.stringify(next, null, '\t')}\n`;
}

/** The server names and input ids an `mcp.json` text already uses (empty when it cannot be read). */
export function vsCodeMcpJsonNames(fileText: string): { readonly servers: string[]; readonly inputs: string[] } {
    try {
        const parsed = JSON.parse(stripJsonc(fileText)) as { servers?: unknown; inputs?: unknown };
        return {
            servers: parsed.servers && typeof parsed.servers === 'object' ? Object.keys(parsed.servers) : [],
            inputs: Array.isArray(parsed.inputs) ? parsed.inputs.map((input: unknown) => (input && typeof input === 'object' ? String((input as { id?: unknown }).id ?? '') : '')).filter(Boolean) : [],
        };
    } catch {
        return { servers: [], inputs: [] };
    }
}

function uniqueKey(base: string, taken: readonly string[]): string {
    const set = new Set(taken);
    let key = base;
    for (let index = 2; set.has(key); index++) {
        key = `${base}-${index}`;
    }
    return key;
}
