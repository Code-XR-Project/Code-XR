import { t } from '../../shared/i18n/i18n.ts';
import type { AgentView, RememberedDecision } from '../../shared/agentSession.ts';
import { PROVIDER_DESCRIPTORS, type McpServerView, type ProviderView } from '../../shared/agents.ts';
import { LOCAL_SERVER_PRESETS, isLocalServerId } from '@codexr/local-models/servers.ts';

/**
 * #708: the pure side of the Connectors page. Every AI agent, model provider
 * and MCP server the IDE knows about becomes a card view-model here (monogram,
 * kind, a status dot with a word, a few facts), and the page header counts
 * them. No DOM, so the unit tests run it under Node.
 */

/** The tab's id (a scheme id, so it never collides with a file path); saved and restored with the session. */
export const CONNECTORS_TAB_ID = 'connectors:';

export type ConnectorKind = 'agent' | 'provider' | 'mcp';

/**
 * Where a connector stands, for the summary and the filter:
 * connected (works now), attention (broken or blocked, the person can fix it),
 * idle (fine as it is: not installed, not checked yet, switched off).
 */
export type ConnectorHealth = 'connected' | 'attention' | 'idle';

/** The dot's colour role; the word beside it always says the same in text. */
export type ConnectorTone = 'ok' | 'warn' | 'crit' | 'idle' | 'busy';

export interface ConnectorFact {
    readonly label: string;
    readonly value: string;
    /** Rendered in the monospace face (commands, URLs, model ids). */
    readonly mono?: boolean;
}

export interface ConnectorCard {
    /** Unique across the page: `agent:<ref>`, `provider:<id>`, `mcp:<id>`. */
    readonly key: string;
    readonly kind: ConnectorKind;
    readonly name: string;
    /** Two letters for the tile (no logos: nothing is fetched). */
    readonly monogram: string;
    /** "CLI agent", "Local model", "Anthropic"… */
    readonly kindLabel: string;
    readonly tone: ConnectorTone;
    readonly statusWord: string;
    readonly health: ConnectorHealth;
    /** One or two sentences under the name. */
    readonly description: string;
    /** Shown as an alert strip when the connector failed or is blocked. */
    readonly problem?: string;
    readonly facts: readonly ConnectorFact[];
}

export type ConnectorFilter = 'all' | 'connected' | 'attention';
export const CONNECTOR_FILTERS: readonly ConnectorFilter[] = ['all', 'connected', 'attention'];

export interface ConnectorSummary {
    readonly total: number;
    readonly connected: number;
    readonly attention: number;
}

const PRESET_MONOGRAMS: Readonly<Record<string, string>> = { claude: 'CC', codex: 'CX', gemini: 'GM' };
const SERVER_MONOGRAMS: Readonly<Record<string, string>> = { ollama: 'OL', lmstudio: 'LM', llamacpp: 'LC', vllm: 'VL', jan: 'JN', localai: 'LA' };
const PROVIDER_MONOGRAMS: Readonly<Record<string, string>> = { anthropic: 'AN', openai: 'OA', gemini: 'GM', openrouter: 'OR', nous: 'NP' };

/**
 * Two capitals for a name: the first letters of its first two words
 * ("Gemini CLI" → "GC"), the capitals of a single camel-cased word
 * ("OpenRouter" → "OR"), else its first two letters ("filesystem" → "FI").
 */
export function monogram(name: string): string {
    const words = name.normalize('NFKD').replace(/[^\p{L}\p{N}\s_-]/gu, '').split(/[\s_-]+/).filter(Boolean);
    const first = words[0] ?? '';
    if (words.length >= 2) {
        return `${first.charAt(0)}${words[1]?.charAt(0) ?? ''}`.toUpperCase();
    }
    const capitals = first.match(/\p{Lu}/gu) ?? [];
    if (capitals.length >= 2) {
        return `${capitals[0] ?? ''}${capitals[1] ?? ''}`;
    }
    return (first.slice(0, 2) || '?').toUpperCase();
}

function localServerLabel(server: string): string {
    return isLocalServerId(server) ? LOCAL_SERVER_PRESETS[server].label : server;
}

