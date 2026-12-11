import { parseJsonc } from './jsonc.ts';

/**
 * Reads the MCP server configuration people already have (#709) and turns
 * it into servers a host can add:
 *
 * - `{ "mcpServers": { ... } }`: Claude Desktop, Claude Code, Cursor, Windsurf, Cline;
 * - `{ "servers": { ... } }`: VS Code's `mcp.json` (with `type` stdio | http | sse);
 * - a bare map `{ "name": { "command": ... } }`, or a single server object.
 *
 * Nothing is dropped silently: each entry comes back with the problems that
 * stop it from being imported (errors) or that the person should know about
 * (warnings), and duplicates of servers the host already has are flagged and
 * left unchecked. Environment values are returned so the host can store them
 * in its secret store; they must never be echoed back to a page.
 */

export type McpImportFormat = 'mcpServers' | 'servers' | 'bare' | 'single';

export type McpImportProblemCode =
    /** A transport this client cannot speak (legacy SSE, websockets...). */
    | 'unsupported-transport'
    /** A `${input:...}` / `${env:...}` placeholder: the value is asked for after import. */
    | 'placeholder'
    /** A placeholder where it cannot be filled later (command, arguments, URL). */
    | 'unresolved-placeholder'
    | 'missing-command'
    | 'missing-url'
    | 'invalid-url'
    | 'invalid-entry'
    /** Same name or same command / URL as a server already there (or earlier in the paste). */
    | 'duplicate'
    /** A field the host ignores: cwd, envFile, headers other than Authorization... */
    | 'ignored-field'
    /** The entry was marked disabled: it is imported turned off. */
    | 'disabled';

export interface McpImportProblem {
    readonly code: McpImportProblemCode;
    readonly severity: 'error' | 'warning';
    /** Plain English; hosts may translate by `code` and `subject`. */
    readonly message: string;
    /** The field, variable or server the problem is about. */
    readonly subject?: string;
}

export interface ImportedMcpServer {
    readonly name: string;
    readonly transport: 'stdio' | 'http';
    readonly command: string;
    readonly args: readonly string[];
    readonly url: string;
    /** Variable name to value; '' when the value was a placeholder to fill in later. */
    readonly env: Readonly<Record<string, string>>;
    /** The bearer token of an `Authorization: Bearer ...` header, if any. */
    readonly token?: string;
    readonly enabled: boolean;
}

export interface McpImportEntry {
    /** The key the server had in the pasted JSON. */
    readonly key: string;
    /** Null when the entry cannot be read at all. */
    readonly server: ImportedMcpServer | null;
    readonly problems: readonly McpImportProblem[];
    /** True when no error stops it; duplicates are importable: false. */
    readonly importable: boolean;
    /** The name of the existing server it duplicates. */
    readonly duplicateOf?: string;
}

export interface McpImportResult {
    readonly format: McpImportFormat | null;
    readonly entries: readonly McpImportEntry[];
    /** Set when the text cannot be read as a configuration at all. */
    readonly error?: string;
}

/** What the host already has, to flag duplicates. */
export interface ExistingMcpServer {
    readonly name: string;
    readonly command?: string;
    readonly args?: readonly string[];
    readonly url?: string;
}

export const MAX_IMPORT_ENTRIES = 32;
export const MAX_NAME_LENGTH = 60;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLACEHOLDER = /\$\{(?:input|env):[^}]*\}|\$\{[A-Za-z_][A-Za-z0-9_]*\}/;
const MCP_KEYS = ['command', 'url', 'type', 'args', 'serverUrl', 'httpUrl'];

