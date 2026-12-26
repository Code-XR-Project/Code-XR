'use strict';

/**
 * #1094 (epic #1093): the agent connection model the IDE and the extension share.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const core = require(path.join(projectRoot, 'out', 'core', 'agent-connections', 'agentConnections.js'));

test('agents belong to their company; unknown ACP agents are the person\'s own', () => {
    assert.equal(core.agentCompany({ preset: 'claude' }), 'anthropic');
    assert.equal(core.agentCompany({ preset: 'codex' }), 'openai');
    assert.equal(core.agentCompany({ preset: 'gemini' }), 'google');
    assert.equal(core.agentCompany({ local: true, kind: 'acp' }), 'local');
    assert.equal(core.agentCompany({ kind: 'builtin' }), 'builtin');
    assert.equal(core.agentCompany({ kind: 'acp' }), 'custom');
});

test('each availability gives one state, one tone and one next action', () => {
    const view = (availability, extra = {}) => core.agentConnectionView({ preset: 'claude', availability, ...extra });
    assert.deepEqual([view('missing').state, view('missing').action, view('missing').canChat], ['not-installed', 'install', false]);
    assert.deepEqual([view('available').state, view('available').action, view('available').canChat], ['not-checked', 'new-chat', true]);
    assert.deepEqual([view('ready').state, view('ready').tone, view('ready').label], ['connected', 'ok', 'Connected']);
    assert.deepEqual([view('needs-login').action, view('needs-login').tone], ['sign-in', 'warn']);
    assert.deepEqual([view('error').action, view('error').tone], ['fix', 'crit']);
    assert.equal(view('checking').tone, 'busy');
});

test('the detail line says version, sign-in and sync, or the failure on one line', () => {
    assert.equal(core.agentConnectionView({ preset: 'claude', availability: 'ready', version: '0.113.0', syncOn: true }).detail, 'v0.113.0 · Signed in · Chats synced');
    assert.equal(core.agentConnectionView({ preset: 'codex', availability: 'ready', keySaved: true, syncOn: false }).detail, 'API key saved · Chat sync off');
    assert.equal(core.agentConnectionView({ preset: 'gemini', availability: 'missing', syncOn: true }).detail, 'Install it to chat with it');
    assert.equal(core.agentConnectionView({ kind: 'acp', availability: 'error', detail: 'spawn  my-agent\n ENOENT' }).detail, 'spawn my-agent ENOENT');
    const translated = core.agentConnectionView({ preset: 'claude', availability: 'ready' }, { connected: 'Conectado', signedIn: 'Sesión iniciada' });
    assert.deepEqual([translated.label, translated.detail], ['Conectado', 'Sesión iniciada']);
});

test('groups keep the company order and leave empty companies out', () => {
    const agents = [{ n: 'mine', c: 'custom' }, { n: 'gem', c: 'google' }, { n: 'claude', c: 'anthropic' }, { n: 'ollama', c: 'local' }];
    const groups = core.groupByCompany(agents, (agent) => agent.c);
    assert.deepEqual(groups.map((group) => group.company.label), ['Anthropic', 'Google', 'Local models', 'Your agents']);
});

test('the summary puts problems first and its tone is the worst state', () => {
    const summary = core.summarizeConnections(['connected', 'connected', 'needs-sign-in', 'not-installed']);
    assert.equal(summary.tone, 'warn');
    assert.equal(core.summaryText(summary), '1 needs sign-in, 2 connected');
    assert.equal(core.summaryText(core.summarizeConnections(['not-installed'])), 'No agent set up');
    assert.equal(core.summarizeConnections(['error', 'needs-sign-in']).tone, 'crit');
});

test('reconnection backs off and stops; a requested stop never reconnects', () => {
    assert.deepEqual([1, 2, 3, 4].map((attempt) => core.reconnectDelay(attempt)), [1000, 2000, 4000, null]);
    assert.equal(core.reconnectDelay(0), null);
    assert.equal(core.reconnectDelay(5, { maxAttempts: 9, baseDelayMs: 1000, maxDelayMs: 8000 }), 8000);
    assert.equal(core.shouldReconnect({ error: true, requested: false }), true);
    assert.equal(core.shouldReconnect({ error: true, requested: true }), false);
    assert.equal(core.shouldReconnect({ error: false, requested: false }), false);
});

test('#1097 the extension\'s agent rows name the company and the shared state, with chat sync where it applies', async () => {
    const { createFakeVscode, withFakeVscode } = require(path.join(projectRoot, 'test', 'helpers', 'fakeVscode.cjs'));
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { createConnectorAgentItem } = requireOut('features/ai-agents/views/aiAgentsItems.js');
        const row = (id, name, availability, step = null) => ({
            spec: { id, name, vendor: 'x', command: id, installCommand: `install ${id}`, loginCommand: `${id} login` },
            detection: { id, availability, path: availability === 'missing' ? null : `/usr/bin/${id}`, signIn: availability === 'ready' ? 'file' : 'none', evidence: '~/.x' },
            status: { tone: availability === 'ready' ? 'ok' : 'idle', word: 'ready', health: 'idle' },
            word: 'x',
            step,
        });
        const claude = createConnectorAgentItem(row('claude', 'Claude Code', 'ready'), true);
        assert.equal(claude.description, 'Anthropic · Connected · chats synced');
        assert.match(claude.tooltip, /^Anthropic: Connected\. /);
        const codex = createConnectorAgentItem(row('codex', 'Codex', 'needs-login', { kind: 'login', command: 'codex login' }), false);
        assert.equal(codex.description, 'OpenAI · Needs sign-in · chat sync off');
        assert.equal(codex.command.command, 'codeXR.connectors.setUpAgent');
        const gemini = createConnectorAgentItem(row('gemini', 'Gemini CLI', 'missing', { kind: 'install', command: 'npm i -g x' }), true);
        assert.equal(gemini.description, 'Google · Not installed');
    });
});
