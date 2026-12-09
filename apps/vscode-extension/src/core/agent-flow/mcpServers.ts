/**
 * MCP (Model Context Protocol) servers in an agent session: which ones the
 * agent had loaded and which of their tools a step called. Agent Flow draws
 * each loaded server as a planet above the city and an MCP call as a link
 * between the calling UFO and that planet (docs/agent-flow/mcp-planets.md).
 *
 * Every agent names an MCP tool after its server; the spellings differ:
 * - Claude Code (transcripts and the IDE's ACP `_meta.claudeCode.toolName`):
 *   `mcp__<server>__<tool>`, the server name sanitised to [A-Za-z0-9_-];
 * - Codex: `<server>__<tool>` as the function name, and `mcp_tool_call_*`
 *   events that carry `{ server, tool }` outright.
 * Pure: no fs, no host.
 */

/** A server and the tool of it a step called. */
export interface McpToolRef {
    server: string;
    tool: string;
}

const CLAUDE_PREFIX = 'mcp__';

/**
 * `mcp__<server>__<tool>` -> { server, tool }. The server is everything up to
 * the first `__` after the prefix (server names may hold single underscores,
 * tool names may hold anything). Null for any other name.
 */
export function parseMcpToolName(name: string | undefined | null): McpToolRef | null {
    if (typeof name !== 'string' || !name.startsWith(CLAUDE_PREFIX)) { return null; }
    const rest = name.slice(CLAUDE_PREFIX.length);
    const split = rest.indexOf('__');
    if (split <= 0 || split + 2 >= rest.length) { return null; }
    return { server: rest.slice(0, split), tool: rest.slice(split + 2) };
}

/**
 * A Codex function name for an MCP tool, `<server>__<tool>` (or the Claude
 * spelling). Codex's own tools never contain `__`, so the separator is enough.
 */
export function parseCodexMcpToolName(name: string | undefined | null): McpToolRef | null {
    const claude = parseMcpToolName(name);
    if (claude) { return claude; }
    if (typeof name !== 'string') { return null; }
    const split = name.indexOf('__');
    if (split <= 0 || split + 2 >= name.length) { return null; }
    return { server: name.slice(0, split), tool: name.slice(split + 2) };
}

/** The servers that tool names (a deferred-tool list, a catalogue) belong to, in first-seen order. */
export function mcpServersOfToolNames(names: ReadonlyArray<unknown>): string[] {
    const servers: string[] = [];
    for (const name of names) {
        const ref = parseMcpToolName(typeof name === 'string' ? name : null);
        if (ref && !servers.includes(ref.server)) { servers.push(ref.server); }
    }
    return servers;
}

/**
 * A server's name as people read it: Claude Code prefixes plugin servers
 * (`plugin_<plugin>_<server>`, `plugin:<plugin>:<server>`) and claude.ai
 * connectors (`claude_ai_<Name>`); the label keeps the last, meaningful part.
 */
export function mcpServerLabel(server: string): string {
    const plugin = /^plugin[_:]([^_:]+)[_:](.+)$/.exec(server);
    if (plugin) { return plugin[2] === plugin[1] ? plugin[1] : `${plugin[2]} (${plugin[1]})`; }
    const connector = /^claude_ai_(.+)$/.exec(server);
    const base = connector ? connector[1] : server;
    return base.replace(/_/g, ' ').trim() || server;
}

/**
 * The key two spellings of one server share: `plugin:pdf-viewer:pdf` (a
 * status list) and `plugin_pdf-viewer_pdf` (its tool names) are one planet.
 */
export function mcpServerKey(server: string): string {
    return server.replace(/[^A-Za-z0-9-]/g, '_');
}
