import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent, methods, type AgentContext } from '@agentclientprotocol/sdk';
import type { AgentSessionMessage } from '../src/shared/agentSession.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { AcpConnection } from '../src/main/agentSessions/acpConnection.ts';
import { AgentCatalog } from '../src/main/agentSessions/agentCatalog.ts';
import { AgentSessionService, type WindowPort } from '../src/main/agentSessions/agentSessionService.ts';
import { ChatSyncWatcher } from '../src/main/agentSessions/chatSyncWatcher.ts';
import { SessionStore } from '../src/main/agentSessions/sessionStore.ts';
import { t } from '../src/shared/i18n/i18n.ts';

/**
 * #953: two-way chat sync with an agent's own tool, against an in-process
 * ACP agent standing in for Claude Code: its "store" is a list the test
 * changes outside the IDE, as `claude --resume` in a terminal would.
 */

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-chat-sync-'));
const stores: SessionStore[] = [];
after(async () => {
    // A write still on its way would fail once its folder is gone.
    await Promise.all(stores.map((store) => store.flush()));
    fs.rmSync(base, { recursive: true, force: true });
});

interface ToolSession { sessionId: string; cwd: string; title: string; updatedAt: string; messages: string[] }

function toolAgent(store: ToolSession[], log: { loads: string[]; lists: number; refuse?: boolean }) {
    let client: AgentContext | null = null;
    const update = (sessionId: string, value: unknown): Promise<void> => (client as AgentContext).notify(methods.client.session.update, { sessionId, update: value as never });
    return agent({ name: 'tool' })
        .onConnect((connection) => {
            client = connection.client;
        })
        .onRequest(methods.agent.initialize, () => {
            if (log.refuse) {
                throw new Error('The agent is out of order.');
            }
            return { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } as never };
        })
        .onRequest(methods.agent.session.new, ({ params }) => {
            const sessionId = `ide-${store.length + 1}`;
            store.push({ sessionId, cwd: params.cwd, title: 'From the IDE', updatedAt: new Date().toISOString(), messages: [] });
            return { sessionId };
        })
        .onRequest(methods.agent.session.list, ({ params }) => {
            log.lists += 1;
            return { sessions: store.filter((session) => session.cwd === params.cwd).map(({ sessionId, cwd, title, updatedAt }) => ({ sessionId, cwd, title, updatedAt })) };
        })
        .onRequest(methods.agent.session.load, async ({ params }) => {
            log.loads.push(params.sessionId);
            const session = store.find((candidate) => candidate.sessionId === params.sessionId);
            for (const text of session?.messages ?? []) {
                await update(params.sessionId, { sessionUpdate: text.startsWith('> ') ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text: text.replace(/^> /, '') } });
            }
            return {};
        })
        .onRequest(methods.agent.session.prompt, async ({ params }) => {
            const session = store.find((candidate) => candidate.sessionId === params.sessionId);
            session?.messages.push('> asked here', 'answered here');
            if (session) {
                session.updatedAt = new Date().toISOString();
            }
            await update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answered here' } });
            return { stopReason: 'end_turn' };
        });
}

