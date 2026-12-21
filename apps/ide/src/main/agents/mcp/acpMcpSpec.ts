import type { McpServer } from '@agentclientprotocol/sdk';

/**
 * #824: an MCP server of the person's (Connectors > MCP servers) as an ACP
 * `McpServer`, for `session/new` / `session/load` / fork of a coding agent
 * (Claude Code, Codex, Gemini CLI). Pure: the registry hands in the secrets
 * it read from the vault, in the main process; nothing here reaches the page.
 *
 * - stdio: command, args and the env values that are set (an unset variable
 *   is inherited by the agent's process, as in the IDE's own start).
 * - http: url, plus `Authorization: Bearer <token>` when one is stored; only
 *   when the agent advertises `agentCapabilities.mcpCapabilities.http`.
 *
 * Every agent must support stdio (ACP baseline); http is optional, so an
 * agent that does not advertise it never receives one.
 */

export interface AgentMcpCapabilities {
    readonly http: boolean;
    readonly sse: boolean;
}

/** Why a chosen server is not passed to an agent. */
export type AgentMcpUnsupported =
    /** A remote server, and the agent does not take remote (http) MCP servers. */
    | 'http-unsupported'
    /** A remote server, and the agent has not started yet, so its capabilities are unknown. */
    | 'http-unknown';

export interface AcpSpecSource {
    readonly slug: string;
    readonly transport: 'stdio' | 'http';
    readonly command: string;
    readonly args: readonly string[];
    readonly url: string;
}

export interface AcpSpecSecrets {
    /** Only the variables that have a value. */
    readonly env: Readonly<Record<string, string>>;
    readonly token?: string | undefined;
}

export type AcpSpecResult =
    | { readonly ok: true; readonly spec: McpServer }
    | { readonly ok: false; readonly reason: AgentMcpUnsupported };

/** The name the IDE's own server goes by in every chat; a person's server never takes it. */
export const RESERVED_ACP_NAMES: readonly string[] = ['code-xr'];

/** `agentCapabilities.mcpCapabilities` of an `initialize` answer, read defensively. */
export function capabilitiesOf(agentCapabilities: unknown): AgentMcpCapabilities {
    const mcp = (agentCapabilities as { readonly mcpCapabilities?: { readonly http?: unknown; readonly sse?: unknown } } | null | undefined)?.mcpCapabilities;
    return { http: mcp?.http === true, sse: mcp?.sse === true };
}

/** Whether an agent can take a server of this transport; null when it can. */
export function unsupportedReason(transport: 'stdio' | 'http', capabilities: AgentMcpCapabilities | null): AgentMcpUnsupported | null {
    if (transport === 'stdio') {
        return null;
    }
    if (!capabilities) {
        return 'http-unknown';
    }
    return capabilities.http ? null : 'http-unsupported';
}

/** A server's name in the chat: its slug, kept clear of the IDE's own server and of the other names. */
export function acpServerName(slug: string, taken: readonly string[]): string {
    const used = new Set([...RESERVED_ACP_NAMES, ...taken]);
    let name = slug;
    for (let index = 2; used.has(name); index++) {
        name = `${slug}-${index}`;
    }
    return name;
}

export function acpServerSpec(source: AcpSpecSource, secrets: AcpSpecSecrets, capabilities: AgentMcpCapabilities | null, name: string = source.slug): AcpSpecResult {
    const reason = unsupportedReason(source.transport, capabilities);
    if (reason) {
        return { ok: false, reason };
    }
    if (source.transport === 'stdio') {
        return {
            ok: true,
            spec: {
                name,
                command: source.command,
                args: [...source.args],
                env: Object.entries(secrets.env).map(([variable, value]) => ({ name: variable, value })),
            },
        };
    }
    return {
        ok: true,
        spec: {
            type: 'http',
            name,
            url: source.url,
            headers: secrets.token ? [{ name: 'Authorization', value: `Bearer ${secrets.token}` }] : [],
        },
    };
}
