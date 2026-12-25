import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent, methods, type AgentContext } from '@agentclientprotocol/sdk';
import type { AgentSessionState } from '../src/shared/agentSession.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { AcpConnection } from '../src/main/agentSessions/acpConnection.ts';
import { AgentCatalog } from '../src/main/agentSessions/agentCatalog.ts';
import { AgentSessionService, type WindowPort } from '../src/main/agentSessions/agentSessionService.ts';
import { SessionStore } from '../src/main/agentSessions/sessionStore.ts';

/** What happens to a chat that is deleted, stopped or left while its agent starts or works. */

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-chat-lifecycle-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

interface Gate {
    readonly opened: Promise<void>;
    open(): void;
}

function gate(): Gate {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { opened, open };
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 300; i++) {
        if (check()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`timed out waiting for ${what}`);
}

/** An agent whose session/new waits for `start` and whose turns wait for a cancel. */
async function setup(name: string, start: Gate) {
    const root = path.join(base, name, 'project');
    fs.mkdirSync(root, { recursive: true });
    const catalog = new AgentCatalog({ packagesDir: path.join(base, name, 'packages'), store: new JsonKeyValueStore(path.join(base, name, 'agents.json')), env: { PATH: '' }, platform: process.platform, execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
    const custom = await catalog.saveCustom({ name: 'Slow', command: process.execPath, args: [] });
    const log = { sessions: 0, prompts: 0, cancelled: 0 };
    const connections: AcpConnection[] = [];
    let folder: string = root;
    const window: WindowPort = { id: 1, send: () => undefined, isDestroyed: () => false };
    const store = new SessionStore(path.join(base, name, 'sessions'), { debounceMs: 5 });
    const service = new AgentSessionService({
        catalog,
        store,
        decisions: new JsonKeyValueStore(path.join(base, name, 'decisions.json')),
        rootOf: () => folder,
        isTrusted: () => true,
        readText: (file) => fs.promises.readFile(file, 'utf8'),
        writeText: (file, content) => fs.promises.writeFile(file, content),
        openTerminal: () => Promise.reject(new Error('no terminal in tests')),
        connect: (_launch, _cwd, handlers) => {
            let client: AgentContext | null = null;
            let ended = gate();
            const app = agent({ name: 'slow' })
                .onConnect((connection) => {
                    client = connection.client;
                })
                .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {} }) as never)
                .onRequest(methods.agent.session.new, async () => {
                    log.sessions++;
                    await start.opened;
                    return { sessionId: `agent-${log.sessions}` } as never;
                })
                .onNotification(methods.agent.session.cancel, () => {
                    log.cancelled++;
                    ended.open();
                })
                .onRequest(methods.agent.session.prompt, async ({ params }) => {
                    log.prompts++;
                    ended = gate();
                    await client?.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working' } } });
                    await ended.opened;
                    return { stopReason: 'cancelled' };
                });
            const connection = AcpConnection.inProcess(app, handlers);
            connections.push(connection);
            return connection;
        },
        spawnAllowed: true,
        probeDir: path.join(base, name, 'probe'),
        homeDir: os.homedir(),
        terminalEnv: { PATH: process.env['PATH'] ?? '' },
        cancelGraceMs: 2000,
    });
    return { root, service, store, window, log, connections, ref: `acp:${custom.id}`, openFolder: (next: string) => { folder = next; } };
}

function turnEnds(state: AgentSessionState): string[] {
    return state.items.flatMap((item) => (item.kind === 'turn-end' ? [item.stopReason] : []));
}

describe('a chat that goes away while its agent works', () => {
    it('stays deleted when it is deleted in the middle of a turn', async () => {
        const start = gate();
        start.open();
        const { service, store, window, log, root, ref } = await setup('delete-in-turn', start);
        const chat = await service.create(window, ref);
        const turn = service.prompt(window, chat.id, 'work', []);
        await waitFor(() => log.prompts === 1, 'the turn to start');
        await service.remove(window, chat.id);
        await turn;
        await store.flush();
        assert.equal(await store.load(root, chat.id), null);
        assert.deepEqual((await service.listProjects(window))[0]?.sessions, []);
        await service.stopAll();
    });

    for (const [what, leave] of [
        ['the chat is deleted', (s: Awaited<ReturnType<typeof setup>>, id: string) => s.service.remove(s.window, id)],
        ['the window closes', (s: Awaited<ReturnType<typeof setup>>) => s.service.windowClosed(s.window.id)],
        ['the window opens another folder', (s: Awaited<ReturnType<typeof setup>>) => {
            s.openFolder(path.join(base, 'elsewhere'));
            s.service.folderChanged(s.window.id, path.join(base, 'elsewhere'));
        }],
        ['the app quits', (s: Awaited<ReturnType<typeof setup>>) => s.service.stopAll()],
    ] as const) {
        it(`stops an agent that is still starting when ${what}`, async () => {
            const start = gate();
            const s = await setup(`leave-${what.replace(/\W+/g, '-')}`, start);
            const chat = await s.service.create(s.window, s.ref);
            await waitFor(() => s.log.sessions === 1, 'the agent to be starting');
            await leave(s, chat.id);
            start.open();
            await waitFor(() => s.connections.every((connection) => connection.isClosed), 'the agent to stop');
            await s.service.stopAll();
        });
    }
});

describe('Stop while the agent is still starting', () => {
    it('ends the turn without sending the message to the agent', async () => {
        const start = gate();
        const { service, window, log, ref } = await setup('stop-while-starting', start);
        const chat = await service.create(window, ref);
        const turn = service.prompt(window, chat.id, 'delete everything', []);
        await waitFor(() => log.sessions === 1, 'the agent to be starting');
        await waitFor(() => service.voiceChats().some((candidate) => candidate.busy), 'the turn');
        await service.cancel(window, chat.id);
        start.open();
        await Promise.race([turn, new Promise((resolve) => setTimeout(resolve, 1000))]);
        assert.equal(log.prompts, 0);
        assert.deepEqual(turnEnds(await service.get(window, chat.id)), ['cancelled']);
        await service.stopAll();
    });
});
