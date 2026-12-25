import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent, methods, RequestError, type AgentContext } from '@agentclientprotocol/sdk';
import { applySessionEvent, emptySession, type AgentSessionMessage, type AgentSessionState, type SessionEvent, type TranscriptItem } from '../src/shared/agentSession.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { AcpConnection } from '../src/main/agentSessions/acpConnection.ts';
import { buildPromptBlocks, isAuthRequiredError, mapAuthMethods, mapConfigOptions, mapSessionUpdate, sliceLines, stopReasonOf } from '../src/main/agentSessions/acpMapping.ts';
import { AgentCatalog, agentEnvironment, findOnPath, diskProbe } from '../src/main/agentSessions/agentCatalog.ts';
import { AgentSessionService, type AgentSessionServiceOptions, type WindowPort } from '../src/main/agentSessions/agentSessionService.ts';
import { keepTail, loginCommandLine } from '../src/main/agentSessions/agentTerminals.ts';
import { SessionStore, projectKey } from '../src/main/agentSessions/sessionStore.ts';
import { splitHunks } from '@codexr/core/agent-review/hunkReview';
import { SessionChanges } from '../src/main/checkpoints/sessionChanges.ts';
import { runGit } from '../src/main/git/gitRunner.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-agent-sessions-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const AT = '2026-11-27T10:00:00.000Z';

