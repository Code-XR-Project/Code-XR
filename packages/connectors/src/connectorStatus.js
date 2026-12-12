// @ts-check
/**
 * #708 / #782: the connection state of an AI agent, a model provider or an
 * MCP server, defined once for the Code-XR IDE's Connectors page and the VS
 * Code extension's AI agents view. Each status is a dot tone (never shown
 * without its word), a health for the summary and the filter, and a word key
 * the host translates. No imports, no strings shown to people.
 */

/** @typedef {import('./connectorStatus').ConnectorStatus} ConnectorStatus */
/** @typedef {import('./connectorStatus').ConnectorHealth} ConnectorHealth */

export const CONNECTOR_FILTERS = Object.freeze(/** @type {const} */ (['all', 'connected', 'attention']));

export const PRESET_MONOGRAMS = Object.freeze({ claude: 'CC', codex: 'CX', gemini: 'GM' });
export const SERVER_MONOGRAMS = Object.freeze({ ollama: 'OL', lmstudio: 'LM', llamacpp: 'LC', vllm: 'VL', jan: 'JN', localai: 'LA' });
export const PROVIDER_MONOGRAMS = Object.freeze({ anthropic: 'AN', openai: 'OA', gemini: 'GM', openrouter: 'OR', nous: 'NP' });

/**
 * Two capitals for a name: the first letters of its first two words
 * ("Gemini CLI" → "GC"), the capitals of a single camel-cased word
 * ("OpenRouter" → "OR"), else its first two letters ("filesystem" → "FI").
 * @param {string} name
 */
export function monogram(name) {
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

/**
 * An agent's status from its availability. `checking` while the host probes it.
 * A preset that is not installed is an offer, not a problem; a local model or a
 * custom command that cannot be found is.
 * @param {{ availability: import('./connectorStatus').AgentAvailability, local?: boolean, preset?: string | null }} agent
 * @param {boolean} [checking]
 * @returns {ConnectorStatus}
 */
export function agentStatus(agent, checking = false) {
    if (checking) {
        return { tone: 'busy', word: 'checking', health: agent.availability === 'ready' ? 'connected' : 'idle' };
    }
    switch (agent.availability) {
        case 'ready':
            return { tone: 'ok', word: 'ready', health: 'connected' };
        case 'needs-login':
            return { tone: 'warn', word: 'signedOut', health: 'attention' };
        case 'error':
            return { tone: 'crit', word: 'failed', health: 'attention' };
        case 'available':
            return { tone: 'idle', word: agent.local ? 'available' : 'installed', health: 'idle' };
        case 'missing':
        default:
            if (agent.local) {
                return { tone: 'crit', word: 'unavailable', health: 'attention' };
            }
            return agent.preset
                ? { tone: 'idle', word: 'notInstalled', health: 'idle' }
                : { tone: 'crit', word: 'notFound', health: 'attention' };
    }
}

/**
 * A model provider's status: its last test in this window wins, then whether a key is stored.
 * @param {{ hasKey: boolean, requiresKey: boolean, test?: { ok: boolean } | undefined }} provider
 * @returns {ConnectorStatus}
 */
export function providerStatus(provider) {
    if (provider.test && !provider.test.ok) {
        return { tone: 'crit', word: 'failed', health: 'attention' };
    }
    if (provider.test?.ok) {
        return { tone: 'ok', word: 'connected', health: 'connected' };
    }
    if (provider.hasKey) {
        return { tone: 'ok', word: 'keyStored', health: 'connected' };
    }
    return provider.requiresKey
        ? { tone: 'warn', word: 'noKey', health: 'attention' }
        : { tone: 'ok', word: 'noKeyNeeded', health: 'connected' };
}

/**
 * An MCP server's status: switched off wins over what it last did.
 * @param {{ enabled: boolean, status: 'stopped' | 'connecting' | 'ready' | 'error' }} server
 * @returns {ConnectorStatus}
 */
export function mcpStatus(server) {
    if (!server.enabled) {
        return { tone: 'idle', word: 'off', health: 'idle' };
    }
    switch (server.status) {
        case 'ready':
            return { tone: 'ok', word: 'connected', health: 'connected' };
        case 'connecting':
            return { tone: 'busy', word: 'connecting', health: 'idle' };
        case 'error':
            return { tone: 'crit', word: 'failed', health: 'attention' };
        case 'stopped':
        default:
            return { tone: 'idle', word: 'notConnected', health: 'idle' };
    }
}

/**
 * Counts for a summary strip.
 * @param {Iterable<ConnectorHealth>} healths
 */
export function summarize(healths) {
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

/**
 * "3 connected · 1 needs attention", with the host's words; `none` when nothing is connected or broken.
 * @param {{ connected: number, attention: number }} summary
 * @param {import('./connectorStatus').SummaryWords} words
 */
export function summaryText(summary, words) {
    if (summary.connected === 0 && summary.attention === 0) {
        return words.none;
    }
    const parts = [words.connected(summary.connected)];
    if (summary.attention > 0) {
        parts.push(words.attention(summary.attention));
    }
    return parts.join(words.separator ?? ' · ');
}

/**
 * @param {ConnectorHealth} health
 * @param {'all' | 'connected' | 'attention'} filter
 */
export function matchesFilter(health, filter) {
    return filter === 'all' || health === filter;
}

/**
 * A saved filter back to a filter; anything else is All.
 * @param {string | null | undefined} value
 * @returns {'all' | 'connected' | 'attention'}
 */
export function parseFilter(value) {
    return value === 'connected' || value === 'attention' ? value : 'all';
}

/** @type {Readonly<Record<ConnectorHealth, number>>} */
const HEALTH_RANK = Object.freeze({ attention: 0, connected: 1, idle: 2 });

/**
 * What needs the person first, then what works, then the rest; by name inside each.
 * @template T
 * @param {readonly T[]} items
 * @param {(item: T) => { health: ConnectorHealth, name: string }} key
 * @returns {T[]}
 */
export function sortByHealth(items, key) {
    return [...items].sort((a, b) => {
        const left = key(a);
        const right = key(b);
        return HEALTH_RANK[left.health] - HEALTH_RANK[right.health] || left.name.localeCompare(right.name);
    });
}
