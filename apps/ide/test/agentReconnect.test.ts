import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent, methods, type AgentContext } from '@agentclientprotocol/sdk';
import { applySessionEvent, type AgentSessionMessage, type ChatConnectionView } from '../src/shared/agentSession.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { AcpConnection } from '../src/main/agentSessions/acpConnection.ts';
import { AgentCatalog } from '../src/main/agentSessions/agentCatalog.ts';
import { AgentSessionService, type WindowPort } from '../src/main/agentSessions/agentSessionService.ts';
import { SessionStore } from '../src/main/agentSessions/sessionStore.ts';

/**
 * #1096 (epic #1093): a chat shows how its agent is connected, reconnects on
 * its own (with the shared back-off) when the agent stops unexpectedly and
 * resumes the same agent session, gives up after the last attempt, and never
 * reconnects after a stop the person asked for.
 */

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-agent-reconnect-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));

interface World {
    starts: number;
    loads: string[];
    /** Starts after this many refuse to initialize (an agent that cannot come back). */
    refuseFrom: number;
}

function fakeAgent(world: World) {
    let client: AgentContext | null = null;
    return agent({ name: 'fake' })
        .onConnect((connection) => {
            client = connection.client;
        })
        .onRequest(methods.agent.initialize, () => {
            world.starts += 1;
            if (world.starts > world.refuseFrom) {
                throw new Error('The agent cannot start.');
            }
            return { protocolVersion: 1, agentCapabilities: { loadSession: true } } as never;
        })
        .onRequest(methods.agent.session.new, () => ({ sessionId: 'agent-session-1' }))
        .onRequest(methods.agent.session.load, ({ params }) => {
            world.loads.push(params.sessionId);
            return {};
        })
        .onRequest(methods.agent.session.prompt, async ({ params }) => {
            await (client as AgentContext).notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } as never });
            return { stopReason: 'end_turn' };
        });
}

async function setup(name: string, refuseFrom = Infinity) {
    const dir = path.join(base, name);
    const root = path.join(dir, 'project');
    fs.mkdirSync(root, { recursive: true });
    const catalog = new AgentCatalog({ packagesDir: path.join(dir, 'packages'), store: new JsonKeyValueStore(path.join(dir, 'agents.json')), env: { PATH: '' }, platform: process.platform, execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
    const custom = await catalog.saveCustom({ name: 'Fake', command: process.execPath, args: [] });
    const world: World = { starts: 0, loads: [], refuseFrom };
    const connections: AcpConnection[] = [];
    const messages: AgentSessionMessage[] = [];
    const window: WindowPort = { id: 1, send: (message) => messages.push(message), isDestroyed: () => false };
    const service = new AgentSessionService({
        catalog,
        store: new SessionStore(path.join(dir, 'sessions'), { debounceMs: 5 }),
        decisions: new JsonKeyValueStore(path.join(dir, 'decisions.json')),
        rootOf: () => root,
        isTrusted: () => true,
        readText: (file) => fs.promises.readFile(file, 'utf8'),
        writeText: (file, content) => fs.promises.writeFile(file, content),
        openTerminal: () => Promise.reject(new Error('no terminal in tests')),
        connect: (_launch, _cwd, handlers) => {
            const connection = AcpConnection.inProcess(fakeAgent(world), handlers);
            connections.push(connection);
            return connection;
        },
        spawnAllowed: true,
        probeDir: path.join(dir, 'probe'),
        homeDir: os.homedir(),
        terminalEnv: { PATH: process.env['PATH'] ?? '' },
        reconnectPolicy: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 40 },
    });
    /** The agent process "crashes": its connection fails with an exit error, as a real exit does. */
    const crash = (): void => {
        const live = connections.at(-1) as unknown as { fail(error: Error): void };
        live.fail(new Error('The agent exited with code 1.'));
    };
    const states = (sessionId: string): ChatConnectionView['state'][] => messages
        .flatMap((message) => (message.kind === 'event' && message.sessionId === sessionId && message.event.type === 'connection' ? [message.event.connection.state] : []));
    return { service, window, world, messages, crash, states, ref: `acp:${custom.id}` };
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 300; i++) {
        if (check()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${what}.`);
}

describe('Chat connection and reconnection (#1096)', () => {
    it('says connecting then connected, and reconnects to the same session after a crash', async () => {
        const { service, window, world, crash, states, messages, ref } = await setup('reconnects');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello', []);
        assert.deepEqual(states(created.id), ['connecting', 'connected']);
        crash();
        await waitFor(() => states(created.id).at(-1) === 'connected' && world.starts === 2, 'the reconnection');
        assert.deepEqual(states(created.id), ['connecting', 'connected', 'reconnecting', 'connected']);
        // The same agent session was resumed, not a new one.
        assert.deepEqual(world.loads, ['agent-session-1']);
        const state = await service.get(window, created.id);
        assert.equal(state.connection?.state, 'connected');
        assert.ok(state.items.some((item) => item.kind === 'notice' && item.text === 'Reconnected to Fake.'));
        // The renderer's replay of the events gives the same connection.
        let replayed = created;
        for (const message of messages) {
            if (message.kind === 'event' && message.sessionId === created.id) {
                replayed = applySessionEvent(replayed, message.event, message.updatedAt);
            }
        }
        assert.deepEqual(replayed.connection, { state: 'connected' });
        // The next message goes to the reconnected agent.
        await service.prompt(window, created.id, 'again', []);
        assert.equal(world.starts, 2);
        await service.stopAll();
    });

    it('gives up after the last attempt, says why, and Reconnect starts it again', async () => {
        const { service, window, world, crash, states, ref } = await setup('gives-up', 1);
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello', []);
        crash();
        await waitFor(() => states(created.id).at(-1) === 'disconnected', 'the last attempt');
        assert.deepEqual(states(created.id), ['connecting', 'connected', 'reconnecting', 'reconnecting', 'reconnecting', 'disconnected']);
        assert.equal(world.starts, 4);
        const state = await service.get(window, created.id);
        assert.equal(state.connection?.state, 'disconnected');
        assert.match(state.connection?.state === 'disconnected' ? state.connection.reason ?? '' : '', /cannot start|Internal error/);
        assert.ok(state.items.some((item) => item.kind === 'notice' && /did not come back after 3 attempts/.test(item.text)));
        // Reconnect by hand: the agent can start again now.
        world.refuseFrom = Infinity;
        await service.reconnect(window, created.id);
        assert.equal((await service.get(window, created.id)).connection?.state, 'connected');
        await service.stopAll();
    });

    it('never reconnects after a stop that was asked for, and never stores the connection', async () => {
        const { service, window, world, states, ref } = await setup('requested');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello', []);
        service.windowClosed(window.id);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(world.starts, 1);
        assert.ok(!states(created.id).includes('reconnecting'));
        await service.stopAll();
        const file = fs.readdirSync(path.join(base, 'requested', 'sessions'), { recursive: true }).map(String).find((entry) => entry.endsWith(`${created.id}.json`));
        assert.ok(file, 'the chat was written');
        assert.equal('connection' in JSON.parse(fs.readFileSync(path.join(base, 'requested', 'sessions', file), 'utf8')), false);
    });
});