function fresh(): AgentSessionState {
    return emptySession({ id: 's1', title: 'New chat', agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/p', createdAt: AT, updatedAt: AT });
}

function reduce(events: readonly SessionEvent[], state: AgentSessionState = fresh()): AgentSessionState {
    return events.reduce((current, event) => applySessionEvent(current, event), state);
}

describe('applySessionEvent', () => {
    it('merges consecutive chunks and starts a new item after anything else', () => {
        const state = reduce([
            { type: 'assistant-chunk', text: 'Hel' },
            { type: 'assistant-chunk', text: 'lo' },
            { type: 'thought-chunk', text: 'hmm' },
            { type: 'thought-chunk', text: '...' },
            { type: 'assistant-chunk', text: 'Again' },
        ]);
        assert.deepEqual(state.items.map((item) => [item.kind, 'text' in item ? item.text : '']), [['assistant', 'Hello'], ['thought', 'hmm...'], ['assistant', 'Again']]);
    });

    it('creates a tool card and updates only the fields an update carries', () => {
        const state = reduce([
            { type: 'tool', id: 't1', title: 'Edit a.ts', toolKind: 'edit', status: 'pending', locations: [{ path: '/p/a.ts' }] },
            { type: 'tool', id: 't1', status: 'completed', content: [{ type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' }] },
        ]);
        const tool = state.items[0] as Extract<TranscriptItem, { kind: 'tool' }>;
        assert.equal(tool.title, 'Edit a.ts');
        assert.equal(tool.toolKind, 'edit');
        assert.equal(tool.status, 'completed');
        assert.deepEqual(tool.locations, [{ path: '/p/a.ts' }]);
        assert.equal(tool.content[0]?.type, 'diff');
    });

    it('appends terminal output to the card that shows it and caps it', () => {
        let state = reduce([{ type: 'tool', id: 't1', title: 'Run', content: [{ type: 'terminal', terminalId: 'term-1', output: '', exitCode: null }] }]);
        state = reduce([{ type: 'terminal-output', terminalId: 'term-1', output: 'one\n' }, { type: 'terminal-output', terminalId: 'term-1', output: 'two\n', exitCode: 0 }], state);
        let block = (state.items[0] as Extract<TranscriptItem, { kind: 'tool' }>).content[0];
        assert.deepEqual(block, { type: 'terminal', terminalId: 'term-1', output: 'one\ntwo\n', exitCode: 0 });
        state = reduce([{ type: 'terminal-output', terminalId: 'term-1', output: 'x'.repeat(70_000) }], state);
        block = (state.items[0] as Extract<TranscriptItem, { kind: 'tool' }>).content[0];
        assert.ok(block?.type === 'terminal' && block.output.length === 64_000 && block.truncated === true);
        // Output for a terminal no card shows changes nothing.
        assert.equal(reduce([{ type: 'terminal-output', terminalId: 'other', output: 'x' }], state), state);
    });

    it('waits on permissions and closes open ones when the turn ends', () => {
        const options = [{ id: 'ok', name: 'Allow', kind: 'allow_once' as const }];
        let state = reduce([
            { type: 'user', id: 'u1', text: 'go', at: AT },
            { type: 'permission', id: 'p1', title: 'Run ls', options },
            { type: 'permission', id: 'p2', title: 'Run rm', options },
        ]);
        assert.equal(state.status, 'awaiting');
        state = reduce([{ type: 'permission-resolved', id: 'p1', outcome: 'ok' }], state);
        assert.equal(state.status, 'awaiting');
        state = reduce([{ type: 'turn-end', id: 'e1', stopReason: 'end_turn', at: AT }], state);
        const permissions = state.items.filter((item) => item.kind === 'permission');
        assert.deepEqual(permissions.map((item) => item.outcome), ['ok', 'cancelled']);
        assert.equal(state.status, 'idle');
        assert.equal(state.unread, true);
        state = reduce([{ type: 'read' }], state);
        assert.equal(state.unread, false);
        assert.equal(reduce([{ type: 'read' }], state), state);
    });
});

describe('applySessionEvent: metric deltas (AF9)', () => {
    it('attaches a delta to the turn it names and ignores an unknown turn', () => {
        const delta = { summary: 'x', totals: [{ metric: 'maxComplexity', before: 9, after: 1 }], files: [], moreFiles: 0 };
        const ended = reduce([{ type: 'user', id: 'u1', text: 'go', at: AT }, { type: 'turn-end', id: 'e1', stopReason: 'end_turn', at: AT }]);
        const state = reduce([{ type: 'metric-delta', turnId: 'e1', delta }], ended);
        const turn = state.items.at(-1);
        assert.ok(turn?.kind === 'turn-end');
        assert.deepEqual(turn.metricDelta, delta);
        assert.notEqual(turn, ended.items.at(-1), 'a new item, so the chat redraws it');
        assert.equal(state.updatedAt, ended.updatedAt, 'a late delta does not move the chat up the list');
        assert.equal(reduce([{ type: 'metric-delta', turnId: 'nope', delta }], ended), ended);
    });
});

describe('ACP mapping', () => {
    const ctx = { newId: () => 'n1', terminal: (id: string) => (id === 'term-1' ? { output: 'so far', exitCode: null, truncated: false } : undefined) };

    it('maps every session/update kind it shows and ignores the rest', () => {
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }, ctx), [{ type: 'assistant-chunk', text: 'hi' }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'th' } }, ctx), [{ type: 'thought-chunk', text: 'th' }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'me' } }, ctx), []);
        const [created] = mapSessionUpdate({
            sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run tests', kind: 'execute', status: 'in_progress',
            locations: [{ path: '/p/a.ts', line: 3 }], rawInput: { command: 'npm test' },
            content: [{ type: 'terminal', terminalId: 'term-1' }, { type: 'content', content: { type: 'text', text: 'note' } }, { type: 'diff', path: '/p/b.ts', newText: 'new' }],
        }, ctx);
        assert.deepEqual(created, {
            type: 'tool', id: 't1', title: 'Run tests', toolKind: 'execute', status: 'in_progress',
            locations: [{ path: '/p/a.ts', line: 3 }],
            content: [{ type: 'terminal', terminalId: 'term-1', output: 'so far', exitCode: null }, { type: 'text', text: 'note' }, { type: 'diff', path: '/p/b.ts', oldText: null, newText: 'new' }],
            rawInput: '{"command":"npm test"}',
        });
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' }, ctx), [{ type: 'tool', id: 't1', status: 'failed' }]);
        // Claude Code names its tool and the sub-agent a call ran in (Agent Flow's hangar needs both).
        assert.deepEqual(
            mapSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed', _meta: { claudeCode: { toolName: 'Read', parentToolUseId: 'agent-1' } } }, ctx),
            [{ type: 'tool', id: 't2', status: 'completed', toolName: 'Read', parentToolUseId: 'agent-1' }],
        );
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'plan', entries: [{ content: 'Test', priority: 'high', status: 'pending' }] }, ctx), [{ type: 'plan', entries: [{ content: 'Test', priority: 'high', status: 'pending' }] }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Review', input: { hint: 'what' } }] }, ctx), [{ type: 'commands', commands: [{ name: 'review', description: 'Review', hint: 'what' }] }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }, ctx), [{ type: 'modes', current: 'plan' }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'usage_update', used: 10, size: 100 }, ctx), [{ type: 'usage', used: 10, size: 100 }]);
        // #523: the cumulative cost is carried; a malformed one is dropped.
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount: 0.42, currency: 'USD' } }, ctx), [{ type: 'usage', used: 10, size: 100, cost: { amount: 0.42, currency: 'USD' } }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount: -1, currency: 'USD' } }, ctx), [{ type: 'usage', used: 10, size: 100 }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'session_info_update', title: ' Fix bug ' }, ctx), [{ type: 'title', title: 'Fix bug' }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'notice', severity: 'warning', title: 'Slow', description: 'Rate limited' }, ctx), [{ type: 'notice', id: 'n1', level: 'warning', text: 'Slow: Rate limited' }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'some_future_kind' } as never, ctx), []);
    });

    it('flattens config options, grouped selects and booleans', () => {
        const options = mapConfigOptions([
            { type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: 'b', options: [{ group: 'g', name: 'G', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B', description: 'best' }] }] },
            { type: 'boolean', id: 'fast', name: 'Fast', currentValue: false },
        ]);
        assert.deepEqual(options, [
            { id: 'model', name: 'Model', category: 'model', current: 'b', values: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', description: 'best' }] },
            { id: 'fast', name: 'Fast', current: 'false', values: [{ id: 'true', name: 'On' }, { id: 'false', name: 'Off' }] },
        ]);
    });

    it('classifies login methods and auth errors', () => {
        const specs = mapAuthMethods([
            { id: 'claude-ai-login', name: 'Claude Subscription', type: 'terminal', args: ['--cli', 'auth', 'login'] },
            { id: 'chat-gpt', name: 'ChatGPT' },
            { id: 'key', name: 'API key', type: 'env_var' },
            { id: 'hinted', name: 'Hint', _meta: { 'terminal-auth': { command: 'agy', args: ['acp', '--login'] } } },
        ] as never);
        assert.deepEqual(specs.map((spec) => spec.view.type), ['terminal', 'agent', 'env', 'terminal']);
        assert.deepEqual(specs[0]?.args, ['--cli', 'auth', 'login']);
        assert.equal(specs[3]?.command, 'agy');
        assert.equal(isAuthRequiredError(RequestError.authRequired()), true);
        assert.equal(isAuthRequiredError(new Error('Authentication required')), true);
        assert.equal(isAuthRequiredError(new Error('Disk full')), false);
        assert.equal(stopReasonOf('max_tokens'), 'max_tokens');
        assert.equal(stopReasonOf('weird'), 'end_turn');
    });

    it('builds prompts with embedded files, links and selections, and slices reads', () => {
        const blocks = buildPromptBlocks('Fix it', [
            { kind: 'file', absolutePath: '/p/a.ts', relativePath: 'a.ts', text: 'code' },
            { kind: 'file', absolutePath: '/p/big.bin', relativePath: 'big.bin', text: null },
            { kind: 'selection', absolutePath: '/p/a.ts', relativePath: 'a.ts', startLine: 2, endLine: 3, text: 'x' },
        ], true);
        assert.deepEqual(blocks.map((block) => block.type), ['text', 'resource', 'resource_link', 'text']);
        assert.deepEqual(buildPromptBlocks('t', [{ kind: 'file', absolutePath: '/p/a.ts', relativePath: 'a.ts', text: 'code' }], false).map((block) => block.type), ['text', 'resource_link']);
        assert.equal(sliceLines('1\n2\n3\n4', 2, 2), '2\n3');
        assert.equal(sliceLines('1\n2\n3', null, null), '1\n2\n3');
        assert.equal(sliceLines('1\n2\n3', 3), '3');
    });

    it('keeps the tail of terminal output at a character boundary and builds login lines', () => {
        assert.deepEqual(keepTail('abc', 10), { text: 'abc', truncated: false });
        const kept = keepTail('aé€', 3);
        assert.equal(kept.truncated, true);
        assert.equal(kept.text, '€');
        assert.equal(loginCommandLine('posix', "'/bin/agent' --login", { CODEXR_AGENT: '1', PATH: '/bin' }, { PATH: '/bin' }), "env CODEXR_AGENT='1' '/bin/agent' --login");
        assert.equal(loginCommandLine('powershell', 'agent', { A: '1' }, {}), "$env:A='1'; agent");
        assert.equal(loginCommandLine('cmd', 'agent', {}, {}), 'agent');
    });
});

describe('SessionStore', () => {
    it('writes chats, lists projects with the current one first, and reloads running chats as idle', async () => {
        const dir = path.join(base, 'store');
        const store = new SessionStore(dir, { debounceMs: 5 });
        const running: AgentSessionState = {
            ...emptySession({ id: 'chat-a', title: 'A', agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/projects/one', createdAt: AT, updatedAt: '2026-11-27T10:00:01.000Z' }),
            status: 'awaiting',
            items: [{ kind: 'permission', id: 'p1', title: 'Run', options: [] }],
        };
        await store.saveNow(running);
        store.save({ ...emptySession({ id: 'chat-b', title: 'B', agentRef: 'acp:codex', agentName: 'Codex', workspaceRoot: '/projects/two', createdAt: AT, updatedAt: '2026-11-27T10:00:02.000Z' }) });
        await store.flush();
        await store.saveNow(emptySession({ id: 'chat-c', title: 'C', agentRef: 'acp:codex', agentName: 'Codex', workspaceRoot: '/projects/one', createdAt: AT, updatedAt: '2026-11-27T10:00:03.000Z' }));
        assert.ok(fs.existsSync(path.join(dir, projectKey('/projects/one'), 'chat-a.json')));

        const reopened = new SessionStore(dir);
        const projects = await reopened.listProjects('/projects/two');
        assert.deepEqual(projects.map((project) => [project.root, project.current, project.sessions.map((session) => session.id)]), [
            ['/projects/two', true, ['chat-b']],
            ['/projects/one', false, ['chat-c', 'chat-a']],
        ]);
        const loaded = await reopened.find('chat-a', null);
        assert.equal(loaded?.status, 'idle');
        assert.deepEqual(loaded?.items.map((item) => item.kind === 'permission' && item.outcome), ['cancelled']);
        const empty = await reopened.listProjects('/projects/new');
        assert.equal(empty[0]?.root, '/projects/new');
        assert.deepEqual(empty[0]?.sessions, []);
        await reopened.remove('/projects/one', 'chat-c');
        assert.equal(await reopened.load('/projects/one', 'chat-c'), null);
        assert.equal(await reopened.load('/projects/one', '../escape'), null);
    });

    it('lists what a chat says now: after a save, a debounced save, a change of its file by another window, and its removal', async () => {
        const dir = path.join(base, 'store-list');
        const store = new SessionStore(dir, { debounceMs: 60_000 });
        const chat = emptySession({ id: 'chat-a', title: 'First', agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/projects/one', createdAt: AT, updatedAt: AT });
        const titles = async (): Promise<string[]> => (await store.list('/projects/one')).map((session) => session.title);
        await store.saveNow(chat);
        assert.deepEqual(await titles(), ['First']);
        await store.saveNow({ ...chat, title: 'Other' });
        assert.deepEqual(await titles(), ['Other']);
        store.save({ ...chat, title: 'Later' });
        assert.deepEqual(await titles(), ['Later']);
        await store.flush();
        assert.deepEqual(await titles(), ['Later']);
        await new SessionStore(dir).saveNow({ ...chat, title: 'From another window' });
        assert.deepEqual(await titles(), ['From another window']);
        await store.remove('/projects/one', 'chat-a');
        assert.deepEqual(await titles(), []);
    });

    it('reads a chat for the list once, however often the list is shown', async () => {
        const dir = path.join(base, 'store-list-once');
        const store = new SessionStore(dir, { debounceMs: 5 });
        for (const id of ['chat-a', 'chat-b']) {
            await store.saveNow(emptySession({ id, title: id, agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/projects/one', createdAt: AT, updatedAt: AT }));
        }
        let reads = 0;
        const load = store.load.bind(store);
        store.load = (root, id) => {
            reads++;
            return load(root, id);
        };
        await store.listProjects('/projects/one');
        assert.equal(reads, 2);
        await store.listProjects('/projects/one');
        assert.equal(reads, 2);
    });
});

describe('AgentCatalog', () => {
    it('finds a preset on PATH, reports a missing one with how to install it, and lists built-in profiles', async () => {
        // A POSIX PATH on every host: a Windows drive letter would be split at its ':'.
        const bin = '/agents/bin';
        const agentFile = `${bin}/codex-acp`;
        const catalog = new AgentCatalog({
            packagesDir: path.join(base, 'packages'),
            store: new JsonKeyValueStore(path.join(base, 'catalog.json')),
            probe: { isExecutable: (file) => Promise.resolve(file === agentFile), readText: diskProbe.readText },
            env: { PATH: bin, HOME: '/home/u', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'secret', UNRELATED: 'x' },
            platform: 'linux',
            execPath: process.execPath,
            builtinProfiles: () => Promise.resolve([{ id: 'p1', name: 'Assistant' }]),
        });
        const views = await catalog.list();
        const byRef = new Map(views.map((view) => [view.ref, view]));
        assert.equal(byRef.get('acp:codex')?.availability, 'available');
        assert.equal(byRef.get('acp:claude')?.availability, 'missing');
        assert.match(byRef.get('acp:claude')?.detail ?? '', /Press Install, or install it yourself with: npm install -g @agentclientprotocol\/claude-agent-acp/);
        assert.deepEqual(byRef.get('builtin:p1'), { ref: 'builtin:p1', name: 'Assistant', kind: 'builtin', description: byRef.get('builtin:p1')?.description, availability: 'available' });
        const codex = catalog.definition('acp:codex');
        assert.ok(codex);
        const resolution = await catalog.resolve(codex);
        assert.ok(resolution.found);
        assert.equal(resolution.launch.command, agentFile);
        // Only the vendor's own key reaches the agent.
        assert.equal(resolution.launch.env['OPENAI_API_KEY'], 'k');
        assert.equal(resolution.launch.env['ANTHROPIC_API_KEY'], undefined);
        assert.equal(resolution.launch.env['UNRELATED'], undefined);
        assert.equal(resolution.launch.env['HOME'], '/home/u');
    });

    it('prefers a package the IDE installed, run by its own Node', async () => {
        const packages = path.join(base, 'pkgs');
        const pkg = path.join(packages, 'node_modules', '@google', 'gemini-cli');
        fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
        fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@google/gemini-cli', bin: { gemini: 'dist/index.js' } }));
        fs.writeFileSync(path.join(pkg, 'dist', 'index.js'), '');
        const catalog = new AgentCatalog({ packagesDir: packages, store: new JsonKeyValueStore(path.join(base, 'catalog2.json')), env: { PATH: '' }, platform: 'linux', execPath: '/ide/node', builtinProfiles: () => Promise.resolve([]) });
        const gemini = catalog.definition('acp:gemini');
        assert.ok(gemini);
        const resolution = await catalog.resolve(gemini);
        assert.ok(resolution.found);
        assert.deepEqual([resolution.launch.command, ...resolution.launch.args], ['/ide/node', path.join(pkg, 'dist', 'index.js'), '--acp']);
    });

    it('validates and stores custom agents', async () => {
        const catalog = new AgentCatalog({ packagesDir: base, store: new JsonKeyValueStore(path.join(base, 'catalog3.json')), env: { PATH: '' }, platform: 'linux', execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
        await assert.rejects(catalog.saveCustom({ name: '', command: 'x' }), /name/);
        await assert.rejects(catalog.saveCustom({ name: 'A', command: 'x', env: { 'bad name': 'v' } }), /Environment/);
        const saved = await catalog.saveCustom({ name: 'Mine', command: 'not-on-path-xyz', args: ['acp'], env: { MODE: 'x' } });
        assert.match(saved.id, /^custom-[a-f0-9]{8}$/);
        const view = await catalog.view(saved);
        assert.equal(view.availability, 'missing');
        assert.equal(await findOnPath('not-on-path-xyz', { PATH: base }, 'linux', diskProbe), null);
        await catalog.removeCustom(saved.id);
        assert.deepEqual(catalog.customAgents(), []);
        await assert.rejects(catalog.removeCustom('claude'), /custom/);
        assert.deepEqual(agentEnvironment({ PATH: '/bin', SECRET: 's' }, null, { X: '1' }), { PATH: '/bin', X: '1' });
    });
});

// ---- A full chat against an in-process fake agent -----------------------------

interface FakeAgentLog {
    permissionOutcome?: unknown;
    cancelled: number;
    prompts: unknown[];
    /** #456: the `_meta` of each session/new, and the client capabilities of initialize. */
    newSessionMeta?: unknown[];
    clientCapabilities?: unknown;
    /** #987: `/remote-control` prompts refused while Remote Control was connecting. */
    remoteRefused?: number;
    /** #824: the `mcpServers` of each session/new. */
    newSessionMcp?: unknown[];
}

/** A tiny ACP agent: its behaviour is chosen by the prompt's first word. */
function fakeAgent(log: FakeAgentLog, options: { image?: boolean; mcpHttp?: boolean; autoRemote?: boolean } = {}) {
    let client: AgentContext | null = null;
    // #987: as Claude Code's adapter connects Remote Control at startup, it refuses `/remote-control` until its notice is out.
    let connectingRemote = false;
    const update = (sessionId: string, value: unknown): Promise<void> => (client as AgentContext).notify(methods.client.session.update, { sessionId, update: value as never });
    // #870: an update sent on a timer, after the request was answered, can land after the
    // IDE stopped the agent. Closing the client side cancels the in-memory stream with
    // "ACP connection closed", so this write rejects; a real agent writing to a pipe the
    // IDE closed gets EPIPE and drops it too. Unhandled, that rejection failed whichever
    // test was running (seen on CI under load, Linux and Windows).
    const later = (send: () => Promise<void>): void => {
        send().catch(() => undefined);
    };
    return agent({ name: 'fake' })
        .onConnect((connection) => {
            client = connection.client;
        })
        .onRequest(methods.agent.initialize, ({ params }) => {
            log.clientCapabilities = params.clientCapabilities;
            return {
            protocolVersion: 1,
            agentCapabilities: { loadSession: false, promptCapabilities: { embeddedContext: true, ...(options.image ? { image: true } : {}) }, ...(options.mcpHttp ? { mcpCapabilities: { http: true, sse: false } } : {}) },
            authMethods: [{ id: 'login', name: 'Log in', type: 'terminal', args: ['--login'] }],
            } as never;
        })
        .onRequest(methods.agent.session.new, ({ params }) => {
            (log.newSessionMeta ??= []).push(params._meta ?? null);
            (log.newSessionMcp ??= []).push(params.mcpServers);
            // #456: as Claude Code's adapter when its settings start Remote Control with the session.
            const settings = (params._meta as { claudeCode?: { options?: { settings?: Record<string, unknown> } } } | undefined)?.claudeCode?.options?.settings;
            if (settings?.['remoteControlAtStartup'] === true || options.autoRemote) {
                connectingRemote = true;
                setTimeout(() => {
                    later(() => update('agent-1', { sessionUpdate: 'notice', severity: 'info', title: 'Remote Control connected', description: 'Continue this session from claude.ai/code or the Claude mobile app: https://claude.ai/code/session_01AutoFake42\nRun /remote-control off to disconnect.' }).finally(() => {
                        connectingRemote = false;
                    }));
                }, options.autoRemote ? 250 : 5);
            }
            return {
            sessionId: 'agent-1',
            modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'code', name: 'Code' }] },
            configOptions: [{ type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }],
            } as never;
        })
        .onRequest(methods.agent.session.setMode, () => ({}))
        .onRequest(methods.agent.session.setConfigOption, ({ params }) => ({
            configOptions: [{ type: 'select', id: 'model', name: 'Model', currentValue: String(params.value), options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }],
        }))
        .onNotification(methods.agent.session.cancel, () => {
            log.cancelled++;
        })
        .onRequest(methods.agent.session.prompt, async ({ params, client: ctx }) => {
            log.prompts.push(params.prompt);
            const first = params.prompt[0];
            const text = first?.type === 'text' ? first.text : '';
            const [command, arg] = text.split(' ');
            const sid = params.sessionId;
            if (command === 'hello') {
                await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } });
                await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' there' } });
                await update(sid, { sessionUpdate: 'plan', entries: [{ content: 'Say hi', priority: 'low', status: 'completed' }] });
                await update(sid, { sessionUpdate: 'usage_update', used: 5, size: 100 });
                return { stopReason: 'end_turn' };
            }
            if (command === 'perm') {
                await update(sid, { sessionUpdate: 'tool_call', toolCallId: 'tc1', title: 'Run ls', kind: 'execute', status: 'pending' });
                const response = await ctx.request(methods.client.session.requestPermission, {
                    sessionId: sid,
                    toolCall: { toolCallId: 'tc1' },
                    options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
                });
                log.permissionOutcome = response.outcome;
                return { stopReason: response.outcome.outcome === 'cancelled' ? 'cancelled' : 'end_turn' };
            }
            // #948: an edit of `arg` (absolute) that asks permission with its diff.
            if (command === 'editperm') {
                await update(sid, { sessionUpdate: 'tool_call', toolCallId: 'tc-edit', title: 'Edit a.txt', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: arg ?? '', oldText: 'two\n', newText: 'TWO\nTWO-B\n' }] });
                const response = await ctx.request(methods.client.session.requestPermission, {
                    sessionId: sid,
                    toolCall: { toolCallId: 'tc-edit' },
                    options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
                });
                log.permissionOutcome = response.outcome;
                return { stopReason: 'end_turn' };
            }
            if (command === 'read' || command === 'write') {
                try {
                    if (command === 'read') {
                        const result = await ctx.request(methods.client.fs.readTextFile, { sessionId: sid, path: arg ?? '', line: 2, limit: 1 });
                        await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `READ:${result.content}` } });
                    } else {
                        await ctx.request(methods.client.fs.writeTextFile, { sessionId: sid, path: arg ?? '', content: 'written' });
                        await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'WROTE' } });
                    }
                } catch (error) {
                    await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ERR:${(error as Error).message}` } });
                }
                return { stopReason: 'end_turn' };
            }
            if (command === 'term') {
                const created = await ctx.request(methods.client.terminal.create, { sessionId: sid, command: 'echo', args: ['from terminal'] });
                await update(sid, { sessionUpdate: 'tool_call', toolCallId: 'tc2', title: 'echo', kind: 'execute', status: 'in_progress', content: [{ type: 'terminal', terminalId: created.terminalId }] });
                const exit = await ctx.request(methods.client.terminal.waitForExit, { sessionId: sid, terminalId: created.terminalId });
                const output = await ctx.request(methods.client.terminal.output, { sessionId: sid, terminalId: created.terminalId });
                await ctx.request(methods.client.terminal.release, { sessionId: sid, terminalId: created.terminalId });
                await update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'tc2', status: 'completed' });
                await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `EXIT:${exit.exitCode} OUT:${output.output.trim()}` } });
                return { stopReason: 'end_turn' };
            }
            if (command === 'auth') {
                throw RequestError.authRequired();
            }
            // #523: a cumulative session cost, in the currency `arg` names after the amount ("0.25:USD").
            if (command === 'cost') {
                const [amount, currency] = (arg ?? '0:USD').split(':');
                await update(sid, { sessionUpdate: 'usage_update', used: 7, size: 100, cost: { amount: Number(amount), currency: currency ?? 'USD' } });
                await update(sid, { sessionUpdate: 'usage_update', used: 8, size: 100 });
                return { stopReason: 'end_turn' };
            }
            // #431: as Claude Code's ACP adapter: it lists `/remote-control`, answers it without a
            // model turn, and relays a message typed on claude.ai as a user_message_chunk.
            if (command === 'rcready') {
                await update(sid, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Compact' }, { name: 'remote-control', description: 'Remote Control' }] });
                return { stopReason: 'end_turn' };
            }
            if (command === '/remote-control') {
                if (connectingRemote) {
                    log.remoteRefused = (log.remoteRefused ?? 0) + 1;
                    throw RequestError.invalidRequest(undefined, 'Remote Control is already being changed. Try again in a moment.');
                }
                const reply = arg === 'off'
                    ? 'Remote Control is off. Run /remote-control to reconnect.'
                    : 'Remote Control is active. Continue this session from claude.ai/code or the Claude mobile app:\n\nhttps://claude.ai/code/session_01RemoteFake99\n\nRun /remote-control off to disconnect.';
                await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } });
                return { stopReason: 'end_turn' };
            }
            if (command === 'fromweb') {
                setTimeout(() => {
                    later(() => update(sid, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'typed on ' } })
                        .then(() => update(sid, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'the phone' } }))
                        .then(() => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answered remotely' } })));
                }, 5);
                return { stopReason: 'end_turn' };
            }
            return { stopReason: 'end_turn' };
        });
}

async function setup(name: string, options: { trusted?: boolean; afterTurn?: () => Promise<number | null>; changes?: SessionChanges; claude?: boolean; claudeRemoteControl?: AgentSessionServiceOptions['claudeRemoteControl']; recordCost?: AgentSessionServiceOptions['recordCost']; image?: boolean; contextSources?: AgentSessionServiceOptions['contextSources']; promptLibrary?: AgentSessionServiceOptions['promptLibrary']; rememberDecisions?: AgentSessionServiceOptions['rememberDecisions']; mcpServers?: AgentSessionServiceOptions['mcpServers']; mcpHttp?: boolean; autoRemote?: boolean; branchCompare?: AgentSessionServiceOptions['branchCompare'] } = {}) {
    const root = path.join(base, name, 'project');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\nthree\n');
    fs.writeFileSync(path.join(base, name, 'secret.txt'), 'secret');
    const catalog = new AgentCatalog({ packagesDir: path.join(base, name, 'packages'), store: new JsonKeyValueStore(path.join(base, name, 'agents.json')), env: { PATH: '' }, platform: process.platform, execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
    const custom = await catalog.saveCustom({ name: 'Fake', command: process.execPath, args: [] });
    if (options.claude) {
        // #456: the fake agent stands in for the Claude Code preset.
        const definition = catalog.definition.bind(catalog);
        catalog.definition = ((agentRef: string) => {
            const found = definition(agentRef);
            return found ? { ...found, preset: 'claude' } : found;
        }) as typeof catalog.definition;
    }
    const log: FakeAgentLog = { cancelled: 0, prompts: [] };
    const messages: AgentSessionMessage[] = [];
    const window: WindowPort = { id: 1, send: (message) => messages.push(message), isDestroyed: () => false };
    const written: string[] = [];
    const store = new SessionStore(path.join(base, name, 'sessions'), { debounceMs: 5 });
    const service = new AgentSessionService({
        catalog,
        store,
        decisions: new JsonKeyValueStore(path.join(base, name, 'decisions.json')),
        snoozes: new JsonKeyValueStore(path.join(base, name, 'snoozes.json')),
        rootOf: () => root,
        isTrusted: () => options.trusted ?? true,
        readText: (file) => fs.promises.readFile(file, 'utf8'),
        writeText: async (file, content) => {
            written.push(file);
            await fs.promises.writeFile(file, content);
        },
        openTerminal: () => Promise.reject(new Error('no terminal in tests')),
        connect: (_launch, _cwd, handlers) => AcpConnection.inProcess(fakeAgent(log, { image: options.image === true, mcpHttp: options.mcpHttp === true, autoRemote: options.autoRemote === true }), handlers),
        ...(options.mcpServers ? { mcpServers: options.mcpServers } : {}),
        ...(options.contextSources ? { contextSources: options.contextSources } : {}),
        ...(options.promptLibrary ? { promptLibrary: options.promptLibrary } : {}),
        ...(options.changes
            ? {
                review: options.changes,
                beforePrompt: (sessionId: string, workspaceRoot: string) => options.changes!.beforePrompt(sessionId, workspaceRoot),
                afterTurn: (sessionId: string, workspaceRoot: string) => options.changes!.afterTurn(sessionId, workspaceRoot),
            }
            : { beforePrompt: () => Promise.resolve({ checkpointId: 'cp-1' }) }),
        ...(options.afterTurn ? { afterTurn: options.afterTurn } : {}),
        spawnAllowed: true,
        probeDir: path.join(base, name, 'probe'),
        homeDir: os.homedir(),
        terminalEnv: { PATH: process.env['PATH'] ?? '' },
        cancelGraceMs: 2000,
        ...(options.claudeRemoteControl ? { claudeRemoteControl: options.claudeRemoteControl } : {}),
        ...(options.recordCost ? { recordCost: options.recordCost } : {}),
        ...(options.rememberDecisions ? { rememberDecisions: options.rememberDecisions } : {}),
        ...(options.branchCompare ? { branchCompare: options.branchCompare } : {}),
    });
    return { root, service, window, messages, log, written, store, ref: `acp:${custom.id}` };
}

/** #987: how many `/remote-control` prompts reached the fake agent. */
function remoteCommands(log: FakeAgentLog): number {
    return (log.prompts as { type?: string; text?: string }[][]).filter((prompt) => prompt[0]?.type === 'text' && (prompt[0].text ?? '').startsWith('/remote-control')).length;
}

function lastText(state: AgentSessionState): string {
    const item = [...state.items].reverse().find((candidate) => candidate.kind === 'assistant');
    return item && 'text' in item ? item.text : '';
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${what}.`);
}

