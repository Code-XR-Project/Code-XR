// Declarations of catalog.js (see the module comment there).
/**
 * A curated catalogue of well-known Model Context Protocol servers (#709),
 * shared by the Code-XR IDE and the VS Code extension. Each entry is what a
 * person would otherwise copy from the server's README: how it starts (a
 * local command or a URL), what it needs (secret environment variables, a
 * path, a token) and where its documentation lives.
 *
 * Picking an entry only pre-fills a form: nothing here runs anything, and
 * every host still confirms the exact command line before a server starts.
 * Package names and URLs were checked against each project's README
 * (December 2026); an entry is never invented.
 */
export type LocalizedText = Readonly<{
    en: string;
    es: string;
}>;
export declare const MCP_CATALOG_CATEGORIES: readonly ["code", "browser", "data", "docs", "productivity", "search", "reasoning", "design"];
export type McpCatalogCategory = (typeof MCP_CATALOG_CATEGORIES)[number];
/** What the person needs on their computer for the command to work. */
export type McpRuntime = 'node' | 'python' | 'app' | 'none';
export interface McpCatalogInput {
    /**
     * `env`: an environment variable of a local server (its `key` is the
     * variable's name). `arg`: a value substituted for `${key}` in the
     * arguments. `token`: the bearer token of a remote server.
     */
    readonly kind: 'env' | 'arg' | 'token';
    readonly key: string;
    readonly label: LocalizedText;
    /** Kept in the OS secret store, typed in a masked field, never shown again. */
    readonly secret: boolean;
    readonly required: boolean;
    /** `path` fields get a folder hint; `url` fields are checked as URLs. */
    readonly valueType: 'text' | 'path' | 'url';
    /** An example value, shown as the field's placeholder. */
    readonly example?: string;
    readonly hint?: LocalizedText;
}
export interface McpCatalogEntry {
    /** Stable, lowercase, `[a-z0-9-]`. */
    readonly id: string;
    readonly name: string;
    /** Who maintains it. */
    readonly publisher: string;
    /** True when the publisher is the vendor of the product it connects to (or the MCP project itself). */
    readonly official: boolean;
    readonly description: LocalizedText;
    readonly category: McpCatalogCategory;
    /** Two letters for the tile: the catalogue shows no logos and fetches no images. */
    readonly monogram: string;
    readonly transport: 'stdio' | 'http';
    /** stdio: the executable and its arguments, with `${key}` for each `arg` input. */
    readonly command?: string;
    readonly args?: readonly string[];
    /** http: the Streamable HTTP endpoint. */
    readonly url?: string;
    readonly runtime: McpRuntime;
    readonly inputs: readonly McpCatalogInput[];
    readonly docsUrl: string;
    /** A note worth reading before adding it (sign-in needed elsewhere, archived upstream...). */
    readonly note?: LocalizedText;
}
export declare const MCP_CATALOG: readonly McpCatalogEntry[];
export declare function catalogEntry(id: string): McpCatalogEntry | undefined;
/** Entries matching a free-text query (name, publisher, description, package) and, optionally, a category. */
export declare function searchCatalog(query: string, category?: McpCatalogCategory | null, entries?: readonly McpCatalogEntry[]): McpCatalogEntry[];
/** A server ready for the host's form: the catalogue entry with the person's values filled in. */
export interface McpServerDraft {
    readonly name: string;
    readonly transport: 'stdio' | 'http';
    readonly command: string;
    readonly args: readonly string[];
    readonly url: string;
    /** Environment variables by name; values of secret ones go to the host's secret store. */
    readonly env: Readonly<Record<string, string>>;
    readonly token?: string;
}
export interface ResolvedCatalogEntry {
    readonly draft: McpServerDraft;
    /** Keys of required inputs left empty. */
    readonly missing: readonly string[];
}
/**
 * Fills an entry's inputs: `arg` values replace `${key}` in the arguments,
 * `env` values become environment variables (an empty optional one is left
 * out), the `token` becomes the bearer token. Unfilled required inputs are
 * reported, never guessed.
 */
export declare function resolveCatalogEntry(entry: McpCatalogEntry, values: Readonly<Record<string, string>>): ResolvedCatalogEntry;
/** The keys of the `${key}` placeholders an argument list still has. */
export declare function argPlaceholders(args: readonly string[]): string[];