async function setup(name: string, enabled = true) {
    const root = path.join(base, name, 'project');
    fs.mkdirSync(root, { recursive: true });
    // The Claude Code preset, "installed" by the IDE (its bin is never run: the connection is in-process).
    const pkg = path.join(base, name, 'packages', 'node_modules', '@agentclientprotocol', 'claude-agent-acp');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@agentclientprotocol/claude-agent-acp', version: '0.117.1', bin: { 'claude-agent-acp': 'index.js' } }));
    fs.writeFileSync(path.join(pkg, 'index.js'), '');
    const catalog = new AgentCatalog({ packagesDir: path.join(base, name, 'packages'), store: new JsonKeyValueStore(path.join(base, name, 'agents.json')), env: { PATH: '' }, platform: process.platform, execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
    const tool: ToolSession[] = [];
    const log = { loads: [] as string[], lists: 0, refuse: false };
    const messages: AgentSessionMessage[] = [];
    const window: WindowPort = { id: 1, send: (message) => messages.push(message), isDestroyed: () => false };
    const settings = { claude: enabled, codex: false, gemini: false };
    const asked: string[] = [];
    const store = new SessionStore(path.join(base, name, 'sessions'), { debounceMs: 5 });
    stores.push(store);
    const service = new AgentSessionService({
        catalog,
        store,
        decisions: new JsonKeyValueStore(path.join(base, name, 'decisions.json')),
        chatSync: {
            enabled: (which) => Promise.resolve(settings[which]),
            set: (which, on) => {
                settings[which] = on;
                return Promise.resolve();
            },
            dismissed: new JsonKeyValueStore(path.join(base, name, 'chat-sync.json')),
        },
        rootOf: () => root,
        isTrusted: () => true,
        readText: (file) => fs.promises.readFile(file, 'utf8'),
        writeText: (file, content) => fs.promises.writeFile(file, content),
        openTerminal: () => Promise.reject(new Error('no terminal')),
        connect: (_launch, _cwd, handlers) => AcpConnection.inProcess(toolAgent(tool, log), handlers),
        spawnAllowed: true,
        probeDir: path.join(base, name, 'probe'),
        homeDir: path.join(base, name, 'home'),
        terminalEnv: { PATH: '' },
    });
    return { root, service, window, messages, tool, log, settings, asked, store };
}

async function waitFor(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
    for (let i = 0; i < 300; i++) {
        if (await check()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${what}.`);
}

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const REF = 'acp:claude';

describe('chat sync with the agent\'s own tool (#953)', () => {
    it('#985: turns on and off without a question; off means nothing syncs', async () => {
        const { service, window, settings } = await setup('toggle', false);
        const claude = (await service.listAgents(window)).find((view) => view.ref === REF);
        assert.equal(claude?.chatSync?.tool, 'Claude Code');
        assert.equal(claude?.chatSync?.verdict, 'two-way');
        assert.equal(claude?.chatSync?.enabled, false);
        assert.equal(claude?.chatSync?.continueCommand, 'claude --resume {id}');
        assert.match(claude?.chatSync?.folder ?? '', /\.claude[\\/]projects$/);
        const gemini = (await service.listAgents(window)).find((view) => view.ref === 'acp:gemini');
        assert.equal(gemini?.chatSync?.verdict, 'one-way');
        const view = await service.setChatSync(window, REF, true);
        assert.ok(view && view.chatSync?.enabled);
        assert.equal(settings.claude, true);
        await assert.rejects(service.setChatSync(window, 'acp:gemini', true), /cannot list its own chats/);
        // Off means nothing syncs.
        assert.deepEqual(await (await setup('off', false)).service.syncChats(window, REF), { added: 0, updated: 0 });
    });

    it('adds the folder\'s chats started in the tool on their own, marked as the tool\'s, and reads them from the agent', async () => {
        const { service, window, tool, root, log, messages } = await setup('add');
        tool.push({ sessionId: 'term-1', cwd: root, title: 'Started in the terminal', updatedAt: ago(60_000), messages: ['> hello', 'hi there'] });
        tool.push({ sessionId: 'other', cwd: path.join(base, 'elsewhere'), title: 'Other folder', updatedAt: ago(1000), messages: [] });
        assert.deepEqual(await service.syncChats(window, REF), { added: 1, updated: 0 });
        await waitFor(() => messages.some((message) => message.kind === 'sessions-changed'), 'the list to refresh');
        const summary = (await service.listProjects(window)).find((project) => project.current)?.sessions[0];
        assert.equal(summary?.title, 'Started in the terminal');
        assert.equal(summary?.sync?.tool, 'Claude Code');
        assert.equal(summary?.sync?.fromTool, true);
        // Opening it: the agent reads its own session.
        await service.get(window, summary?.id);
        await waitFor(async () => (await service.get(window, summary?.id)).historyPending !== true, 'the replay');
        assert.deepEqual(log.loads, ['term-1']);
        // The replayed messages are history, not a turn: the chat is ready for the next message.
        assert.equal((await service.get(window, summary?.id)).status, 'idle');
        // A second pass adds nothing.
        assert.deepEqual(await service.syncChats(window, REF), { added: 0, updated: 0 });
    });

    it('a chat the tool changed is "Updated in <tool>" and reloads from the agent; the IDE\'s own turns are not', async () => {
        const { service, window, tool, root, log } = await setup('updated');
        tool.push({ sessionId: 'term-1', cwd: root, title: 'Shared', updatedAt: ago(120_000), messages: ['> first', 'one'] });
        await service.syncChats(window, REF);
        const id = (await service.listProjects(window)).find((project) => project.current)?.sessions[0]?.id ?? '';
        await service.get(window, id);
        await waitFor(async () => (await service.get(window, id)).historyPending !== true, 'the first replay');
        // The IDE's own turn moves the tool's time: no "updated".
        await service.prompt(window, id, 'asked here', []);
        await service.syncChats(window, REF);
        assert.equal((await service.get(window, id)).sync?.updatedElsewhere, undefined);
        // The agent here lets go; then the person continues in the terminal, well after the IDE's own writes.
        await (service as unknown as { stopAgent(live: unknown): Promise<void> }).stopAgent((service as unknown as { live: Map<string, unknown> }).live.get(id));
        ((service as unknown as { live: Map<string, { ownWriteUntil: number }> }).live.get(id) as { ownWriteUntil: number }).ownWriteUntil = 0;
        const session = tool[0] as ToolSession;
        session.messages.push('> from the terminal', 'terminal answer');
        session.updatedAt = new Date(Date.now() + 1000).toISOString();
        const loadsBefore = log.loads.length;
        assert.deepEqual(await service.syncChats(window, REF), { added: 0, updated: 1 });
        const summary = (await service.listProjects(window)).find((project) => project.current)?.sessions[0];
        assert.equal(summary?.sync?.updatedElsewhere, true);
        // It is open here: it reads its history again from the agent, which then lets go.
        await waitFor(async () => (await service.get(window, id)).historyPending !== true && log.loads.length > loadsBefore, 'the reload');
        const texts = (await service.get(window, id)).items.filter((item) => item.kind === 'user' || item.kind === 'assistant').map((item) => ('text' in item ? item.text : ''));
        assert.ok(texts.includes('from the terminal') && texts.includes('terminal answer'), JSON.stringify(texts));
        assert.equal(texts.filter((text) => text === 'first').length, 1, 'no duplicated history');
    });

    it('one writer at a time: the tool writing while the IDE holds the session open is a warning, not an overwrite', async () => {
        const { service, window, tool, root } = await setup('conflict');
        const created = await service.create(window, REF);
        assert.equal(created.sync?.tool, 'Claude Code', 'a chat started here is the tool\'s session from the start');
        await service.prompt(window, created.id, 'hello', []);
        const live = (service as unknown as { live: Map<string, { ownWriteUntil: number; agent: unknown }> }).live.get(created.id);
        assert.ok(live?.agent, 'the agent holds the session');
        await service.syncChats(window, REF);
        live.ownWriteUntil = 0;
        const session = tool.find((candidate) => candidate.cwd === root) as ToolSession;
        session.updatedAt = new Date(Date.now() + 1000).toISOString();
        assert.deepEqual(await service.syncChats(window, REF), { added: 0, updated: 1 });
        const state = await service.get(window, created.id);
        assert.equal(state.sync?.conflict, true);
        assert.equal(live.agent, null, 'the IDE let go of the session');
        // Sending again reads the history first, then the new message follows it, and the marks clear.
        await service.prompt(window, created.id, 'again', []);
        const after = await service.get(window, created.id);
        assert.equal(after.sync?.updatedElsewhere, false);
        const users = after.items.filter((item) => item.kind === 'user').map((item) => ('text' in item ? item.text : ''));
        assert.equal(users.at(-1), 'again');
    });

    it('removing a chat never deletes it in the tool, and sync does not bring it back', async () => {
        const { service, window, tool, root } = await setup('remove');
        tool.push({ sessionId: 'term-1', cwd: root, title: 'Keep me in the tool', updatedAt: ago(1000), messages: [] });
        await service.syncChats(window, REF);
        const id = (await service.listProjects(window)).find((project) => project.current)?.sessions[0]?.id ?? '';
        await service.remove(window, id);
        assert.equal(tool.length, 1, 'the tool keeps its session');
        assert.deepEqual(await service.syncChats(window, REF), { added: 0, updated: 0 });
        assert.equal((await service.listProjects(window)).find((project) => project.current)?.sessions.length, 0);
        // The confirmation says so.
        assert.match(t('chats.sync.deleteNote', { tool: 'Claude Code' }), /stays in Claude Code/);
    });

    it('a pass where nothing moved loads no chat, however many there are', async () => {
        const { service, window, tool, root, store } = await setup('many');
        for (let i = 0; i < 20; i++) {
            tool.push({ sessionId: `term-${i}`, cwd: root, title: `Chat ${i}`, updatedAt: ago(60_000), messages: ['> hi'] });
        }
        assert.deepEqual(await service.syncChats(window, REF), { added: 20, updated: 0 });
        await store.flush();
        await store.chats(root); // read once for the list, not kept
        const load = store.load.bind(store);
        const loaded: string[] = [];
        store.load = (folder, id) => {
            loaded.push(id);
            return load(folder, id);
        };
        // As after a restart: the chats are on disk and none is open.
        const chats = (service as unknown as { live: Map<string, unknown> }).live;
        chats.clear();
        assert.deepEqual(await service.syncChats(window, REF), { added: 0, updated: 0 });
        assert.deepEqual(loaded, []);
        // One moved in the tool: only that one is loaded.
        tool[3] = { ...tool[3]!, updatedAt: ago(0) };
        assert.deepEqual(await service.syncChats(window, REF), { added: 0, updated: 1 });
        assert.equal(loaded.length, 1);
    });

    it('refuses a message sent before the history could be read, so its sender keeps it', async () => {
        const { service, window, tool, root, log } = await setup('unread');
        tool.push({ sessionId: 'term-1', cwd: root, title: 'Gone', updatedAt: ago(1000), messages: ['> hi'] });
        await service.syncChats(window, REF);
        const id = (await service.listProjects(window)).find((project) => project.current)?.sessions[0]?.id;
        log.refuse = true;
        await assert.rejects(service.prompt(window, id, 'my message', []));
        const state = await service.get(window, id);
        assert.deepEqual(state.items.filter((item) => item.kind === 'user'), []);
        assert.equal(state.status, 'error');
    });

    it('turning sync off keeps the chats, without the marks', async () => {
        const { service, window, tool, root } = await setup('off-marks');
        tool.push({ sessionId: 'term-1', cwd: root, title: 'Synced', updatedAt: ago(1000), messages: [] });
        await service.syncChats(window, REF);
        await service.setChatSync(window, REF, false);
        const sessions = (await service.listProjects(window)).find((project) => project.current)?.sessions ?? [];
        assert.equal(sessions.length, 1);
        assert.equal(sessions[0]?.sync, undefined);
    });
});

describe('the sync watcher (#953)', () => {
    it('syncs when the store\'s timestamps move, once per change, and on a poke', async () => {
        let signature = 'a';
        let now = 100_000;
        const runs: string[] = [];
        const watcher = new ChatSyncWatcher({
            targets: () => [{ root: '/p' }],
            enabled: (tool) => Promise.resolve(tool === 'claude'),
            sync: (_target, tool) => {
                runs.push(tool);
                return Promise.resolve();
            },
            signature: () => signature,
            minIntervalMs: 1000,
            now: () => now,
        });
        await watcher.tick();
        assert.deepEqual(runs, ['claude']);
        now += 5000;
        await watcher.tick();
        assert.equal(runs.length, 1, 'nothing moved');
        signature = 'b';
        await watcher.tick();
        assert.equal(runs.length, 2);
        signature = 'c';
        await watcher.tick();
        assert.equal(runs.length, 2, 'not twice within the least interval');
        now += 5000;
        watcher.poke();
        await watcher.tick();
        assert.equal(runs.length, 3);
    });

    it('looks once more when the store moved during a pass, and not for ever when the agent moves it itself', async () => {
        let store = 0;
        let runs = 0;
        let duringPass = (): void => undefined;
        const watcher = new ChatSyncWatcher({
            targets: () => [{ root: '/p' }],
            enabled: (tool) => Promise.resolve(tool === 'claude'),
            sync: () => {
                runs += 1;
                duringPass();
                return Promise.resolve();
            },
            signature: () => String(store),
            minIntervalMs: 0,
            now: () => 1,
        });
        duringPass = () => { store += 1; duringPass = () => undefined; };
        await watcher.tick();
        assert.equal(runs, 1);
        await watcher.tick();
        assert.equal(runs, 2, 'the last message of the tool came after the agent had listed');
        await watcher.tick();
        assert.equal(runs, 2);

        store += 1;
        duringPass = () => { store += 1; };
        for (let look = 0; look < 6; look++) {
            await watcher.tick();
        }
        assert.equal(runs, 4, 'an agent that writes as it lists is asked once more, not at every look');
    });

    it('logs a failing pass once and tries again only when the store moves', async () => {
        let signature = 'a';
        let now = 0;
        const lines: string[] = [];
        let calls = 0;
        const watcher = new ChatSyncWatcher({
            targets: () => [{ root: '/p' }],
            enabled: () => Promise.resolve(true),
            sync: () => {
                calls += 1;
                return Promise.reject(new Error('Claude Code needs you to sign in first.'));
            },
            signature: () => signature,
            minIntervalMs: 0,
            now: () => (now += 10),
            log: (line) => lines.push(line),
        });
        await watcher.tick();
        await watcher.tick();
        assert.equal(calls, 2, 'claude and codex once each');
        signature = 'b';
        await watcher.tick();
        assert.equal(calls, 4);
        assert.equal(lines.length, 2, 'one line per tool, not per try');
    });
});
