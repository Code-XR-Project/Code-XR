// Declarations of importConfig.js (see the module comment there).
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
'unsupported-transport'
/** A `${input:...}` / `${env:...}` placeholder: the value is asked for after import. */
 | 'placeholder'
/** A placeholder where it cannot be filled later (command, arguments, URL). */
 | 'unresolved-placeholder' | 'missing-command' | 'missing-url' | 'invalid-url' | 'invalid-entry'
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
export declare const MAX_IMPORT_ENTRIES = 32;
export declare const MAX_NAME_LENGTH = 60;
export declare function parseMcpConfig(text: string, existing?: readonly ExistingMcpServer[]): McpImportResult;
/** https anywhere, plain http only on this computer, no credentials in the URL. */
export declare function isAcceptableUrl(text: string): boolean;
/** A name for a server pasted without one: its package, script or host. */
export declare function suggestServerName(value: Readonly<Record<string, unknown>>): string;
