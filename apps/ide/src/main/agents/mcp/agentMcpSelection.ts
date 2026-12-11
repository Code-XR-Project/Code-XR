import type { JsonKeyValueStore } from '../../core/jsonStore.ts';
import type { AgentMcpCapabilities } from './acpMcpSpec.ts';

/**
 * #824: which of the person's MCP servers each coding agent gets, by agent
 * ref (the ACP agent's id in the catalogue), plus the MCP capabilities each
 * agent last advertised in `initialize`, so the picker can say "this agent
 * does not take remote servers" before a chat starts. Main process only.
 *
 * Off by default: an agent gets nothing but the IDE's own Code-XR server
 * until the person turns a server on for it.
 */

const SELECTION_KEY = 'agentMcpServers';
const CAPABILITIES_KEY = 'agentMcpCapabilities';
const MAX_AGENTS = 256;
const MAX_SERVERS_PER_AGENT = 64;
const AGENT_REF = /^[\w.:@/+-]{1,200}$/;

export class AgentMcpSelection {
    private readonly store: JsonKeyValueStore;

    constructor(store: JsonKeyValueStore) {
        this.store = store;
    }

    /** The server ids chosen for an agent, in the order they were turned on. */
    serversOf(agentRef: string): readonly string[] {
        const value = this.selections()[agentRef];
        return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
    }

    async set(agentRef: unknown, serverId: unknown, enabled: unknown): Promise<readonly string[]> {
        const ref = checkedRef(agentRef);
        if (typeof serverId !== 'string' || !serverId || serverId.length > 200 || typeof enabled !== 'boolean') {
            throw new Error('Invalid MCP server choice.');
        }
        const all = this.selections();
        const others = this.serversOf(ref).filter((id) => id !== serverId);
        const next = enabled ? [...others, serverId].slice(0, MAX_SERVERS_PER_AGENT) : others;
        const updated: Record<string, unknown> = { ...all, [ref]: next };
        if (next.length === 0) {
            delete updated[ref];
        }
        if (Object.keys(updated).length > MAX_AGENTS) {
            throw new Error('Too many agents with MCP servers.');
        }
        await this.store.update(SELECTION_KEY, updated);
        return next;
    }

    /** Drops a removed server from every agent. */
    async forgetServer(serverId: string): Promise<void> {
        const all = this.selections();
        let changed = false;
        const updated: Record<string, readonly string[]> = {};
        for (const [ref, ids] of Object.entries(all)) {
            const kept = Array.isArray(ids) ? ids.filter((id) => id !== serverId) : [];
            changed ||= kept.length !== (Array.isArray(ids) ? ids.length : 0);
            if (kept.length > 0) {
                updated[ref] = kept;
            }
        }
        if (changed) {
            await this.store.update(SELECTION_KEY, updated);
        }
    }

    /** What the agent advertised the last time it started, or null before its first chat. */
    capabilitiesOf(agentRef: string): AgentMcpCapabilities | null {
        const all = this.store.get<Record<string, unknown>>(CAPABILITIES_KEY, {});
        const value = all && typeof all === 'object' ? all[agentRef] : undefined;
        if (!value || typeof value !== 'object') {
            return null;
        }
        const record = value as { http?: unknown; sse?: unknown };
        return { http: record.http === true, sse: record.sse === true };
    }

    async recordCapabilities(agentRef: string, capabilities: AgentMcpCapabilities): Promise<void> {
        if (!AGENT_REF.test(agentRef)) {
            return;
        }
        const previous = this.capabilitiesOf(agentRef);
        if (previous && previous.http === capabilities.http && previous.sse === capabilities.sse) {
            return;
        }
        const all = this.store.get<Record<string, unknown>>(CAPABILITIES_KEY, {});
        const entries = Object.entries(all && typeof all === 'object' ? all : {}).filter(([ref]) => ref !== agentRef).slice(-(MAX_AGENTS - 1));
        await this.store.update(CAPABILITIES_KEY, Object.fromEntries([...entries, [agentRef, { http: capabilities.http, sse: capabilities.sse }]]));
    }

    private selections(): Record<string, unknown> {
        const value = this.store.get<Record<string, unknown>>(SELECTION_KEY, {});
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    }
}

export function checkedRef(agentRef: unknown): string {
    if (typeof agentRef !== 'string' || !AGENT_REF.test(agentRef)) {
        throw new Error('Invalid agent.');
    }
    return agentRef;
}