describe('AgentSessionService with a fake ACP agent', () => {
    it('runs a prompt round trip and streams the same events the renderer applies', async () => {
        const { service, window, messages, ref, log } = await setup('roundtrip', { afterTurn: () => Promise.resolve(2) });
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello world', [{ kind: 'file', path: 'a.txt' }, { kind: 'selection', path: 'a.txt', startLine: 1, endLine: 2, text: 'one\ntwo' }]);
        const state = await service.get(window, created.id);
        assert.equal(lastText(state), 'Hi there');
        assert.equal(state.title, 'hello world');
        assert.equal(state.status, 'idle');
        assert.equal(state.agentSessionId, 'agent-1');
        assert.deepEqual(state.modes?.available.map((mode) => mode.id), ['ask', 'code']);
        assert.equal(state.configOptions[0]?.current, 'a');
        assert.deepEqual(state.usage, { used: 5, size: 100 });
        assert.equal(state.plan.length, 1);
        assert.equal(state.pendingChanges, 2);
        const user = state.items.find((item) => item.kind === 'user');
        assert.ok(user?.kind === 'user');
        assert.deepEqual(user.attachments, ['a.txt', 'a.txt:1-2']);
        assert.equal(user.checkpoint, 'cp-1');
        assert.equal(state.items.at(-1)?.kind, 'turn-end');
        // The file was embedded (the agent accepts embedded context).
        assert.deepEqual((log.prompts[0] as { type: string }[]).map((block) => block.type), ['text', 'resource', 'text']);
        // Replaying the streamed events on the created state gives the main process's state.
        let replayed = created;
        for (const message of messages) {
            if (message.kind === 'event' && message.sessionId === created.id) {
                replayed = applySessionEvent(replayed, message.event, message.updatedAt);
            }
        }
        assert.deepEqual(replayed, state);

        await service.setConfigOption(window, created.id, 'model', 'b');
        await service.setMode(window, created.id, 'code');
        const after = await service.get(window, created.id);
        assert.equal(after.configOptions[0]?.current, 'b');
        assert.equal(after.modes?.current, 'code');
        await service.markRead(window, created.id);
        assert.equal((await service.get(window, created.id)).unread, false);
        const projects = await service.listProjects(window);
        assert.equal(projects[0]?.sessions[0]?.id, created.id);
        await service.remove(window, created.id);
        await assert.rejects(service.get(window, created.id), /no longer exists/);
        await service.stopAll();
    });

    it('an action asked right after the answer waits for what is left of the turn instead of refusing', async () => {
        let compared = (_count: number): void => undefined;
        const { service, window, messages, ref } = await setup('ending', { afterTurn: () => new Promise((resolve) => { compared = resolve; }) });
        const created = await service.create(window, ref);
        const turn = service.prompt(window, created.id, 'hello', []);
        await waitFor(() => messages.some((message) => message.kind === 'event' && message.event.type === 'turn-end'), 'the end of the turn');
        // The window shows the turn as ended; its files are still being compared.
        const asked = service.continueInTerminal(window, created.id, 80, 24);
        setTimeout(() => compared(0), 20);
        await assert.rejects(asked, /not a Claude Code session id/);
        await turn;
        await service.stopAll();
    });

    it('snoozes a chat beside the chat store, never in the session, until its state changes (#942)', async () => {
        const { service, window, ref } = await setup('snooze');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'first', []);
        await service.markRead(window, created.id);
        await assert.rejects(service.snooze(window, created.id, 'forever'), /Unknown snooze/);
        await service.snooze(window, created.id, 'change');
        const listed = (await service.listProjects(window))[0]?.sessions.find((session) => session.id === created.id);
        assert.equal(listed?.snooze?.kind, 'change');
        assert.equal(listed?.snooze?.until, null);
        // Kept in snoozes.json, never in the chat's own state or file.
        const file = path.join(base, 'snooze', 'snoozes.json');
        assert.ok(created.id in JSON.parse(fs.readFileSync(file, 'utf8')));
        assert.equal('snooze' in (await service.get(window, created.id)), false);
        // It survives a restart: a new store reads the same file.
        const reread = new JsonKeyValueStore(file);
        assert.equal((reread.get(created.id) as { kind?: string } | undefined)?.kind, 'change');
        // A finished turn needs the person: the snooze ends and is forgotten.
        await service.prompt(window, created.id, 'second', []);
        const after = (await service.listProjects(window))[0]?.sessions.find((session) => session.id === created.id);
        assert.equal(after?.unread, true);
        assert.equal(after?.snooze, undefined);
        await waitFor(() => !(created.id in JSON.parse(fs.readFileSync(file, 'utf8'))), 'the ended snooze to be forgotten');
        // Unsnooze and delete forget it too.
        await service.snooze(window, created.id, 'hour');
        assert.equal((await service.listProjects(window))[0]?.sessions.find((session) => session.id === created.id)?.snooze?.kind, 'hour');
        await service.unsnooze(window, created.id);
        assert.equal((await service.listProjects(window))[0]?.sessions.find((session) => session.id === created.id)?.snooze, undefined);
        await service.snooze(window, created.id, 'tomorrow');
        await service.remove(window, created.id);
        assert.equal(created.id in JSON.parse(fs.readFileSync(file, 'utf8')), false);
        await service.stopAll();
    });

    it('keeps the reported cost and records in the ledger only what each update adds, in US dollars (#523)', async () => {
        const recorded: { agent: string; model: string; reportedCost: number }[] = [];
        const { service, window, ref } = await setup('cost', { recordCost: (call) => recorded.push({ agent: call.agent, model: call.model, reportedCost: call.reportedCost }) });
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'cost 0.25:USD', []);
        // A later update without a cost keeps the last cost reported.
        assert.deepEqual((await service.get(window, created.id)).usage, { used: 8, size: 100, cost: { amount: 0.25, currency: 'USD' } });
        await service.prompt(window, created.id, 'cost 0.4:USD', []);
        // The same cumulative figure again (a replay) adds nothing.
        await service.prompt(window, created.id, 'cost 0.4:USD', []);
        assert.deepEqual(recorded.map((call) => Math.round(call.reportedCost * 1000) / 1000), [0.25, 0.15]);
        assert.equal(recorded[0]?.model, 'a');
        // Credits are shown in the chat, never added to a dollar ledger.
        await service.prompt(window, created.id, 'cost 12:credits', []);
        assert.equal(recorded.length, 2);
        assert.deepEqual((await service.get(window, created.id)).usage?.cost, { amount: 12, currency: 'credits' });
        assert.equal(service.ownsChat(window, created.id), true);
        assert.equal(service.ownsChat({ ...window, id: 2 }, created.id), false);
        assert.equal(service.ownsChat(window, 42), false);
        await service.stopAll();
    });

    it('tells the other windows, batched, which chats moved on, and not the owner (#537)', async () => {
        const { service, window, messages, ref } = await setup('activity');
        const other: AgentSessionMessage[] = [];
        const second: WindowPort = { id: 2, send: (message) => other.push(message), isDestroyed: () => false };
        await service.listProjects(second);
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello world', []);
        await waitFor(() => other.some((message) => message.kind === 'sessions-activity'), 'the activity broadcast');
        const activity = other.filter((message) => message.kind === 'sessions-activity');
        // Two chunks and a plan arrive as one message naming the chat once.
        assert.equal(activity.length, 1);
        assert.deepEqual(activity[0]?.kind === 'sessions-activity' ? activity[0].sessionIds : null, [created.id]);
        assert.equal(other.some((message) => message.kind === 'event'), false);
        assert.equal(messages.some((message) => message.kind === 'sessions-activity'), false);
        await service.stopAll();
    });

    it('asks for permission, waits for the answer and remembers allow_always per agent and tool kind', async () => {
        const { service, window, ref, log } = await setup('permission');
        const created = await service.create(window, ref);
        const turn = service.prompt(window, created.id, 'perm', []);
        let waiting: Extract<TranscriptItem, { kind: 'permission' }> | undefined;
        await waitFor(() => {
            void service.get(window, created.id).then((state) => {
                waiting = state.items.find((item): item is Extract<TranscriptItem, { kind: 'permission' }> => item.kind === 'permission' && item.outcome === undefined);
            });
            return waiting !== undefined;
        }, 'the permission request');
        assert.ok(waiting);
        assert.equal(waiting.title, 'Run ls');
        assert.equal((await service.get(window, created.id)).status, 'awaiting');
        await assert.rejects(service.respondPermission(window, created.id, waiting.id, 'invented'), /not one the agent offered/);
        await service.respondPermission(window, created.id, waiting.id, 'always');
        await turn;
        assert.deepEqual(log.permissionOutcome, { outcome: 'selected', optionId: 'always' });
        // The same agent and tool kind is answered without asking.
        log.permissionOutcome = undefined;
        await service.prompt(window, created.id, 'perm', []);
        assert.deepEqual(log.permissionOutcome, { outcome: 'selected', optionId: 'always' });
        const state = await service.get(window, created.id);
        assert.equal(state.items.filter((item) => item.kind === 'permission').length, 1);
        await service.stopAll();
    });

    it('resolves the pending edit of a permission against the file on disk, inside the project only (#948)', async () => {
        const { service, window, ref, root } = await setup('pending-edit');
        const created = await service.create(window, ref);
        for (const [target, expected] of [[path.join(root, 'a.txt'), true], [path.join(root, '..', 'secret.txt'), false]] as const) {
            const turn = service.prompt(window, created.id, `editperm ${target}`, []);
            let waiting: Extract<TranscriptItem, { kind: 'permission' }> | undefined;
            await waitFor(() => {
                void service.get(window, created.id).then((state) => {
                    waiting = state.items.find((item): item is Extract<TranscriptItem, { kind: 'permission' }> => item.kind === 'permission' && item.outcome === undefined);
                });
                return waiting !== undefined;
            }, 'the edit permission');
            assert.ok(waiting?.toolCallId);
            const edit = await service.pendingEdit(window, created.id, waiting.toolCallId);
            if (expected) {
                assert.deepEqual(edit, { path: target, relativePath: 'a.txt', before: 'one\ntwo\nthree\n', after: 'one\nTWO\nTWO-B\nthree\n' });
            } else {
                assert.equal(edit, null, 'a file outside the project is never read');
            }
            assert.equal(await service.pendingEdit(window, created.id, 'no-such-call'), null);
            await service.respondPermission(window, created.id, waiting.id, 'no');
            await turn;
        }
        await service.stopAll();
    });

    /** #770: answers the next permission request of a turn with the given option. */
    async function answerPermission(service: AgentSessionService, window: WindowPort, sessionId: string, optionId: string): Promise<void> {
        const turn = service.prompt(window, sessionId, 'perm', []);
        let waiting: Extract<TranscriptItem, { kind: 'permission' }> | undefined;
        await waitFor(() => {
            void service.get(window, sessionId).then((state) => {
                waiting = state.items.find((item): item is Extract<TranscriptItem, { kind: 'permission' }> => item.kind === 'permission' && item.outcome === undefined);
            });
            return waiting !== undefined;
        }, 'the permission request');
        await service.respondPermission(window, sessionId, waiting!.id, optionId);
        await turn;
    }

    it('lists a remembered answer with its agent, tool kind and date, and revoking it asks again (#770)', async () => {
        const { service, window, ref, log, messages } = await setup('decisions-revoke');
        assert.deepEqual(await service.listDecisions(), []);
        const created = await service.create(window, ref);
        await service.listProjects(window);
        await answerPermission(service, window, created.id, 'always');
        const list = await service.listDecisions();
        assert.equal(list.length, 1);
        assert.equal(list[0]?.agentRef, ref);
        assert.equal(list[0]?.agentName, 'Fake');
        assert.equal(list[0]?.toolKind, 'execute');
        assert.equal(list[0]?.decision, 'allow');
        assert.ok(list[0]?.rememberedAt && !Number.isNaN(Date.parse(list[0].rememberedAt)), 'the date it was given');
        assert.ok(messages.some((message) => message.kind === 'decisions-changed'), 'the pages are told');
        // Unknown entries change nothing; bad arguments are refused.
        assert.equal((await service.revokeDecision(ref, 'read')).length, 1);
        await assert.rejects(service.revokeDecision(42, 'execute'));
        assert.deepEqual(await service.revokeDecision(ref, 'execute'), []);
        // Revoked: the same request asks again instead of being answered.
        const before = (await service.get(window, created.id)).items.filter((item) => item.kind === 'permission').length;
        await answerPermission(service, window, created.id, 'once');
        assert.equal((await service.get(window, created.id)).items.filter((item) => item.kind === 'permission').length, before + 1);
        assert.deepEqual(log.permissionOutcome, { outcome: 'selected', optionId: 'once' });
        await service.stopAll();
    });

    it('clears every remembered answer and says how many there were (#770)', async () => {
        const { service, window, ref } = await setup('decisions-clear');
        const created = await service.create(window, ref);
        await answerPermission(service, window, created.id, 'always');
        assert.equal(await service.clearDecisions(), 1);
        assert.deepEqual(await service.listDecisions(), []);
        assert.equal(await service.clearDecisions(), 0);
        await service.stopAll();
    });

    it('with agents.rememberDecisions off, an "always" answer applies once and is not stored (#770)', async () => {
        const { service, window, ref } = await setup('decisions-off', { rememberDecisions: () => Promise.resolve(false) });
        const created = await service.create(window, ref);
        await answerPermission(service, window, created.id, 'always');
        assert.deepEqual(await service.listDecisions(), []);
        // Not remembered: the next request asks again.
        await answerPermission(service, window, created.id, 'once');
        assert.equal((await service.get(window, created.id)).items.filter((item) => item.kind === 'permission').length, 2);
        await service.stopAll();
    });

    it('cancels a waiting permission when the person stops the turn', async () => {
        const { service, window, ref, log } = await setup('cancel');
        const created = await service.create(window, ref);
        const turn = service.prompt(window, created.id, 'perm', []);
        await waitFor(() => log.prompts.length === 1, 'the prompt');
        // O14: wait for the permission request itself, not a 30 ms guess at when it arrives.
        let asking = false;
        await waitFor(() => {
            void service.get(window, created.id).then((state) => {
                asking = state.items.some((item) => item.kind === 'permission' && item.outcome === undefined);
            });
            return asking;
        }, 'the permission request');
        await service.cancel(window, created.id);
        await turn;
        assert.deepEqual(log.permissionOutcome, { outcome: 'cancelled' });
        assert.equal(log.cancelled, 1);
        const state = await service.get(window, created.id);
        const end = state.items.at(-1);
        assert.ok(end?.kind === 'turn-end' && end.stopReason === 'cancelled');
        await service.stopAll();
    });

    it('serves file reads and writes inside the project only', async () => {
        const { root, service, window, ref, written } = await setup('files');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, `read ${path.join(root, 'a.txt')}`, []);
        assert.equal(lastText(await service.get(window, created.id)), 'READ:two');
        await service.prompt(window, created.id, `read ${path.join(root, '..', 'secret.txt')}`, []);
        assert.match(lastText(await service.get(window, created.id)), /^ERR:.*outside the project folder/);
        await service.prompt(window, created.id, `write ${path.join(root, 'new.txt')}`, []);
        assert.equal(fs.readFileSync(path.join(root, 'new.txt'), 'utf8'), 'written');
        await service.prompt(window, created.id, `write ${path.join(root, '..', 'evil.txt')}`, []);
        assert.match(lastText(await service.get(window, created.id)), /^ERR:.*outside/);
        assert.equal(fs.existsSync(path.join(root, '..', 'evil.txt')), false);
        if (process.platform !== 'win32') {
            fs.symlinkSync(path.join(root, '..'), path.join(root, 'link'));
            await service.prompt(window, created.id, `read ${path.join(root, 'link', 'secret.txt')}`, []);
            assert.match(lastText(await service.get(window, created.id)), /^ERR:.*outside/);
        }
        assert.deepEqual(written, [path.join(root, 'new.txt')]);
        await assert.rejects(service.prompt(window, created.id, 'x', [{ kind: 'file', path: '../secret.txt' }]), /outside the project/);
        await service.stopAll();
    });

    it('compares the chat\'s folder against the last commit or a branch, with the metric delta (#946)', async () => {
        const measured: string[][] = [];
        // The backend stands in: one function per "function" line, complexity 1 + its "if"s, NLOC the non-blank lines.
        const measure = async (target: string, files: readonly string[]): Promise<unknown> => {
            measured.push([...files]);
            return files.filter((file) => file.endsWith('.js')).map((file) => {
                const text = fs.readFileSync(file, 'utf8');
                const functions = text.split('\n').filter((line) => line.includes('function ')).map((line, index) => ({ functionName: `f${index}`, lineStart: index + 1, lineEnd: index + 1, lineCount: 1, complexity: 1 + (line.match(/\bif\b/g) ?? []).length, parameters: 0 }));
                return { relativePath: path.relative(target, file).split(path.sep).join('/'), status: 'success', nloc: text.split('\n').filter((line) => line.trim()).length, functions };
            });
        };
        const { root, service, window, ref } = await setup('compare', { branchCompare: { git: runGit, measure } });
        const git = async (...args: string[]): Promise<string> => (await runGit(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args])).stdout;
        await git('init', '-q', '-b', 'main');
        fs.writeFileSync(path.join(root, 'app.js'), 'function a() { return 1; }\n');
        await git('add', '.');
        await git('commit', '-q', '-m', 'base');
        await git('checkout', '-q', '-b', 'feature');
        fs.writeFileSync(path.join(root, 'app.js'), 'function a() { if (x) return 2; return 1; }\nfunction b() {}\n');
        await git('commit', '-qam', 'work');
        fs.writeFileSync(path.join(root, 'notes.txt'), 'later\n');
        const created = await service.create(window, ref);

        const bases = await service.compareBases(window, created.id);
        assert.deepEqual(bases, { branches: ['feature', 'main'], current: 'feature', defaultBase: 'main' });
        const report = await service.compareChanges(window, created.id, { mode: 'branch', ref: 'main' });
        assert.deepEqual(report.files.map((file) => [file.path, file.measure]), [['app.js', 'measured'], ['notes.txt', 'unsupported']]);
        assert.deepEqual(report.files[0]?.delta, { complexity: 2, codeLines: 1, functions: 1 });
        assert.deepEqual(report.totals.delta, { complexity: 2, codeLines: 1, functions: 1 });
        assert.equal(report.tone, 'worse');
        // Only the source files' two versions went to the backend, in one run.
        assert.equal(measured.length, 1);
        assert.equal(measured[0]?.length, 2);
        const sides = await service.compareDiff(window, created.id, report.base.commit, 'app.js', null);
        assert.deepEqual(sides, { path: 'app.js', oldText: 'function a() { return 1; }\n', newText: 'function a() { if (x) return 2; return 1; }\nfunction b() {}\n' });
        const commit = await service.compareChanges(window, created.id, { mode: 'commit' });
        assert.deepEqual(commit.files.map((file) => file.path), ['notes.txt']);

        await assert.rejects(service.compareChanges(window, created.id, { mode: 'branch', ref: '--output=/tmp/x' }), /not a branch name/);
        await assert.rejects(service.compareChanges(window, created.id, { mode: 'nope' }), /Choose what to compare/);
        await assert.rejects(service.compareDiff(window, created.id, 'HEAD', 'app.js', null), /Not a commit/);
        await assert.rejects(service.compareDiff(window, created.id, report.base.commit, '../secret.txt', null), /cannot leave the project/);
        await service.stopAll();
    });

    it('reviews the chat\'s changes: list, diff, undo, keep and restore to a message (AF5, AF6)', async () => {
        const changes = new SessionChanges({ storageDir: path.join(base, 'review', 'checkpoints'), bases: new JsonKeyValueStore(path.join(base, 'review', 'review.json')) });
        const { root, service, window, ref } = await setup('review', { changes });
        const created = await service.create(window, ref);
        const file = path.join(root, 'a.txt');
        await service.prompt(window, created.id, `write ${file}`, []);
        let state = await service.get(window, created.id);
        assert.equal(state.pendingChanges, 1);
        const first = state.items.find((item) => item.kind === 'user');
        assert.ok(first?.kind === 'user' && first.checkpoint && /^[0-9a-f]{40,64}$/.test(first.checkpoint));

        let listed = await service.changes(window, created.id);
        assert.deepEqual(listed.files.map((entry) => [entry.path, entry.status]), [['a.txt', 'modified']]);
        assert.deepEqual(await service.changeDiff(window, created.id, './a.txt'), { path: 'a.txt', oldText: 'one\ntwo\nthree\n', newText: 'written' });

        // Undo puts the file back and the chat's count follows.
        listed = await service.undoChanges(window, created.id, ['a.txt']);
        assert.equal(listed.files.length, 0);
        assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\nthree\n');
        assert.equal((await service.get(window, created.id)).pendingChanges, 0);

        // Keep accepts the change: no longer pending, still on disk.
        await service.prompt(window, created.id, `write ${file}`, []);
        assert.equal((await service.get(window, created.id)).pendingChanges, 1);
        listed = await service.keepChanges(window, created.id, 'all');
        assert.equal(listed.files.length, 0);
        assert.equal(fs.readFileSync(file, 'utf8'), 'written');

        // Restore to the first message: preview lists the file, restore writes it.
        assert.deepEqual(await service.previewRestore(window, created.id, first.checkpoint), ['a.txt']);
        assert.deepEqual(await service.restoreCheckpoint(window, created.id, first.checkpoint), ['a.txt']);
        assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\nthree\n');
        state = await service.get(window, created.id);
        assert.equal(state.pendingChanges, 1, 'the restore differs from what was kept');

        // #521: per hunk. Undo writes the hunk back; keep moves the base and leaves the disk.
        let sides = await service.changeDiff(window, created.id, 'a.txt');
        let hunks = splitHunks(sides.oldText ?? '', sides.newText ?? '');
        listed = await service.undoHunks(window, created.id, 'a.txt', hunks.map((hunk) => hunk.id));
        assert.equal(listed.files.length, 0);
        assert.equal(fs.readFileSync(file, 'utf8'), 'written');
        await service.restoreCheckpoint(window, created.id, first.checkpoint);
        sides = await service.changeDiff(window, created.id, 'a.txt');
        hunks = splitHunks(sides.oldText ?? '', sides.newText ?? '');
        listed = await service.keepHunks(window, created.id, 'a.txt', [hunks[0]?.id ?? '']);
        assert.equal(listed.files.length, 0);
        assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\nthree\n');
        assert.equal((await service.get(window, created.id)).pendingChanges, 0);
        await assert.rejects(service.undoHunks(window, created.id, 'a.txt', []), /Invalid list of changes/);
        await assert.rejects(service.keepHunks(window, created.id, 'a.txt', [7]), /Invalid change id/);
        await assert.rejects(service.keepHunks(window, created.id, 'a.txt', ['x'.repeat(65)]), /Invalid change id/);
        await assert.rejects(service.undoHunks(window, created.id, '../secret.txt', ['x']), /cannot leave the project/);
        await assert.rejects(service.undoHunks(window, created.id, 'a.txt', ['0+1:0+1:zz']), /changed since/);

        // The renderer is untrusted: foreign checkpoints, paths that leave the project and bad lists are refused.
        await assert.rejects(service.restoreCheckpoint(window, created.id, 'a'.repeat(40)), /not part of this chat/);
        await assert.rejects(service.changeDiff(window, created.id, '../secret.txt'), /cannot leave the project/);
        await assert.rejects(service.undoChanges(window, created.id, []), /Invalid list/);
        await assert.rejects(service.keepChanges(window, created.id, [42]), /Invalid file path/);
        await assert.rejects(service.undoChanges(window, created.id, ['.git/config']), /\.git/);
        await service.remove(window, created.id);
        assert.equal(changes.reviewBase(created.id), null);
        await service.stopAll();
        await changes.dispose();
    });

    it('refuses to undo or restore while the agent works', async () => {
        const changes = new SessionChanges({ storageDir: path.join(base, 'review-busy', 'checkpoints'), bases: new JsonKeyValueStore(path.join(base, 'review-busy', 'review.json')) });
        const { service, window, ref, log } = await setup('review-busy', { changes });
        const created = await service.create(window, ref);
        const turn = service.prompt(window, created.id, 'perm', []);
        await waitFor(() => log.prompts.length === 1, 'the prompt');
        const user = (await service.get(window, created.id)).items.find((item) => item.kind === 'user');
        assert.ok(user?.kind === 'user' && user.checkpoint);
        await assert.rejects(service.undoChanges(window, created.id, 'all'), /still working/);
        await assert.rejects(service.restoreCheckpoint(window, created.id, user.checkpoint), /still working/);
        // Reading is fine while it works.
        assert.deepEqual((await service.changes(window, created.id)).files, []);
        await service.cancel(window, created.id);
        await turn;
        await service.stopAll();
        await changes.dispose();
    });

    it('attaches a metric delta to its turn and refuses review actions without checkpoints', async () => {
        const { service, window, ref, messages } = await setup('delta');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello', []);
        const turn = (await service.get(window, created.id)).items.at(-1);
        assert.ok(turn?.kind === 'turn-end');
        const delta = { summary: '1 file (1 changed)', totals: [{ metric: 'codeLines', before: 10, after: 4 }], files: [], moreFiles: 0 };
        service.attachMetricDelta(created.id, turn.id, delta);
        service.attachMetricDelta(created.id, 'unknown-turn', delta);
        const after = await service.get(window, created.id);
        const ended = after.items.at(-1);
        assert.ok(ended?.kind === 'turn-end');
        assert.deepEqual(ended.metricDelta, delta);
        assert.equal(messages.filter((message) => message.kind === 'event' && message.event.type === 'metric-delta').length, 1);
        await assert.rejects(service.changes(window, created.id), /not available/);
        await service.stopAll();
    });

    it('runs agent terminals and shows their output in the tool card', { skip: process.platform === 'win32' }, async () => {
        const { service, window, ref } = await setup('terminal');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'term', []);
        const state = await service.get(window, created.id);
        assert.equal(lastText(state), 'EXIT:0 OUT:from terminal');
        const tool = state.items.find((item) => item.kind === 'tool' && item.id === 'tc2');
        assert.ok(tool?.kind === 'tool');
        const block = tool.content[0];
        assert.ok(block?.type === 'terminal');
        assert.equal(block.output.trim(), 'from terminal');
        assert.equal(block.exitCode, 0);
        await service.stopAll();
    });

    it('turns an auth error into a notice and marks the agent as needing a login', async () => {
        const { service, window, ref } = await setup('auth');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'auth', []);
        const state = await service.get(window, created.id);
        const notice = state.items.find((item) => item.kind === 'notice' && item.level === 'error');
        assert.ok(notice?.kind === 'notice' && /needs you to sign in/i.test(notice.text));
        assert.equal(state.status, 'error');
        const agents = await service.listAgents(window);
        const fake = agents.find((view) => view.ref === ref);
        assert.equal(fake?.availability, 'needs-login');
        assert.deepEqual(fake?.authMethods?.map((method) => method.type), ['terminal']);
        await service.stopAll();
    });

    it('starts no agent in an untrusted folder and refuses the built-in agent', async () => {
        const { service, window, ref, log } = await setup('untrusted', { trusted: false });
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello', []);
        const state = await service.get(window, created.id);
        assert.ok(state.items.some((item) => item.kind === 'notice' && /Restricted Mode/.test(item.text)));
        assert.equal(log.prompts.length, 0);
        await assert.rejects(service.create(window, 'builtin:p1'), /Agents view/);
        await assert.rejects(service.get(window, '../x'), /Invalid chat/);
        await service.stopAll();
    });
});