export function parseMcpConfig(text: string, existing: readonly ExistingMcpServer[] = []): McpImportResult {
    const parsed = parseJsonc(text);
    if (!parsed.ok) {
        return { format: null, entries: [], error: parsed.error };
    }
    const root = parsed.value;
    if (!isRecord(root)) {
        return { format: null, entries: [], error: 'Expected a JSON object with "mcpServers", "servers" or a map of servers.' };
    }
    let format: McpImportFormat;
    let map: Record<string, unknown>;
    if (isRecord(root['mcpServers'])) {
        format = 'mcpServers';
        map = root['mcpServers'];
    } else if (isRecord(root['servers'])) {
        format = 'servers';
        map = root['servers'];
    } else if (typeof root['command'] === 'string' || typeof root['url'] === 'string') {
        format = 'single';
        map = { [suggestServerName(root)]: root };
    } else if (Object.keys(root).length > 0 && Object.values(root).every((value) => isRecord(value) && MCP_KEYS.some((key) => key in value))) {
        format = 'bare';
        map = root;
    } else {
        return { format: null, entries: [], error: 'No MCP servers found: expected "mcpServers" (Claude Desktop, Cursor), "servers" (VS Code mcp.json) or a map of servers with a command or a url.' };
    }
    const keys = Object.keys(map);
    if (keys.length === 0) {
        return { format, entries: [], error: 'The configuration lists no servers.' };
    }
    const seen: ExistingMcpServer[] = [];
    const entries: McpImportEntry[] = [];
    for (const key of keys.slice(0, MAX_IMPORT_ENTRIES)) {
        const entry = readEntry(key, map[key]);
        const server = entry.server;
        if (server) {
            const before = findDuplicate(server, existing);
            const earlier = before ? undefined : findDuplicate(server, seen);
            const duplicate = before ?? earlier;
            if (duplicate) {
                entry.problems.push({
                    code: 'duplicate',
                    severity: 'warning',
                    subject: duplicate.name,
                    message: before ? `Already added as "${duplicate.name}"; skipped.` : `Same server as "${duplicate.name}" above; skipped.`,
                });
                entries.push({ key, server, problems: entry.problems, importable: false, duplicateOf: duplicate.name });
                continue;
            }
            seen.push(server);
        }
        entries.push({ key, server, problems: entry.problems, importable: server !== null && !entry.problems.some((problem) => problem.severity === 'error') });
    }
    if (keys.length > MAX_IMPORT_ENTRIES) {
        for (const key of keys.slice(MAX_IMPORT_ENTRIES)) {
            entries.push({ key, server: null, problems: [{ code: 'invalid-entry', severity: 'error', message: `At most ${MAX_IMPORT_ENTRIES} servers per import.` }], importable: false });
        }
    }
    return { format, entries };
}

function readEntry(key: string, value: unknown): { server: ImportedMcpServer | null; problems: McpImportProblem[] } {
    const problems: McpImportProblem[] = [];
    const name = key.trim().slice(0, MAX_NAME_LENGTH) || 'server';
    if (!isRecord(value)) {
        problems.push({ code: 'invalid-entry', severity: 'error', message: 'Not a server object.' });
        return { server: null, problems };
    }
    const type = typeof value['type'] === 'string' ? value['type'].toLowerCase() : '';
    const url = firstString(value['url'], value['serverUrl'], value['httpUrl']);
    const command = typeof value['command'] === 'string' ? value['command'].trim() : '';
    let transport: 'stdio' | 'http';
    if (type === 'stdio' || (!type && command)) {
        transport = 'stdio';
    } else if (type === 'http' || type === 'streamable-http' || type === 'streamablehttp' || (!type && url)) {
        transport = 'http';
    } else if (type === 'sse') {
        problems.push({ code: 'unsupported-transport', severity: 'error', subject: 'sse', message: 'Legacy SSE servers are not supported. Use the server\'s Streamable HTTP endpoint (often ending in /mcp) instead.' });
        return { server: null, problems };
    } else if (type) {
        problems.push({ code: 'unsupported-transport', severity: 'error', subject: type, message: `The transport "${type}" is not supported; only local commands (stdio) and Streamable HTTP are.` });
        return { server: null, problems };
    } else {
        problems.push({ code: 'missing-command', severity: 'error', message: 'Neither a command nor a url: nothing to start or connect to.' });
        return { server: null, problems };
    }
    const enabled = value['disabled'] !== true && value['enabled'] !== false;
    if (!enabled) {
        problems.push({ code: 'disabled', severity: 'warning', message: 'Marked as disabled: it is added turned off.' });
    }
    for (const field of ['cwd', 'envFile', 'dev']) {
        if (value[field] !== undefined) {
            problems.push({ code: 'ignored-field', severity: 'warning', subject: field, message: `"${field}" is not supported and is ignored.` });
        }
    }
    const env: Record<string, string> = {};
    if (isRecord(value['env'])) {
        for (const [variable, raw] of Object.entries(value['env'])) {
            if (!ENV_NAME.test(variable)) {
                problems.push({ code: 'invalid-entry', severity: 'warning', subject: variable, message: `"${variable}" is not a valid environment variable name; ignored.` });
                continue;
            }
            const text = raw === null || raw === undefined ? '' : String(raw);
            if (PLACEHOLDER.test(text)) {
                problems.push({ code: 'placeholder', severity: 'warning', subject: variable, message: `${variable} uses a placeholder (${text}); type its value after importing.` });
                env[variable] = '';
            } else {
                env[variable] = text;
            }
        }
    }
    if (transport === 'stdio') {
        if (!command) {
            problems.push({ code: 'missing-command', severity: 'error', message: 'A stdio server needs a "command".' });
        }
        const rawArgs = value['args'];
        const args = Array.isArray(rawArgs) ? rawArgs.filter((arg): arg is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof arg)).map(String) : [];
        if (rawArgs !== undefined && !Array.isArray(rawArgs)) {
            problems.push({ code: 'invalid-entry', severity: 'error', subject: 'args', message: '"args" must be a list of strings.' });
        }
        for (const part of [command, ...args]) {
            if (PLACEHOLDER.test(part)) {
                problems.push({ code: 'unresolved-placeholder', severity: 'error', subject: part, message: `The command line uses a placeholder (${part}); replace it with a real value before importing.` });
                break;
            }
        }
        if (value['url'] !== undefined) {
            problems.push({ code: 'ignored-field', severity: 'warning', subject: 'url', message: '"url" is ignored for a local command.' });
        }
        return { server: { name, transport, command, args, url: '', env, enabled }, problems };
    }
    // Remote.
    if (Object.keys(env).length > 0) {
        problems.push({ code: 'ignored-field', severity: 'warning', subject: 'env', message: 'Environment variables only apply to local commands; ignored.' });
    }
    let token: string | undefined;
    if (isRecord(value['headers'])) {
        for (const [header, raw] of Object.entries(value['headers'])) {
            const text = typeof raw === 'string' ? raw.trim() : '';
            const bearer = /^bearer\s+(.+)$/i.exec(text);
            if (header.toLowerCase() === 'authorization' && bearer) {
                if (PLACEHOLDER.test(bearer[1] ?? '')) {
                    problems.push({ code: 'placeholder', severity: 'warning', subject: header, message: `The token is a placeholder (${bearer[1] ?? ''}); type it after importing.` });
                } else {
                    token = bearer[1];
                }
            } else {
                problems.push({ code: 'ignored-field', severity: 'warning', subject: header, message: `The header "${header}" is not supported (only Authorization: Bearer) and is ignored.` });
            }
        }
    }
    if (!url) {
        problems.push({ code: 'missing-url', severity: 'error', message: 'A remote server needs a "url".' });
    } else if (PLACEHOLDER.test(url)) {
        problems.push({ code: 'unresolved-placeholder', severity: 'error', subject: url, message: `The URL uses a placeholder (${url}); replace it before importing.` });
    } else if (!isAcceptableUrl(url)) {
        problems.push({ code: 'invalid-url', severity: 'error', subject: url, message: 'The URL must be https (plain http only on this computer) and carry no user name or password.' });
    }
    return { server: { name, transport, command: '', args: [], url, env: {}, ...(token !== undefined ? { token } : {}), enabled }, problems };
}

