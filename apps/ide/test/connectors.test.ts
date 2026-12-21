// #708: the Connectors page's model: cards, statuses, the summary and the filter.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../src/shared/i18n/i18n.ts';
import type { AgentView } from '../src/shared/agentSession.ts';
import type { McpServerView, ProviderView } from '../src/shared/agents.ts';
import {
    acpAgents, agentCard, agentStatus, CONNECTORS_TAB_ID, matchesFilter, mcpHealth, mcpStatus, monogram, parseFilter, providerCard, sortCards, summarize, summaryText,
} from '../src/renderer/connectors/connectorsModel.ts';
import { isSchemeId } from '../src/renderer/editor/customEditorRegistry.ts';
import { agentCommands } from '../src/renderer/agents/agentCommands.ts';

function agent(overrides: Partial<AgentView>): AgentView {
    return { ref: 'acp:x', name: 'X', kind: 'acp', description: 'An agent.', availability: 'ready', ...overrides };
}
function provider(overrides: Partial<ProviderView>): ProviderView {
    return { id: 'p1', kind: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', hasKey: true, keyHint: 'abcd', keyStorage: 'os-encrypted', ...overrides };
}
function server(overrides: Partial<McpServerView>): McpServerView {
    return { id: 'm1', name: 'GitHub', transport: 'stdio', command: 'npx', args: [], url: '', hasToken: false, env: [], enabled: true, status: 'ready', tools: [], ...overrides };
}

describe('connectors model (#708)', () => {
    beforeEach(() => setLocale('en'));

    it('has a scheme id, so the tab never collides with a file and is restored by its resolver', () => {
        assert.equal(isSchemeId(CONNECTORS_TAB_ID), true);
    });

    it('makes two-letter monograms from names', () => {
        assert.equal(monogram('Gemini CLI'), 'GC');
        assert.equal(monogram('OpenRouter'), 'OR');
        assert.equal(monogram('filesystem'), 'FI');
        assert.equal(monogram('my-server'), 'MS');
        assert.equal(monogram(''), '?');
        assert.equal(monogram('Ñandú'), 'NA');
    });

    it('uses fixed monograms for the presets and the local servers', () => {
        assert.equal(agentCard(agent({ preset: 'claude', name: 'Claude Code' })).monogram, 'CC');
        assert.equal(agentCard(agent({ preset: 'codex', name: 'Codex' })).monogram, 'CX');
        assert.equal(agentCard(agent({ preset: 'gemini', name: 'Gemini CLI' })).monogram, 'GM');
        assert.equal(agentCard(agent({ name: 'Qwen', local: { server: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder', hasKey: false } })).monogram, 'OL');
    });

    it('maps availability to a dot, a word and a health', () => {
        assert.deepEqual(agentStatus(agent({ availability: 'ready' })), { tone: 'ok', word: 'Ready', health: 'connected' });
        assert.deepEqual(agentStatus(agent({ availability: 'needs-login' })), { tone: 'warn', word: 'Signed out', health: 'attention' });
        assert.deepEqual(agentStatus(agent({ availability: 'error' })), { tone: 'crit', word: 'Failed', health: 'attention' });
        assert.deepEqual(agentStatus(agent({ availability: 'available' })), { tone: 'idle', word: 'Not checked', health: 'idle' });
        // A preset not installed is an offer, not a problem; a custom command that is not found is.
        assert.deepEqual(agentStatus(agent({ availability: 'missing', preset: 'codex' })), { tone: 'idle', word: 'Not installed', health: 'idle' });
        assert.deepEqual(agentStatus(agent({ availability: 'missing' })), { tone: 'crit', word: 'Not found', health: 'attention' });
        assert.equal(agentStatus(agent({ availability: 'ready' }), true).word, 'Checking...');
        assert.equal(agentStatus(agent({ availability: 'ready' }), true).tone, 'busy');
    });

    it('shows a local model\'s server and model, and a CLI agent\'s version', () => {
        const local = agentCard(agent({ name: 'Qwen', local: { server: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen', hasKey: true } }));
        assert.equal(local.kindLabel, 'Local model');
        assert.deepEqual(local.facts.map((fact) => [fact.label, fact.value]), [
            ['Server', 'LM Studio'], ['Model', 'qwen'], ['Endpoint', 'http://127.0.0.1:1234/v1'], ['API key', 'In the system keychain'],
        ]);
        const claude = agentCard(agent({ preset: 'claude', name: 'Claude Code', installedVersion: '0.9.1' }));
        assert.equal(claude.kindLabel, 'CLI agent');
        assert.deepEqual(claude.facts[0], { label: 'Version', value: '0.9.1', mono: true });
    });

    it('puts a failing agent\'s detail in the problem strip, not in its description', () => {
        const failed = agentCard(agent({ availability: 'error', detail: 'spawn claude ENOENT', description: 'Anthropic\'s agent.' }));
        assert.equal(failed.problem, 'spawn claude ENOENT');
        assert.equal(failed.description, 'Anthropic\'s agent.');
        const fine = agentCard(agent({ availability: 'ready', detail: 'Signed in as you', description: 'Anthropic\'s agent.' }));
        assert.equal(fine.problem, undefined);
        assert.equal(fine.description, 'Signed in as you');
    });

    it('describes a preset in the person\'s language, without the main process\'s npm sentence (#855)', () => {
        const missing = agentCard(agent({ preset: 'gemini', name: 'Gemini CLI', availability: 'missing', detail: 'Gemini CLI is not installed. Press Install, or install it yourself with: npm install -g @google/gemini-cli' }));
        assert.equal(missing.statusWord, 'Not installed');
        assert.equal(missing.description, 'Google\'s coding agent. Signs in with Google or an API key.');
        assert.equal(missing.problem, undefined);
        const signedIn = agentCard(agent({ preset: 'claude', name: 'Claude Code', availability: 'ready', detail: 'Signed in as you' }));
        assert.equal(signedIn.description, 'Signed in as you');
        setLocale('es');
        try {
            assert.equal(agentCard(agent({ preset: 'codex', name: 'Codex', availability: 'missing', detail: 'Codex is not installed.' })).description, 'El agente de programación de OpenAI. Inicia sesión con ChatGPT o con una clave de API.');
        } finally {
            setLocale('en');
        }
    });

    it('tells providers apart by key and by their last test', () => {
        assert.equal(providerCard(provider({})).statusWord, 'Key stored');
        assert.equal(providerCard(provider({})).health, 'connected');
        const noKey = providerCard(provider({ hasKey: false, keyHint: '' }));
        assert.equal(noKey.statusWord, 'No key');
        assert.equal(noKey.health, 'attention');
        assert.equal(providerCard(provider({ kind: 'openai-compatible', hasKey: false, keyHint: '', keyStorage: 'none' })).statusWord, 'No key needed');
        const tested = providerCard(provider({}), { ok: true, models: 12 });
        assert.equal(tested.statusWord, 'Connected');
        assert.equal(tested.facts.find((fact) => fact.label === 'Models')?.value, '12');
        const broken = providerCard(provider({}), { ok: false, error: '401 invalid key' });
        assert.equal(broken.tone, 'crit');
        assert.equal(broken.problem, '401 invalid key');
        assert.equal(providerCard(provider({})).facts.find((fact) => fact.label === 'API key')?.value, 'In the system keychain (…abcd)');
        assert.equal(providerCard(provider({ keyStorage: 'session-only' })).facts.find((fact) => fact.label === 'API key')?.value, 'Until the IDE closes (…abcd)');
    });

    it('maps MCP servers: off wins, failures need attention', () => {
        assert.equal(mcpStatus(server({ enabled: false, status: 'error' })).word, 'Off');
        assert.equal(mcpStatus(server({ status: 'ready' })).health, 'connected');
        assert.equal(mcpStatus(server({ status: 'error' })).health, 'attention');
        assert.equal(mcpStatus(server({ status: 'connecting' })).tone, 'busy');
        assert.equal(mcpStatus(server({ status: 'stopped' })).word, 'Not connected');
        assert.deepEqual([...mcpHealth([server({ id: 'a' }), server({ id: 'b', status: 'error' })])], [['a', 'connected'], ['b', 'attention']]);
    });

    it('counts and words the summary', () => {
        const counts = summarize(['connected', 'connected', 'attention', 'idle']);
        assert.deepEqual(counts, { total: 4, connected: 2, attention: 1 });
        assert.equal(summaryText(counts), '2 connected · 1 needs attention');
        assert.equal(summaryText(summarize(['connected', 'attention', 'attention'])), '1 connected · 2 need attention');
        assert.equal(summaryText(summarize(['connected'])), '1 connected');
        assert.equal(summaryText(summarize(['idle'])), 'Nothing connected yet');
        assert.equal(summaryText(summarize(['attention'])), '0 connected · 1 needs attention');
    });

    it('speaks Spanish too', () => {
        setLocale('es');
        assert.equal(summaryText(summarize(['connected', 'attention'])), '1 conectado · 1 requiere atención');
        assert.equal(agentStatus(agent({ availability: 'needs-login' })).word, 'Sin sesión');
    });

    it('filters by health and reads a saved filter safely', () => {
        assert.equal(matchesFilter('idle', 'all'), true);
        assert.equal(matchesFilter('idle', 'connected'), false);
        assert.equal(matchesFilter('attention', 'attention'), true);
        assert.equal(parseFilter('attention'), 'attention');
        assert.equal(parseFilter('nonsense'), 'all');
        assert.equal(parseFilter(null), 'all');
    });

    it('puts what needs the person first, then what works, by name', () => {
        const cards = sortCards([
            agentCard(agent({ ref: 'acp:b', name: 'B', availability: 'available' })),
            agentCard(agent({ ref: 'acp:z', name: 'Z', availability: 'ready' })),
            agentCard(agent({ ref: 'acp:a', name: 'A', availability: 'ready' })),
            agentCard(agent({ ref: 'acp:e', name: 'E', availability: 'error' })),
        ]);
        assert.deepEqual(cards.map((card) => card.name), ['E', 'A', 'Z', 'B']);
    });

    it('shows only ACP agents as cards', () => {
        assert.deepEqual(acpAgents([agent({ ref: 'acp:a' }), agent({ ref: 'builtin:p', kind: 'builtin' })]).map((entry) => entry.ref), ['acp:a']);
    });

    it('adds "Agents: Open Connectors" to the palette when the page exists', () => {
        const targets = { showAgents: () => undefined, addProvider: () => undefined, newChat: () => undefined };
        assert.equal(agentCommands(targets).some((command) => command.id === 'agents.openConnectors'), false);
        let opened = 0;
        const command = agentCommands({ ...targets, openConnectors: () => { opened += 1; } }).find((entry) => entry.id === 'agents.openConnectors');
        assert.equal(command?.title, 'Open Connectors');
        assert.equal(command?.category, 'Agents');
        void command?.run();
        assert.equal(opened, 1);
    });
});