describe('Context mentions, images and the prompt library in a chat (#522, #528)', () => {
    const sources: NonNullable<AgentSessionServiceOptions['contextSources']> = {
        hotspots: () => Promise.resolve('1. src/b.ts: maxComplexity=27'),
        metrics: (_root, file) => Promise.resolve(`${file}: codeLines=3`),
        diff: () => Promise.resolve('diff --git a/a.txt b/a.txt'),
    };
    const PNG = 'iVBORw0KGgo=';

    it('resolves mentions (chips and typed) into capped context blocks and labels them on the message', async () => {
        const { service, window, ref, log } = await setup('mentions', { contextSources: sources });
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello, look at @diff', [
            { kind: 'context', context: 'hotspots' },
            { kind: 'context', context: 'metrics', path: 'src\\a.ts' },
            { kind: 'context', context: 'terminal', text: '\u001b[31mFAIL\u001b[0m' },
        ]);
        const blocks = log.prompts[0] as { type: string; text?: string }[];
        assert.equal(blocks[0]?.text, 'hello, look at @diff');
        assert.deepEqual(blocks.slice(1).map((block) => block.text), [
            '<context source="@hotspots">\n1. src/b.ts: maxComplexity=27\n</context>',
            '<context source="@metrics:src/a.ts">\nsrc/a.ts: codeLines=3\n</context>',
            '<context source="@terminal">\nFAIL\n</context>',
            '<context source="@diff">\ndiff --git a/a.txt b/a.txt\n</context>',
        ]);
        const user = (await service.get(window, created.id)).items.find((item) => item.kind === 'user');
        assert.ok(user?.kind === 'user');
        assert.deepEqual(user.attachments, ['@hotspots', '@metrics:src/a.ts', '@terminal', '@diff']);
        await assert.rejects(service.prompt(window, created.id, 'x', [{ kind: 'context', context: 'metrics', path: '../out.ts' }]), /Invalid context attachment/);
        await assert.rejects(service.prompt(window, created.id, 'x', [{ kind: 'context', context: 'nope' }]), /Invalid context attachment/);
        await service.stopAll();
    });

    it('#591: sends scene notes as one block after the message, labels them, and refuses a note outside the folder', async () => {
        const { service, window, ref, log } = await setup('scene-notes');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'Please look at these', [
            { kind: 'scene-note', note: { kind: 'file', path: 'src/a.ts', metrics: ['totalLines (height): 500'], text: 'Split this file.' } },
            { kind: 'scene-note', note: { kind: 'folder', path: 'src', metrics: ['files: 3'], text: '' } },
        ]);
        const blocks = log.prompts[0] as { type: string; text?: string }[];
        assert.equal(blocks.length, 2);
        assert.equal(blocks[0]?.text, 'Please look at these');
        assert.match(blocks[1]?.text ?? '', /^Notes pinned on the Code-XR scene of this project \(2;/);
        assert.match(blocks[1]?.text ?? '', /1\. File `src\/a\.ts`\n {3}Metrics: totalLines \(height\): 500\n {3}Note: Split this file\./);
        assert.match(blocks[1]?.text ?? '', /2\. Folder `src`\n {3}Metrics: files: 3\n {3}Note: \(no text; the person pointed at this node\)/);
        const user = (await service.get(window, created.id)).items.find((item) => item.kind === 'user');
        assert.ok(user?.kind === 'user');
        assert.deepEqual(user.attachments, ['Note: src/a.ts', 'Note: src']);
        await assert.rejects(service.prompt(window, created.id, 'x', [{ kind: 'scene-note', note: { kind: 'file', path: '../out.ts', metrics: [], text: '' } }]), /Invalid scene note/);
        await assert.rejects(service.prompt(window, created.id, 'x', [{ kind: 'scene-note', note: { kind: 'function', path: 'a.ts', metrics: [], text: '' } } as never]), /Invalid scene note/);
        await service.stopAll();
    });

    it('refuses images when the agent does not advertise promptCapabilities.image', async () => {
        const { service, window, ref, log } = await setup('no-images');
        const created = await service.create(window, ref);
        await waitFor(() => log.clientCapabilities !== undefined, 'the agent to start');
        await service.prompt(window, created.id, 'hello', []);
        assert.equal((await service.get(window, created.id)).promptImages, false);
        await assert.rejects(service.prompt(window, created.id, 'hello', [{ kind: 'image', mimeType: 'image/png', data: PNG }]), /does not accept images/);
        assert.equal(log.prompts.length, 1);
        await service.stopAll();
    });

    it('#949: sends picked page elements as one block, their screenshot only to an agent that accepts images, and refuses a foreign page', async () => {
        const element = { url: 'http://localhost:5173/settings', selector: '#app > button.primary', tag: 'button', text: 'Save', attributes: ['class=primary'], box: { x: 10, y: 20, width: 120, height: 36 }, viewport: { width: 1280, height: 800 } };
        for (const image of [true, false]) {
            const { service, window, ref, log } = await setup(`page-elements-${image}`, { image });
            const created = await service.create(window, ref);
            await service.prompt(window, created.id, 'Fix this button', [{ kind: 'page-element', element, screenshot: { mimeType: 'image/png', data: PNG } }]);
            const blocks = log.prompts[0] as { type: string; text?: string }[];
            assert.deepEqual(blocks.map((block) => block.type), image ? ['text', 'text', 'image'] : ['text', 'text']);
            assert.match(blocks[1]?.text ?? '', /^Element the person picked in the running page of this project/);
            assert.match(blocks[1]?.text ?? '', /1\. `<button>` at `#app > button\.primary`\n {3}Page: http:\/\/localhost:5173\/settings\n {3}Text: "Save"/);
            assert.equal(/Screenshot: attached/.test(blocks[1]?.text ?? ''), image);
            const user = (await service.get(window, created.id)).items.find((item) => item.kind === 'user');
            assert.ok(user?.kind === 'user');
            assert.deepEqual(user.attachments, ['Element: button.primary']);
            await assert.rejects(service.prompt(window, created.id, 'x', [{ kind: 'page-element', element: { ...element, url: 'https://example.org/' } }]), /Invalid page element/);
            await assert.rejects(service.prompt(window, created.id, 'x', [{ kind: 'page-element', element, screenshot: { mimeType: 'image/svg+xml', data: PNG } } as never]), /Invalid page element screenshot/);
            await service.stopAll();
        }
    });

    it('sends images to an agent that accepts them, checked, with their thumbnails on the message', async () => {
        const { service, window, ref, log } = await setup('images', { image: true });
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello', [{ kind: 'image', mimeType: 'image/png', data: PNG, name: 'shot.png', thumbnail: 'data:image/jpeg;base64,AAAA' }]);
        const state = await service.get(window, created.id);
        assert.equal(state.promptImages, true);
        assert.deepEqual((log.prompts[0] as { type: string }[]).map((block) => block.type), ['text', 'image']);
        const user = state.items.find((item) => item.kind === 'user');
        assert.ok(user?.kind === 'user');
        assert.deepEqual(user.images, [{ name: 'shot.png', thumbnail: 'data:image/jpeg;base64,AAAA' }]);
        await assert.rejects(service.prompt(window, created.id, 'x', [{ kind: 'image', mimeType: 'image/svg+xml', data: PNG }]), /Only PNG, JPEG/);
        await assert.rejects(service.prompt(window, created.id, 'x', [{ kind: 'image', mimeType: 'image/png', data: 'A'.repeat(7_000_004) }]), /larger than 5 MB/);
        await service.stopAll();
    });

    it('lists the prompt library and expands a command before it is sent, keeping the typed text in the transcript', async () => {
        const { service, window, ref, log, root } = await setup('library', { contextSources: sources });
        fs.mkdirSync(path.join(root, '.codexr', 'prompts'), { recursive: true });
        fs.writeFileSync(path.join(root, '.codexr', 'prompts', 'fix.md'), '---\nname: fix\ndescription: Fix the selection\n---\nFix {{selection}} using {{hotspots}}');
        const created = await service.create(window, ref);
        const listed = await service.listPrompts(window, created.id);
        assert.deepEqual(listed.map((prompt) => `${prompt.name}:${prompt.source}`), ['fix:project', 'xr-refactor-hotspot:builtin', 'xr-review-turn:builtin']);
        assert.deepEqual(listed[0]?.placeholders, ['selection', 'hotspots']);
        await service.prompt(window, created.id, '/fix quickly', [{ kind: 'selection', path: 'a.txt', startLine: 1, endLine: 1, text: 'one', inline: true }]);
        const sent = log.prompts[0] as { type: string; text?: string }[];
        assert.equal(sent.length, 1, 'the inline selection only fills the placeholder');
        assert.equal(sent[0]?.text, 'Fix a.txt (lines 1-1):\n```\none\n``` using 1. src/b.ts: maxComplexity=27\n\nquickly');
        const user = (await service.get(window, created.id)).items.find((item) => item.kind === 'user');
        assert.ok(user?.kind === 'user');
        assert.equal(user.text, '/fix quickly');
        assert.equal(user.attachments, undefined);
        await service.stopAll();
    });
});

