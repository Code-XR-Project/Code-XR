import type { McpServer } from '@agentclientprotocol/sdk';
import type { AgentMcpView } from '../../../shared/agents.ts';
import type { AgentMcpCapabilities } from './acpMcpSpec.ts';
import type { AgentMcpSelection } from './agentMcpSelection.ts';
import type { McpRegistry } from './mcpRegistry.ts';

/**
 * #824: the two ends of "MCP servers for this agent": the picker's view (IPC,
 * no secrets) and the specs a chat of that agent gets (session creation, in
 * the main process). The IDE's own Code-XR server is added by the caller,
 * always first and always on.
 */

export function agentMcpView(mcp: Pick<McpRegistry, 'agentViews'>, selection: Pick<AgentMcpSelection, 'serversOf' | 'capabilitiesOf'>, agentRef: string): AgentMcpView {
    const capabilities = selection.capabilitiesOf(agentRef);
    return { agentRef, capabilities, servers: mcp.agentViews(selection.serversOf(agentRef), capabilities) };
}

/** The person's chosen servers for a chat starting now; records what the agent advertised. */
export async function agentMcpSpecs(
    mcp: Pick<McpRegistry, 'acpServers'>,
    selection: Pick<AgentMcpSelection, 'serversOf' | 'recordCapabilities'>,
    agentRef: string,
    capabilities: AgentMcpCapabilities,
    taken: readonly string[],
    log?: (line: string) => void,
): Promise<McpServer[]> {
    await selection.recordCapabilities(agentRef, capabilities);
    const chosen = selection.serversOf(agentRef);
    if (chosen.length === 0) {
        return [];
    }
    const { specs, skipped } = mcp.acpServers(chosen, capabilities, taken);
    for (const item of skipped) {
        log?.(`MCP server "${item.name}" not passed to ${agentRef}: ${item.reason}`);
    }
    return specs;
}