/** https anywhere, plain http only on this computer, no credentials in the URL. */
export function isAcceptableUrl(text: string): boolean {
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        return false;
    }
    if (url.username || url.password) {
        return false;
    }
    if (url.protocol === 'https:') {
        return true;
    }
    return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\./.test(url.hostname));
}

function findDuplicate(server: ImportedMcpServer, others: readonly ExistingMcpServer[]): ExistingMcpServer | undefined {
    const line = server.transport === 'stdio' ? endpointLine(server.command, server.args) : '';
    return others.find((other) => other.name.trim().toLowerCase() === server.name.trim().toLowerCase()
        || (server.transport === 'stdio' && other.command !== undefined && other.command !== '' && endpointLine(other.command, other.args ?? []) === line)
        || (server.transport === 'http' && other.url !== undefined && other.url !== '' && sameUrl(other.url, server.url)));
}

function endpointLine(command: string, args: readonly string[]): string {
    return JSON.stringify([command.trim(), ...args]);
}

function sameUrl(a: string, b: string): boolean {
    try {
        return new URL(a).toString().replace(/\/$/, '') === new URL(b).toString().replace(/\/$/, '');
    } catch {
        return a === b;
    }
}

/** A name for a server pasted without one: its package, script or host. */
export function suggestServerName(value: Readonly<Record<string, unknown>>): string {
    const url = firstString(value['url'], value['serverUrl'], value['httpUrl']);
    if (url) {
        try {
            return new URL(url).hostname.replace(/^(www|mcp|api)\./, '').split('.')[0] || 'server';
        } catch {
            return 'server';
        }
    }
    const args = Array.isArray(value['args']) ? value['args'].filter((arg): arg is string => typeof arg === 'string') : [];
    const target = args.find((arg) => !arg.startsWith('-')) ?? (typeof value['command'] === 'string' ? value['command'] : 'server');
    const parts = target.replace(/(.)@[^@/]*$/, '$1').split('/');
    const last = parts.pop() ?? target;
    // `@playwright/mcp`: the package says nothing, its scope does.
    const base = /^(mcp|server|mcp-server)$/.test(last) && parts.length > 0 ? (parts.pop() ?? last).replace(/^@/, '') : last;
    return base.replace(/^(mcp-server-|server-)/, '').replace(/(-mcp-server|-mcp)$/, '').slice(0, MAX_NAME_LENGTH) || 'server';
}

function firstString(...values: unknown[]): string {
    for (const value of values) {
        if (typeof value === 'string' && value.trim()) {
            return value.trim();
        }
    }
    return '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