/** The status of an ACP agent; `checking` while the page probes it. */
export function agentStatus(agent: AgentView, checking = false): { tone: ConnectorTone; word: string; health: ConnectorHealth } {
    if (checking) {
        return { tone: 'busy', word: t('connectors.status.checking'), health: agent.availability === 'ready' ? 'connected' : 'idle' };
    }
    switch (agent.availability) {
        case 'ready':
            return { tone: 'ok', word: t('connectors.status.ready'), health: 'connected' };
        case 'needs-login':
            return { tone: 'warn', word: t('connectors.status.signedOut'), health: 'attention' };
        case 'error':
            return { tone: 'crit', word: t('connectors.status.failed'), health: 'attention' };
        case 'available':
            return { tone: 'idle', word: agent.local ? t('connectors.status.available') : t('connectors.status.installed'), health: 'idle' };
        case 'missing':
            // A preset not installed yet is an offer, not a problem; a local model or a custom command that cannot be found is.
            if (agent.local) {
                return { tone: 'crit', word: t('connectors.status.unavailable'), health: 'attention' };
            }
            return agent.preset
                ? { tone: 'idle', word: t('connectors.status.notInstalled'), health: 'idle' }
                : { tone: 'crit', word: t('connectors.status.notFound'), health: 'attention' };
    }
}

/** The card of an ACP agent (a preset, a local model or a custom command). */
export function agentCard(agent: AgentView, checking = false): ConnectorCard {
    const status = agentStatus(agent, checking);
    const facts: ConnectorFact[] = [];
    let kindLabel = t('connectors.kind.customAgent');
    let mark = monogram(agent.name);
    if (agent.local) {
        kindLabel = t('connectors.kind.localModel');
        mark = SERVER_MONOGRAMS[agent.local.server] ?? mark;
        facts.push(
            { label: t('connectors.fact.server'), value: localServerLabel(agent.local.server) },
            { label: t('connectors.fact.model'), value: agent.local.model, mono: true },
            { label: t('connectors.fact.endpoint'), value: agent.local.baseUrl, mono: true },
            { label: t('connectors.fact.key'), value: agent.local.hasKey ? t('connectors.key.keychain') : t('connectors.key.none') },
        );
    } else if (agent.preset) {
        kindLabel = t('connectors.kind.cliAgent');
        mark = PRESET_MONOGRAMS[agent.preset] ?? mark;
        if (agent.installedVersion) {
            facts.push({ label: t('connectors.fact.version'), value: agent.installedVersion, mono: true });
        }
        if (agent.availability !== 'missing') {
            facts.push({ label: t('connectors.fact.signIn'), value: agent.keySaved ? t('connectors.key.saved') : t('connectors.key.vendor') });
        }
    }
    const problem = status.health === 'attention' && agent.detail ? agent.detail : undefined;
    return {
        key: `agent:${agent.ref}`,
        kind: 'agent',
        name: agent.name,
        monogram: mark,
        kindLabel,
        tone: status.tone,
        statusWord: status.word,
        health: status.health,
        // The detail is the description's replacement when it says something the problem strip does not already say.
        description: problem ? agent.description : agent.detail ?? agent.description,
        ...(problem ? { problem } : {}),
        facts,
    };
}

/** What a provider's last Test said in this window, when it ran. */
export type ProviderTest = { readonly ok: true; readonly models: number } | { readonly ok: false; readonly error: string };

/** The card of a model provider (an API key the person gave the IDE's own agents). */
export function providerCard(provider: ProviderView, test?: ProviderTest): ConnectorCard {
    const descriptor = PROVIDER_DESCRIPTORS[provider.kind];
    let tone: ConnectorTone;
    let word: string;
    let health: ConnectorHealth;
    if (test && !test.ok) {
        tone = 'crit';
        word = t('connectors.status.failed');
        health = 'attention';
    } else if (test?.ok) {
        tone = 'ok';
        word = t('connectors.status.connected');
        health = 'connected';
    } else if (provider.hasKey) {
        tone = 'ok';
        word = t('connectors.status.keyStored');
        health = 'connected';
    } else if (descriptor.requiresKey) {
        tone = 'warn';
        word = t('connectors.status.noKey');
        health = 'attention';
    } else {
        tone = 'ok';
        word = t('connectors.status.noKeyNeeded');
        health = 'connected';
    }
    const keyValue = provider.hasKey
        ? `${provider.keyStorage === 'session-only' ? t('connectors.key.session') : t('connectors.key.keychain')}${provider.keyHint ? ` (…${provider.keyHint})` : ''}`
        : descriptor.requiresKey ? t('connectors.key.none') : t('connectors.key.notNeeded');
    return {
        key: `provider:${provider.id}`,
        kind: 'provider',
        name: provider.label,
        monogram: PROVIDER_MONOGRAMS[provider.kind] ?? monogram(provider.label),
        kindLabel: descriptor.label,
        tone,
        statusWord: word,
        health,
        description: '',
        ...(test && !test.ok ? { problem: test.error } : {}),
        facts: [
            { label: t('connectors.fact.endpoint'), value: provider.baseUrl, mono: true },
            { label: t('connectors.fact.key'), value: keyValue },
            { label: t('connectors.fact.models'), value: test?.ok ? String(test.models) : t('connectors.models.untested') },
        ],
    };
}

