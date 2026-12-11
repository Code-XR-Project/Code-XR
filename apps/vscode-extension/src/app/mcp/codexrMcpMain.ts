import { createCodexrMcpServer, parseArgs } from '../../core/agent-context/codexrMcpServer';
import { createStdioTransport } from '../../core/agent-context/mcpStdioTransport';

/**
 * Entry of the Code-XR MCP server (#632), bundled on its own by webpack into
 * dist/codexr-mcp.js (no vscode, no third-party code). VS Code starts it for
 * the agents through the extension's MCP server definition provider
 * (features/ai-agents/services/codexrMcpProvider.ts), with its own Node:
 *
 *   node dist/codexr-mcp.js --root <project> [--analysis <dir>] [--state <file>]
 *
 * stdout carries the protocol; diagnostics go to stderr only. The server
 * ends when its client closes stdin.
 */

async function main(): Promise<void> {
    const server = createCodexrMcpServer(parseArgs(process.argv.slice(2)));
    await server.connect(createStdioTransport());
    process.stdin.on('end', () => process.exit(0));
}

main().catch((error: unknown) => {
    process.stderr.write(`[code-xr-mcp] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
});
