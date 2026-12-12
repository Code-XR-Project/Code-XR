import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { AgentView, RememberedDecision } from '../../shared/agentSession.ts';
import { PROVIDER_DESCRIPTORS, type McpServerView, type ProviderView } from '../../shared/agents.ts';
import { LOCAL_SERVER_PRESETS, isLocalServerId } from '@codexr/local-models/servers.ts';
import * as shared from '@codexr/connectors/connectorStatus.js';
import type { ConnectorFilter, ConnectorHealth, ConnectorStatus, ConnectorSummary, ConnectorTone, StatusWord } from '@codexr/connectors/connectorStatus.js';

/**
 * #708: the pure side of the Connectors page. Every AI agent, model provider
 * and MCP server the IDE knows about becomes a card view-model here (monogram,
 * kind, a status dot with a word, a few facts), and the page header counts
 * them. No DOM, so the unit tests run it under Node.
 *
 * #782: the status rules (tone, health, word), the summary, the filter and the
 * monograms are packages/connectors, shared with the VS Code extension's AI
 * AGENTS view; this module gives them the IDE's words (the i18n catalogue).
 */

/** The tab's id (a scheme id, so it never collides with a file path); saved and restored with the session. */
export const CONNECTORS_TAB_ID = 'connectors:';

export type ConnectorKind = 'agent' | 'provider' | 'mcp';

/**
 * Where a connector stands, for the summary and the filter:
 * connected (works now), attention (broken or blocked, the person can fix it),
 * idle (fine as it is: not installed, not checked yet, switched off).
 * The dot's tone is its colour role; the word beside it always says the same in text.
 */
export type { ConnectorFilter, ConnectorHealth, ConnectorSummary, ConnectorTone };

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

export const CONNECTOR_FILTERS: readonly ConnectorFilter[] = shared.CONNECTOR_FILTERS;
const { PRESET_MONOGRAMS, SERVER_MONOGRAMS, PROVIDER_MONOGRAMS } = shared;

/** The IDE's word for each shared status word. */
const STATUS_KEYS: Readonly<Record<StatusWord, MessageKey>> = {
    ready: 'connectors.status.ready',
    signedOut: 'connectors.status.signedOut',
    failed: 'connectors.status.failed',
    checking: 'connectors.status.checking',
    installed: 'connectors.status.installed',
    available: 'connectors.status.available',
    notInstalled: 'connectors.status.notInstalled',
    notFound: 'connectors.status.notFound',
    unavailable: 'connectors.status.unavailable',
    connected: 'connectors.status.connected',
    keyStored: 'connectors.status.keyStored',
    noKey: 'connectors.status.noKey',
    noKeyNeeded: 'connectors.status.noKeyNeeded',
    off: 'connectors.status.off',
    connecting: 'connectors.status.connecting',
    notConnected: 'connectors.status.notConnected',
};

type WordedStatus = { tone: ConnectorTone; word: string; health: ConnectorHealth };

function worded(status: ConnectorStatus): WordedStatus {
    return { tone: status.tone, word: t(STATUS_KEYS[status.word]), health: status.health };
}

/**
 * Two capitals for a name: the first letters of its first two words
 * ("Gemini CLI" → "GC"), the capitals of a single camel-cased word
 * ("OpenRouter" → "OR"), else its first two letters ("filesystem" → "FI").
 */
export const monogram: (name: string) => string = shared.monogram;

/** #855: each preset's one-line description, localized (the main process's own is English). */
const PRESET_TEXTS: Readonly<Record<NonNullable<AgentView['preset']>, MessageKey>> = {
    claude: 'connectors.preset.claude',
    codex: 'connectors.preset.codex',
    gemini: 'connectors.preset.gemini',
};

function localServerLabel(server: string): string {
    return isLocalServerId(server) ? LOCAL_SERVER_PRESETS[server].label : server;
}

/** The status of an ACP agent; `checking` while the page probes it. */
export function agentStatus(agent: AgentView, checking = false): WordedStatus {
    return worded(shared.agentStatus({ availability: agent.availability, local: Boolean(agent.local), preset: agent.preset }, checking));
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
    // #855: a preset says what it is in the person's language. When it is missing, the status word says
    // "Not installed" and the Install flow shows the package before anything is downloaded, so the main
    // process's English "install it yourself with npm" sentence is not repeated on the card.
    const presetText = agent.preset ? t(PRESET_TEXTS[agent.preset]) : null;
    const description = presetText && (problem || agent.availability === 'missing' || !agent.detail)
        ? presetText
        : problem ? agent.description : agent.detail ?? agent.description;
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
        description,
        ...(problem ? { problem } : {}),
        facts,
    };
}

/** What a provider's last Test said in this window, when it ran. */
export type ProviderTest = { readonly ok: true; readonly models: number } | { readonly ok: false; readonly error: string };

/** The card of a model provider (an API key the person gave the IDE's own agents). */
export function providerCard(provider: ProviderView, test?: ProviderTest): ConnectorCard {
    const descriptor = PROVIDER_DESCRIPTORS[provider.kind];
    const { tone, word, health } = worded(shared.providerStatus({ hasKey: provider.hasKey, requiresKey: descriptor.requiresKey, test }));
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
export function mcpStatus(server: McpServerView): WordedStatus {
    return worded(shared.mcpStatus(server));
}

/** The health of every MCP server by id, for the summary and the filter of the mounted MCP section. */
export function mcpHealth(servers: readonly McpServerView[]): Map<string, ConnectorHealth> {
    return new Map(servers.map((server) => [server.id, mcpStatus(server).health]));
}

/** Counts for the header strip. */
export const summarize: (healths: Iterable<ConnectorHealth>) => ConnectorSummary = shared.summarize;

/** "3 connected · 1 needs attention", or "Nothing connected yet". */
export function summaryText(summary: ConnectorSummary): string {
    return shared.summaryText(summary, {
        connected: (count) => (count === 1 ? t('connectors.summaryConnectedOne') : t('connectors.summaryConnected', { count })),
        attention: (count) => (count === 1 ? t('connectors.summaryAttentionOne') : t('connectors.summaryAttentionMany', { count })),
        none: t('connectors.summaryNone'),
    });
}

export const matchesFilter: (health: ConnectorHealth, filter: ConnectorFilter) => boolean = shared.matchesFilter;

export function filterLabel(filter: ConnectorFilter): string {
    return t(filter === 'all' ? 'connectors.filter.all' : filter === 'connected' ? 'connectors.filter.connected' : 'connectors.filter.attention');
}

/** A saved filter (localStorage) back to a filter; anything else is All. */
export const parseFilter: (value: string | null) => ConnectorFilter = shared.parseFilter;

/**
 * The order of the agent cards: what needs the person first, then what works,
 * then the rest, by name.
 */
export function sortCards(cards: readonly ConnectorCard[]): ConnectorCard[] {
    return shared.sortByHealth(cards, (card) => card);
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