/** The status of an MCP server: switched off wins over what it last did. */
export function mcpStatus(server: McpServerView): { tone: ConnectorTone; word: string; health: ConnectorHealth } {
    if (!server.enabled) {
        return { tone: 'idle', word: t('connectors.status.off'), health: 'idle' };
    }
    switch (server.status) {
        case 'ready':
            return { tone: 'ok', word: t('connectors.status.connected'), health: 'connected' };
        case 'connecting':
            return { tone: 'busy', word: t('connectors.status.connecting'), health: 'idle' };
        case 'error':
            return { tone: 'crit', word: t('connectors.status.failed'), health: 'attention' };
        case 'stopped':
            return { tone: 'idle', word: t('connectors.status.notConnected'), health: 'idle' };
    }
}

/** The health of every MCP server by id, for the summary and the filter of the mounted MCP section. */
export function mcpHealth(servers: readonly McpServerView[]): Map<string, ConnectorHealth> {
    return new Map(servers.map((server) => [server.id, mcpStatus(server).health]));
}

/** Counts for the header strip. */
export function summarize(healths: Iterable<ConnectorHealth>): ConnectorSummary {
    let total = 0;
    let connected = 0;
    let attention = 0;
    for (const health of healths) {
        total += 1;
        if (health === 'connected') {
            connected += 1;
        } else if (health === 'attention') {
            attention += 1;
        }
    }
    return { total, connected, attention };
}

/** "3 connected · 1 needs attention", or "Nothing connected yet". */
export function summaryText(summary: ConnectorSummary): string {
    if (summary.connected === 0 && summary.attention === 0) {
        return t('connectors.summaryNone');
    }
    const parts = [summary.connected === 1 ? t('connectors.summaryConnectedOne') : t('connectors.summaryConnected', { count: summary.connected })];
    if (summary.attention > 0) {
        parts.push(summary.attention === 1 ? t('connectors.summaryAttentionOne') : t('connectors.summaryAttentionMany', { count: summary.attention }));
    }
    return parts.join(' · ');
}

export function matchesFilter(health: ConnectorHealth, filter: ConnectorFilter): boolean {
    return filter === 'all' || health === filter;
}

export function filterLabel(filter: ConnectorFilter): string {
    return t(filter === 'all' ? 'connectors.filter.all' : filter === 'connected' ? 'connectors.filter.connected' : 'connectors.filter.attention');
}

/** A saved filter (localStorage) back to a filter; anything else is All. */
export function parseFilter(value: string | null): ConnectorFilter {
    return value === 'connected' || value === 'attention' ? value : 'all';
}

/**
 * The order of the agent cards: what needs the person first, then what works,
 * then the rest; presets before local models before custom agents, by name.
 */
export function sortCards(cards: readonly ConnectorCard[]): ConnectorCard[] {
    const healthRank: Record<ConnectorHealth, number> = { attention: 0, connected: 1, idle: 2 };
    return [...cards].sort((a, b) => healthRank[a.health] - healthRank[b.health] || a.name.localeCompare(b.name));
}

/** The ACP agents the page shows as cards (the built-in profiles get one shared card). */
export function acpAgents(agents: readonly AgentView[]): AgentView[] {
    return agents.filter((agent) => agent.kind === 'acp');
}

/** #770: how many "always" answers each agent has remembered, for the "N permissions remembered" link on its card. */
export function rememberedCounts(list: readonly RememberedDecision[]): ReadonlyMap<string, number> {
    const counts = new Map<string, number>();
    for (const item of list) {
        counts.set(item.agentRef, (counts.get(item.agentRef) ?? 0) + 1);
    }
    return counts;
}
