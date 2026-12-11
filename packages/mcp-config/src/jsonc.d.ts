// Declarations of jsonc.js (see the module comment there).
/**
 * Lenient JSON for configuration people paste: JSON with comments (`//`,
 * `/* *\/`) and trailing commas, the dialect of VS Code's `mcp.json` and
 * of most snippets in server READMEs. Pure, no dependencies.
 */
/** The text with comments and trailing commas removed, strings untouched. */
export declare function stripJsonc(text: string): string;
export type JsoncResult = {
    readonly ok: true;
    readonly value: unknown;
} | {
    readonly ok: false;
    readonly error: string;
};
/**
 * Parses pasted configuration. A fragment that is only the inside of an
 * object (`"github": { ... }`, as copied out of a larger file) is read as if
 * it had its braces.
 */
export declare function parseJsonc(text: string): JsoncResult;
