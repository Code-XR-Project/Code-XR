/**
 * The Code-XR MCP server (AF10): the analysis queries offered over the Model
 * Context Protocol to the external agents the IDE starts (Claude Code, Codex,
 * Gemini CLI over ACP), so they reason over the same measurements and
 * predictions the person sees in XR.
 *
 * Since #641 it is the shared server of `@codexr/core/agent-context`
 * (dependency-free JSON-RPC, read-only by construction: the state file and
 * the analysis folder, never Git, a write or a socket), the same one VS Code
 * registers. The IDE keeps this module as its import path and the stdio entry
 * (index.ts) beside it.
 */
export {
    CODEXR_MCP_NAME, CODEXR_MCP_VERSION, createAgentMcpServer, createCodexrMcpServer, mcpDescription, mcpToolOf, parseArgs, toAnalysisPath, type CodexrMcpOptions,
} from '@codexr/core/agent-context/codexrMcpServer';
