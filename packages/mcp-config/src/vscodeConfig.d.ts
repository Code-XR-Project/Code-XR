// Declarations of vscodeConfig.js (see the module comment there).
import type { McpCatalogEntry } from './catalog.js';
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
export declare function vsCodeSnippet(entry: McpCatalogEntry, takenNames?: readonly string[], takenInputIds?: readonly string[]): VsCodeMcpSnippet;
/**
 * Adds a snippet to the text of an `mcp.json` (an empty file included) and
 * returns the new text. Only plain JSON is rewritten structurally (trailing
 * commas, which VS Code accepts, are fine); a file with comments is refused
 * (null) so the host can show the snippet instead of destroying the
 * person's comments.
 */
export declare function addToVsCodeMcpJson(fileText: string, snippet: VsCodeMcpSnippet): string | null;
/** The server names and input ids an `mcp.json` text already uses (empty when it cannot be read). */
export declare function vsCodeMcpJsonNames(fileText: string): {
    readonly servers: string[];
    readonly inputs: string[];
};