describe('Chat search and Markdown export (#538)', () => {
    function chat(root: string, id: string, title: string, items: TranscriptItem[]): AgentSessionState {
        return { ...emptySession({ id, title, agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: root, createdAt: AT, updatedAt: AT }), items };
    }

    it('searches stored chats by title and transcript, without case or accents, and a newer search cancels an older one', async () => {
        const { service, window, store, root } = await setup('search');
        await store.saveNow(chat(root, 'chat-a', 'Arreglar la canción', [{ kind: 'user', id: 'u1', text: 'nothing here', at: AT }]));
        await store.saveNow(chat(root, 'chat-b', 'Other', [{ kind: 'user', id: 'u1', text: 'Please fix the\nLOGIN form', at: AT }, { kind: 'assistant', id: 'a1', text: 'Done' }]));
        await store.saveNow(chat(root, 'chat-c', 'Unrelated', [{ kind: 'thought', id: 't1', text: 'login form' }]));

        const byTitle = await service.searchChats(window, 'CANCION');
        assert.deepEqual(byTitle.hits.map((hit) => [hit.sessionId, hit.titleMatches.length, hit.snippet]), [['chat-a', 1, null]]);
        const byText = await service.searchChats(window, 'login form');
        assert.equal(byText.cancelled, false);
        assert.deepEqual(byText.hits.map((hit) => hit.sessionId), ['chat-b'], 'the agent\'s thinking is not searched');
        assert.equal(byText.hits[0]?.snippet?.text, 'Please fix the LOGIN form');
        assert.deepEqual(await service.searchChats(window, '   '), { query: '   ', hits: [], cancelled: false, truncated: false });

        const older = service.searchChats(window, 'fix');
        const newer = service.searchChats(window, 'done');
        assert.equal((await older).cancelled, true);
        assert.deepEqual((await newer).hits.map((hit) => hit.sessionId), ['chat-b']);
        await assert.doesNotReject(service.searchChats(window, 42));
        await service.stopAll();
    });

    it('renders a stored chat as Markdown with its file name and project folder', async () => {
        const { service, window, store, root } = await setup('export');
        await store.saveNow(chat(root, 'chat-x', 'Fix: login?', [
            { kind: 'user', id: 'u1', text: 'Fix it', at: AT },
            { kind: 'tool', id: 't1', title: `Edit ${path.join(root, 'a.txt')}`, toolKind: 'edit', status: 'completed', locations: [{ path: path.join(root, 'a.txt') }], content: [] },
            { kind: 'assistant', id: 'a1', text: 'Fixed.' },
        ]));
        const exported = await service.transcriptMarkdown(window, 'chat-x');
        assert.equal(exported.fileName, 'Fix- login.md');
        assert.equal(exported.root, root);
        assert.match(exported.text, /^# Fix: login\?/);
        assert.match(exported.text, /- \*\*Edit\*\* a\.txt\n/);
        assert.match(exported.text, /## Edited files\n\n- `a\.txt`/);
        await assert.rejects(service.transcriptMarkdown(window, '../x'), /Invalid chat/);
        await service.stopAll();
    });
});

describe('AcpConnection over a real child process', () => {
    it('spawns an agent, speaks ndjson over its stdio and stops it on close', async () => {
        const updates: unknown[] = [];
        const handlers = {
            onUpdate: (_id: string, update: unknown) => updates.push(update),
            requestPermission: () => Promise.resolve({ outcome: { outcome: 'cancelled' as const } }),
            readTextFile: () => Promise.reject(new Error('no')),
            writeTextFile: () => Promise.reject(new Error('no')),
            createTerminal: () => Promise.reject(new Error('no')),
            terminalOutput: () => ({ output: '', truncated: false }),
            waitForTerminalExit: () => Promise.reject(new Error('no')),
            killTerminal: () => undefined,
            releaseTerminal: () => undefined,
        };
        const script = path.join(import.meta.dirname, 'fixtures', 'fakeAcpAgent.mjs');
        const connection = AcpConnection.spawn({ command: process.execPath, args: [script], env: { PATH: process.env['PATH'] ?? '' } }, import.meta.dirname, handlers);
        const init = await connection.initialize();
        assert.equal(init.protocolVersion, 1);
        const session = await connection.newSession(import.meta.dirname, []);
        const response = await connection.prompt(session.sessionId, [{ type: 'text', text: 'ping' }]);
        assert.equal(response.stopReason, 'end_turn');
        assert.deepEqual(updates, [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'echo:ping' } }]);
        const closed = new Promise<void>((resolve) => connection.onClose(() => resolve()));
        connection.close();
        await closed;
        assert.equal(connection.isClosed, true);
    });

    it('rejects pending requests with the reason when the agent cannot start', async () => {
        const connection = AcpConnection.spawn({ command: path.join(base, 'no-such-agent'), args: [], env: {} }, base, {} as never);
        await assert.rejects(connection.initialize(), /no-such-agent|ENOENT|exited/);
    });

    it('reports the exit code and the stderr tail when the agent dies, not just a closed stream', async () => {
        const crash = 'process.stdin.once("data", () => { process.stderr.write("Cannot find module foo\\n"); process.exit(3); });';
        const connection = AcpConnection.spawn({ command: process.execPath, args: ['-e', crash], env: { PATH: process.env['PATH'] ?? '' } }, base, {} as never);
        await assert.rejects(connection.initialize(), /exited with code 3.*Cannot find module foo/);
    });
});

