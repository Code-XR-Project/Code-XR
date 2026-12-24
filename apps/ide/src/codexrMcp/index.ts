import { createStdioTransport } from '@codexr/core/agent-context/mcpStdioTransport';
import { createAgentMcpServer, parseArgs } from './server.ts';
import { errorText } from '../shared/errorText.ts';

/**
 * Entry of the Code-XR MCP server (AF10), bundled on its own into
 * out/codexrMcp/index.cjs. The IDE hands it to each external agent in ACP
 * `session/new` as a stdio server run by the IDE's own Node, so no system
 * Node is needed:
 *
 *   <the IDE's node> out/codexrMcp/index.cjs --root <project> --analysis <dir>  [--state <file>]
 *
 * stdout carries the protocol (newline-delimited JSON-RPC); diagnostics go to stderr only.
 */

async function main(): Promise<void> {
    // #1215: the server the hosts offer agents: while the data tools are paused, only the data CODEXR_AGENT_DATA allows.
    const server = createAgentMcpServer(parseArgs(process.argv.slice(2)), undefined, { servesFunctions: true });
    await server.connect(createStdioTransport());
}

main().catch((error: unknown) => {
    process.stderr.write(`[code-xr-mcp] ${errorText(error)}\n`);
    process.exit(1);
});