describe('One Claude Code session everywhere (#431)', () => {
    it('shares a chat on claude.ai through the adapter\'s /remote-control, after consent, and stops sharing it', async () => {
        const { service, window, ref, log } = await setup('remote-control');
        const created = await service.create(window, ref);
        await assert.rejects(service.setRemoteControl(window, created.id, true, () => Promise.resolve('once')), /cannot open this chat on claude\.ai/);
        await service.prompt(window, created.id, 'rcready', []);
        let state = await service.get(window, created.id);
        assert.deepEqual(state.remoteControl, { available: true, active: false, url: null });

        let asked = 0;
        assert.equal(await service.setRemoteControl(window, created.id, true, () => {
            asked += 1;
            return Promise.resolve(false);
        }), false);
        assert.equal(asked, 1);
        const sentCommands = (): number => remoteCommands(log);
        assert.equal(sentCommands(), 0, 'declined: nothing sent');

        const on = await service.setRemoteControl(window, created.id, true, () => Promise.resolve('once'));
        assert.deepEqual(on, { available: true, active: true, url: 'https://claude.ai/code/session_01RemoteFake99' });
        const off = await service.setRemoteControl(window, created.id, false, () => Promise.reject(new Error('turning off never asks')));
        assert.deepEqual(off, { available: true, active: false, url: null });
        assert.equal(sentCommands(), 2);
        // #987: the commands and the adapter's answers are not the chat's messages.
        state = await service.get(window, created.id);
        assert.deepEqual(state.items.filter((item) => item.kind === 'user').map((item) => item.kind === 'user' && item.text), ['rcready']);
        assert.equal(state.items.some((item) => item.kind === 'assistant' && /Remote Control/.test(item.text)), false);
        assert.equal(state.status === 'error', false);
        await service.stopAll();
    });

    it('#986: no question when chats start; the first Open on claude.ai asks once, and "every chat" starts the next ones shared', async () => {
        let mode: 'ask' | 'always' | 'never' = 'ask';
        const policy = {
            mode: () => Promise.resolve(mode),
            remember: (next: 'always' | 'never') => {
                mode = next;
                return Promise.resolve();
            },
        };
        const { service, window, ref, log, messages } = await setup('remote-auto', { claude: true, claudeRemoteControl: policy });
        assert.deepEqual((log.clientCapabilities as { session?: unknown } | undefined)?.session, undefined, 'nothing started yet');
        const first = await service.create(window, ref);
        const second = await service.create(window, ref);
        await Promise.all([service.prompt(window, first.id, 'hello', []), service.prompt(window, second.id, 'hello', [])]);
        assert.equal(mode, 'ask', 'starting chats asks nothing');
        assert.deepEqual((log.clientCapabilities as { session?: unknown }).session, { notices: {}, compaction: {} }, '#588: compactions are asked for too');
        assert.deepEqual(log.newSessionMeta, [null, null]);
        let asked = 0;
        const on = await service.setRemoteControl(window, first.id, true, () => {
            asked += 1;
            return Promise.resolve('always');
        });
        assert.equal(asked, 1);
        assert.equal(on && on.url, 'https://claude.ai/code/session_01RemoteFake99');
        assert.equal(mode, 'always', '"Every chat" is remembered');
        // Later: no question, and a new chat starts already shared.
        await service.setRemoteControl(window, second.id, true, () => Promise.reject(new Error('always never asks')));
        const third = await service.create(window, ref);
        await service.prompt(window, third.id, 'hello', []);
        assert.deepEqual(log.newSessionMeta?.at(-1), { claudeCode: { options: { settings: { remoteControlAtStartup: true } } } });
        await waitFor(() => messages.some((message) => message.kind === 'event' && message.sessionId === third.id && message.event.type === 'remote-control' && message.event.remote.active), 'the connected notice');
        const state = await service.get(window, third.id);
        assert.equal(state.remoteControl?.url, 'https://claude.ai/code/session_01AutoFake42');
        await service.stopAll();
    });

    it('#987: opening a stopped chat on claude.ai waits for Claude Code to connect Remote Control instead of failing', async () => {
        const always = { mode: () => Promise.resolve('always' as const), remember: () => Promise.resolve() };
        const { service, window, ref, log } = await setup('remote-reopen', { claude: true, claudeRemoteControl: always });
        const chat = await service.create(window, ref);
        // Its agent is not running: opening it on claude.ai starts it, and Claude Code connects by itself.
        const on = await service.setRemoteControl(window, chat.id, true, () => Promise.reject(new Error('always never asks')));
        assert.equal(on && on.active, true);
        assert.equal(on && on.url, 'https://claude.ai/code/session_01AutoFake42');
        assert.equal(log.prompts.length, 0, 'no /remote-control sent into the connection in flight');
        const state = await service.get(window, chat.id);
        assert.notEqual(state.status, 'error');
        assert.equal(state.items.some((item) => item.kind === 'notice' && /already being changed/.test(item.text)), false);
        await service.stopAll();
    });

    it('#987: a /remote-control refused because Remote Control is already being changed waits for that change, never a chat error', async () => {
        // Claude Code itself starts Remote Control (a rollout or its own settings), though the IDE did not ask.
        const { service, window, ref, log } = await setup('remote-inflight', { claude: true, autoRemote: true });
        const chat = await service.create(window, ref);
        await service.prompt(window, chat.id, 'rcready', []);
        const [a, b] = await Promise.all([
            service.setRemoteControl(window, chat.id, true, () => Promise.resolve('once')),
            service.setRemoteControl(window, chat.id, true, () => Promise.resolve('once')),
        ]);
        assert.equal(a && a.active, true);
        assert.deepEqual(a, b, 'a second click joins the first change');
        assert.equal(log.remoteRefused, 1, 'the command met the connection in flight');
        assert.equal(remoteCommands(log), 1, 'and was not sent again once Remote Control was on');
        const state = await service.get(window, chat.id);
        assert.notEqual(state.status, 'error');
        assert.equal(state.items.some((item) => item.kind === 'notice' && /already being changed/.test(item.text)), false);
        await service.stopAll();
    });

    it('#824: session/new gets the MCP servers built for this agent, from what it advertised in initialize', async () => {
        const seen: { root: string | null; agentRef: string; http: unknown }[] = [];
        const { service, window, ref, log, root } = await setup('agent-mcp', {
            mcpHttp: true,
            mcpServers: (workspaceRoot, agentContext) => {
                const http = (agentContext.agentCapabilities as { mcpCapabilities?: { http?: unknown } }).mcpCapabilities?.http;
                seen.push({ root: workspaceRoot, agentRef: agentContext.agentRef, http });
                return Promise.resolve([
                    { name: 'code-xr', command: '/node', args: ['index.cjs'], env: [] },
                    ...(http === true ? [{ type: 'http' as const, name: 'linear', url: 'https://mcp.linear.app/mcp', headers: [{ name: 'Authorization', value: 'Bearer t' }] }] : []),
                ]);
            },
        });
        const chat = await service.create(window, ref);
        await service.prompt(window, chat.id, 'hello', []);
        assert.deepEqual(seen, [{ root, agentRef: ref, http: true }]);
        assert.deepEqual(log.newSessionMcp, [[
            { name: 'code-xr', command: '/node', args: ['index.cjs'], env: [] },
            { type: 'http', name: 'linear', url: 'https://mcp.linear.app/mcp', headers: [{ name: 'Authorization', value: 'Bearer t' }] },
        ]]);
        await service.stopAll();
    });

    it('#944: the context inspector lists the instruction files of the chat\'s folder and the MCP servers its session got (names only)', async () => {
        const { service, window, ref, root } = await setup('context-files', {
            mcpServers: () => Promise.resolve([
                { name: 'code-xr', command: '/node', args: ['index.cjs'], env: [] },
                { type: 'http' as const, name: 'linear', url: 'https://mcp.linear.app/mcp', headers: [{ name: 'Authorization', value: 'Bearer t' }] },
            ]),
        });
        fs.mkdirSync(path.join(root, '.git'), { recursive: true });
        fs.mkdirSync(path.join(root, '.claude', 'rules'), { recursive: true });
        fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'x'.repeat(400));
        fs.writeFileSync(path.join(root, 'AGENTS.md'), 'y'.repeat(24_000));
        fs.writeFileSync(path.join(root, '.claude', 'rules', 'style.md'), 'z'.repeat(40));
        const chat = await service.create(window, ref);
        const before = await service.contextFiles(window, chat.id);
        assert.deepEqual(before.files.map((file) => [file.display, file.workspacePath, file.tokens, file.oversize, file.readBy.join(', ')]), [
            ['CLAUDE.md', 'CLAUDE.md', 100, false, 'Claude Code'],
            ['AGENTS.md', 'AGENTS.md', 6000, true, 'Codex, Gemini CLI'],
            ['.claude/rules/style.md', '.claude/rules/style.md', 10, false, 'Claude Code'],
        ]);
        assert.equal(before.threshold, 5000);
        assert.equal(before.totalTokens, 6110);
        await service.prompt(window, chat.id, 'hello', []);
        const after = await service.contextFiles(window, chat.id);
        assert.deepEqual(after.mcpServers, [{ name: 'code-xr', transport: 'stdio' }, { name: 'linear', transport: 'http' }]);
        assert.ok(!JSON.stringify(after).includes('Bearer'), 'no header or command reaches the page');
        await assert.rejects(service.contextFiles(window, '../x'), /Invalid chat/);
        await service.stopAll();
    });

    it('#456: never starts on claude.ai for "never", nor for an agent that is not Claude Code', async () => {
        const never = { mode: () => Promise.resolve('never' as const), remember: () => Promise.reject(new Error('never stores')) };
        const a = await setup('remote-never', { claude: true, claudeRemoteControl: never });
        const chat = await a.service.create(a.window, a.ref);
        await a.service.prompt(a.window, chat.id, 'hello', []);
        assert.deepEqual(a.log.newSessionMeta, [null]);
        await assert.rejects(a.service.setRemoteControl(a.window, chat.id, true, () => Promise.reject(new Error('never asks'))), /off\. Turn it on in Settings/);
        await a.service.stopAll();
        const always = { mode: () => Promise.resolve('always' as const), remember: () => Promise.resolve() };
        const b = await setup('remote-other-agent', { claudeRemoteControl: always });
        const other = await b.service.create(b.window, b.ref);
        await b.service.prompt(b.window, other.id, 'hello', []);
        assert.deepEqual(b.log.newSessionMeta, [null]);
        await b.service.stopAll();
    });

    it('shows a message typed on claude.ai as the chat\'s own, marked remote, without starting a local turn', async () => {
        const { service, window, ref, messages } = await setup('remote-user');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'fromweb', []);
        await waitFor(() => messages.some((message) => message.kind === 'event' && message.event.type === 'assistant-chunk' && message.event.text === 'Answered remotely'), 'the remote turn');
        const state = await service.get(window, created.id);
        const remote = state.items.filter((item) => item.kind === 'user' && item.remote);
        assert.equal(remote.length, 1);
        assert.ok(remote[0]?.kind === 'user' && remote[0].text === 'typed on the phone');
        assert.equal(state.status, 'idle');
        await service.stopAll();
    });

    it('refuses an import from claude.ai without a claude.ai link, or for an agent that is not Claude Code', async () => {
        const { service, window, ref } = await setup('teleport');
        let asked = false;
        const confirm = (): Promise<boolean> => {
            asked = true;
            return Promise.resolve(true);
        };
        await assert.rejects(service.importFromWeb(window, ref, 'https://example.com/session_01abcdefgh', 80, 24, confirm), /claude\.ai\/code session link/);
        await assert.rejects(service.importFromWeb(window, ref, 'session_01abcdefgh; rm -rf /', 80, 24, confirm), /claude\.ai\/code session link/);
        assert.equal(asked, false);
        await assert.rejects(service.importFromWeb(window, ref, 'https://claude.ai/code/session_01abcdefgh', 80, 24, confirm), /Only Claude Code/);
        assert.equal(await service.importFromWeb(window, ref, 'session_01abcdefgh', 80, 24, () => Promise.resolve(false)), null);
        await service.stopAll();
    });

    it('never reads a chat from disk as still shared', async () => {
        const dir = path.join(base, 'remote-store');
        const id = '7d1f2c3a-4b5e-4f60-8a9b-0c1d2e3f4a5b';
        const state = { ...fresh(), id, remoteControl: { available: true, active: true, url: 'https://claude.ai/code/session_01x' } };
        await new SessionStore(dir, { debounceMs: 5 }).saveNow(state);
        const loaded = await new SessionStore(dir, { debounceMs: 5 }).load('/p', id);
        assert.deepEqual(loaded?.remoteControl, { available: true, active: false, url: null });
    });
});
