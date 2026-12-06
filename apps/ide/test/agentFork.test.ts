import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent, methods, RequestError, type AgentContext } from '@agentclientprotocol/sdk';
import { applySessionEvent, type AgentSessionMessage, type AgentSessionState, type TranscriptItem } from '../src/shared/agentSession.ts';
import { applyCursorUpdate, canOfferFork, forkRestoreCheckpoint, forkTargets, forkTitle, parseCursorUpdate, storedForkable, type StoredCursor } from '../src/shared/sessionFork.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { AcpConnection } from '../src/main/agentSessions/acpConnection.ts';
import { AgentCatalog } from '../src/main/agentSessions/agentCatalog.ts';
import { AgentSessionService, type WindowPort } from '../src/main/agentSessions/agentSessionService.ts';
import { SessionStore } from '../src/main/agentSessions/sessionStore.ts';
import { SessionChanges } from '../src/main/checkpoints/sessionChanges.ts';

/**
 * #531 (O28): "Fork from here" on one of the person's messages, end to end
 * through the service with a scripted ACP agent that implements the unstable
 * `session/fork`, either of the whole session or at session cursors.
 */

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-agent-fork-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const AT = '2026-12-05T10:00:00.000Z';

function user(id: string, checkpoint?: string): TranscriptItem {
    return { kind: 'user', id, text: id, at: AT, ...(checkpoint ? { checkpoint } : {}) };
}

function reply(id: string): TranscriptItem {
    return { kind: 'assistant', id: `a-${id}`, text: 'ok' };
}

function end(id: string): TranscriptItem {
    return { kind: 'turn-end', id: `e-${id}`, stopReason: 'end_turn', at: AT };
}

describe('Fork rules (#531)', () => {
    const items: TranscriptItem[] = [user('u1', 'cp1'), reply('1'), end('1'), user('u2', 'cp2'), reply('2'), end('2'), user('u3', 'cp3'), reply('3'), end('3')];
    const cursor = (id: string, itemId: string | null, fork = true, position = 'before', anchorType = 'user_message') => ({ id, anchorType, position, itemId, fork });

    it('offers nothing without fork support and only the latest message for a whole-session fork', () => {
        assert.deepEqual(forkTargets(items, { whole: false, cursors: [cursor('c2', 'u2')] }), []);
        assert.deepEqual(forkTargets(items, { whole: true, cursors: [] }), [{ messageId: 'u3', cursorId: null, endIndex: items.length, restoreCheckpoint: null }]);
        assert.deepEqual(forkTargets([], { whole: true, cursors: [] }), []);
    });

    it('forks an earlier message at the cursor before the next one, restoring that message\'s checkpoint', () => {
        const targets = forkTargets(items, { whole: true, cursors: [cursor('c2', 'u2'), cursor('c3', 'u3', false), cursor('x', 'u3', true, 'after'), cursor('y', 'u3', true, 'before', 'agent_message')] });
        assert.deepEqual(targets, [
            { messageId: 'u1', cursorId: 'c2', endIndex: 3, restoreCheckpoint: 'cp2' },
            { messageId: 'u3', cursorId: null, endIndex: items.length, restoreCheckpoint: null },
        ]);
        assert.equal(forkRestoreCheckpoint(items, 'u1'), 'cp2');
        assert.equal(forkRestoreCheckpoint(items, 'u3'), null);
        assert.equal(forkRestoreCheckpoint(items, 'nope'), null);
    });

    it('shows the action only on listed messages of a chat that is idle and can continue', () => {
        const state = { forkable: ['u3'], status: 'idle' };
        assert.equal(canOfferFork(state, 'u3'), true);
        assert.equal(canOfferFork(state, 'u1'), false);
        assert.equal(canOfferFork({ status: 'idle' }, 'u3'), false, 'unknown support hides it');
        assert.equal(canOfferFork({ ...state, status: 'running' }, 'u3'), false);
        assert.equal(canOfferFork({ ...state, status: 'awaiting' }, 'u3'), false);
        assert.equal(canOfferFork({ ...state, status: 'error' }, 'u3'), true);
        assert.equal(canOfferFork({ ...state, worktree: { removed: true } }, 'u3'), false);
        assert.equal(canOfferFork({ ...state, historyPending: true }, 'u3'), false);
    });

    it('titles the fork and keeps only the latest message forkable once read from disk', () => {
        assert.equal(forkTitle('Fix bug'), 'Fix bug (fork)');
        assert.equal(forkTitle('  '), 'Chat (fork)');
        assert.ok(forkTitle('x'.repeat(500)).length <= 120 && forkTitle('x'.repeat(500)).endsWith('... (fork)'));
        assert.deepEqual(storedForkable(items, ['u1', 'u3']), ['u3']);
        assert.deepEqual(storedForkable(items, ['u1']), []);
        assert.equal(storedForkable(items, undefined), undefined);
    });

    it('parses cursor updates with the RFD\'s patch semantics', () => {
        assert.equal(parseCursorUpdate(null), null);
        assert.equal(parseCursorUpdate({ cursorId: 7 }), null);
        assert.equal(parseCursorUpdate({ cursorId: 'c', anchor: { type: 'user_message' } }), null);
        const first = parseCursorUpdate({ cursorId: 'c', anchor: { type: 'user_message', messageId: 'm1', position: 'before' }, capabilities: { fork: {} } });
        assert.deepEqual(first, { cursorId: 'c', anchor: { type: 'user_message', messageId: 'm1', position: 'before' }, fork: true });
        let cursors: Map<string, StoredCursor> = applyCursorUpdate(new Map(), first!);
        assert.deepEqual(cursors.get('c'), { id: 'c', anchorType: 'user_message', position: 'before', messageId: 'm1', fork: true });
        // Omitted capabilities leave them; the anchor never changes; null clears.
        cursors = applyCursorUpdate(cursors, parseCursorUpdate({ cursorId: 'c', anchor: { type: 'tool_call', position: 'after' } })!);
        assert.deepEqual(cursors.get('c'), { id: 'c', anchorType: 'user_message', position: 'before', messageId: 'm1', fork: true });
        cursors = applyCursorUpdate(cursors, parseCursorUpdate({ cursorId: 'c', capabilities: null })!);
        assert.equal(cursors.get('c')?.fork, false);
        cursors = applyCursorUpdate(cursors, parseCursorUpdate({ cursorId: 'c', capabilities: {} })!);
        assert.equal(cursors.get('c')?.fork, false);
        // A first update without an anchor is dropped.
        assert.equal(applyCursorUpdate(cursors, { cursorId: 'd', fork: true }).has('d'), false);
    });

    it('keeps only the cursors that can be fork points, however many steps the agent announces (#537)', () => {
        let cursors: Map<string, StoredCursor> = new Map();
        for (let index = 0; index < 1000; index += 1) {
            cursors = applyCursorUpdate(cursors, parseCursorUpdate({ cursorId: `t${index}`, anchor: { type: 'tool_call', position: 'after' }, capabilities: { fork: {} } })!);
            cursors = applyCursorUpdate(cursors, parseCursorUpdate({ cursorId: `a${index}`, anchor: { type: 'user_message', messageId: `m${index}`, position: 'after' }, capabilities: { fork: {} } })!);
        }
        cursors = applyCursorUpdate(cursors, parseCursorUpdate({ cursorId: 'b', anchor: { type: 'user_message', messageId: 'm1', position: 'before' }, capabilities: { fork: {} } })!);
        assert.deepEqual([...cursors.keys()], ['b']);
    });
});

// ---- The scripted agent -------------------------------------------------------

type ForkMode = 'none' | 'whole' | 'cursor';

interface Turn {
    readonly messageId: string;
    readonly text: string;
}

/** What the agent keeps on disk, shared by every process of it (as Claude Code's transcripts are). */
interface AgentWorld {
    readonly sessions: Map<string, Turn[]>;
    readonly forks: { sessionId: string; cursorId: string | null; cwd: string }[];
    readonly loads: string[];
    readonly closed: string[];
    readonly prompts: { sessionId: string; text: string }[];
    /** `<session>:<cursor>` -> where the cursor is in that session's turns. */
    readonly cursors: Map<string, number>;
    next: number;
}

function newWorld(): AgentWorld {
    return { sessions: new Map(), forks: [], loads: [], closed: [], prompts: [], cursors: new Map(), next: 0 };
}

/**
 * `put <path> <content>` writes a file, anything else is echoed. In `cursor`
 * mode each prompt gets an agent message id and a cursor before it that can fork.
 */
function fakeAgent(world: AgentWorld, mode: ForkMode) {
    let client: AgentContext | null = null;
    const update = (sessionId: string, value: unknown): Promise<void> => (client as AgentContext).notify(methods.client.session.update, { sessionId, update: value as never });
    // A cursor before each of the person's messages, announced when it is sent and again when the session is loaded.
    const announce = async (sessionId: string, turn: Turn, index: number): Promise<void> => {
        if (mode !== 'cursor') {
            return;
        }
        const cursorId = `cur-${turn.messageId}`;
        world.cursors.set(`${sessionId}:${cursorId}`, index);
        await update(sessionId, { sessionUpdate: 'cursor_update', cursorId, anchor: { type: 'user_message', messageId: turn.messageId, position: 'before' }, capabilities: { fork: {} } });
    };
    return agent({ name: 'fake' })
        .onConnect((connection) => {
            client = connection.client;
        })
        // Raw params: the stable schema of the fake would strip the unstable capability.
        .onRequest(methods.agent.initialize, { parse: (value: unknown) => value as { clientCapabilities?: unknown } }, ({ params }) => {
            const cursorsAsked = (params.clientCapabilities as { session?: { cursors?: unknown } } | undefined)?.session?.cursors;
            assert.ok(cursorsAsked && typeof cursorsAsked === 'object', 'the IDE asks for session cursors');
            return {
                protocolVersion: 1,
                agentCapabilities: { loadSession: true, ...(mode === 'none' ? {} : { sessionCapabilities: { fork: {}, close: {} } }) },
            } as never;
        })
        .onRequest(methods.agent.session.new, () => {
            const sessionId = `s${++world.next}`;
            world.sessions.set(sessionId, []);
            return { sessionId };
        })
        .onRequest(methods.agent.session.load, async ({ params }) => {
            const turns = world.sessions.get(params.sessionId);
            if (!turns) {
                throw RequestError.invalidParams(undefined, 'unknown session');
            }
            world.loads.push(params.sessionId);
            for (const [index, turn] of turns.entries()) {
                await announce(params.sessionId, turn, index);
                await update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: turn.text }, messageId: turn.messageId });
                await update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `echo ${turn.text}` } });
            }
            return {};
        })
        .onRequest('session/fork', { parse: (value: unknown) => value as { sessionId: string; cwd: string; cursorId?: string } }, ({ params }) => {
            const turns = world.sessions.get(params.sessionId);
            if (!turns || mode === 'none') {
                throw RequestError.methodNotFound('session/fork');
            }
            let kept = turns;
            if (params.cursorId) {
                const index = world.cursors.get(`${params.sessionId}:${params.cursorId}`);
                if (mode !== 'cursor' || index === undefined) {
                    throw RequestError.invalidParams(undefined, 'unknown cursor');
                }
                kept = turns.slice(0, index);
            }
            const sessionId = `s${++world.next}`;
            world.sessions.set(sessionId, [...kept]);
            world.forks.push({ sessionId: params.sessionId, cursorId: params.cursorId ?? null, cwd: params.cwd });
            return { sessionId };
        })
        .onRequest(methods.agent.session.close, ({ params }) => {
            world.closed.push(params.sessionId);
            return {};
        })
        .onRequest(methods.agent.session.prompt, async ({ params, client: ctx }) => {
            const first = params.prompt[0];
            const text = first?.type === 'text' ? first.text : '';
            const sid = params.sessionId;
            const turns = world.sessions.get(sid) ?? [];
            const messageId = `m${++world.next}`;
            await announce(sid, { messageId, text }, turns.length);
            turns.push({ messageId, text });
            world.sessions.set(sid, turns);
            world.prompts.push({ sessionId: sid, text });
            const [command, file, content] = text.split(' ');
            if (command === 'put') {
                await ctx.request(methods.client.fs.writeTextFile, { sessionId: sid, path: file ?? '', content: content ?? '' });
            }
            await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `echo ${text}` } });
            return { stopReason: 'end_turn' };
        });
}

function git(cwd: string, ...args: string[]): string {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (!key.startsWith('GIT_')) {
            env[key] = value;
        }
    }
    return execFileSync('git', args, { cwd, env, encoding: 'utf8' });
}

async function setup(name: string, mode: ForkMode) {
    const dir = path.join(base, name);
    const root = path.join(dir, 'project');
    fs.mkdirSync(root, { recursive: true });
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.name', 'Test Person');
    git(root, 'config', 'user.email', 'test@example.invalid');
    git(root, 'config', 'commit.gpgsign', 'false');
    git(root, 'config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(root, 'a.txt'), 'v0');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'initial');
    const catalog = new AgentCatalog({ packagesDir: path.join(dir, 'packages'), store: new JsonKeyValueStore(path.join(dir, 'agents.json')), env: { PATH: '' }, platform: process.platform, execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
    const custom = await catalog.saveCustom({ name: 'Fake', command: process.execPath, args: [] });
    const world = newWorld();
    const messages: AgentSessionMessage[] = [];
    const window: WindowPort = { id: 1, send: (message) => messages.push(message), isDestroyed: () => false };
    const changes = new SessionChanges({ storageDir: path.join(dir, 'checkpoints'), bases: new JsonKeyValueStore(path.join(dir, 'review.json')) });
    const connectCwds: string[] = [];
    // A second service over the same folders is the IDE started again.
    const makeService = (): AgentSessionService => new AgentSessionService({
        catalog,
        store: new SessionStore(path.join(dir, 'sessions'), { debounceMs: 5 }),
        decisions: new JsonKeyValueStore(path.join(dir, 'decisions.json')),
        rootOf: () => root,
        isTrusted: () => true,
        readText: (file) => fs.promises.readFile(file, 'utf8'),
        writeText: (file, content) => fs.promises.writeFile(file, content),
        openTerminal: () => Promise.reject(new Error('no terminal in tests')),
        connect: (_launch, cwd, handlers) => {
            connectCwds.push(cwd);
            return AcpConnection.inProcess(fakeAgent(world, mode), handlers);
        },
        review: changes,
        beforePrompt: (sessionId, workspaceRoot) => changes.beforePrompt(sessionId, workspaceRoot),
        afterTurn: (sessionId, workspaceRoot) => changes.afterTurn(sessionId, workspaceRoot),
        worktreeStorageDir: path.join(dir, 'userData', 'worktrees'),
        spawnAllowed: true,
        probeDir: path.join(dir, 'probe'),
        homeDir: os.homedir(),
        terminalEnv: { PATH: process.env['PATH'] ?? '' },
        cancelGraceMs: 2000,
    });
    const service = makeService();
    const dispose = async (): Promise<void> => {
        await service.stopAll();
        await changes.dispose();
    };
    return { root, service, makeService, window, world, messages, connectCwds, dispose, ref: `acp:${custom.id}` };
}

function users(state: AgentSessionState): Extract<TranscriptItem, { kind: 'user' }>[] {
    return state.items.filter((item): item is Extract<TranscriptItem, { kind: 'user' }> => item.kind === 'user');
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

describe('Fork from here with a scripted ACP agent (#531)', () => {
    it('hides the action for an agent without session/fork and refuses a fork', async () => {
        const { service, window, ref, dispose } = await setup('none', 'none');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello', []);
        const state = await service.get(window, created.id);
        assert.deepEqual(state.forkable, []);
        await assert.rejects(service.fork(window, created.id, users(state)[0]!.id), /cannot fork chats/);
        await dispose();
    });

    it('forks the whole session from the latest message only, into a new chat that continues the forked agent session', async () => {
        const { root, service, window, ref, world, messages, connectCwds, dispose } = await setup('whole', 'whole');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'first', []);
        await service.prompt(window, created.id, 'second', []);
        const source = await service.get(window, created.id);
        const [first, second] = users(source);
        assert.deepEqual(source.forkable, [second!.id], 'only the latest message: the agent forks whole sessions');
        // The renderer sees the same list through the events.
        let replayed = created;
        for (const message of messages) {
            if (message.kind === 'event' && message.sessionId === created.id) {
                replayed = applySessionEvent(replayed, message.event, message.updatedAt);
            }
        }
        assert.deepEqual(replayed.forkable, [second!.id]);
        await assert.rejects(service.fork(window, created.id, first!.id), /cannot fork this chat from that message/);
        await assert.rejects(service.fork(window, created.id, 42), /Invalid message/);

        const fork = await service.fork(window, created.id, second!.id);
        assert.equal(fork.title, `${source.title} (fork)`);
        assert.deepEqual(fork.forkedFrom, { sessionId: created.id, title: source.title });
        assert.equal(fork.workspaceRoot, root);
        assert.deepEqual(fork.items.map((item) => item.id), source.items.map((item) => item.id), 'the whole history is copied');
        assert.deepEqual(world.forks, [{ sessionId: source.agentSessionId, cursorId: null, cwd: root }]);
        assert.ok(fork.agentSessionId && fork.agentSessionId !== source.agentSessionId);
        assert.deepEqual(world.closed, [fork.agentSessionId], 'the source agent lets go of the fork');
        // The fork reopens its session in its own process, without repeating the replay.
        await waitFor(() => world.loads.includes(fork.agentSessionId!), 'the fork to load its session');
        assert.equal(connectCwds.length, 2);
        await service.prompt(window, fork.id, 'third', []);
        assert.equal(world.prompts.at(-1)?.sessionId, fork.agentSessionId);
        assert.deepEqual(world.sessions.get(fork.agentSessionId!)?.map((turn) => turn.text), ['first', 'second', 'third']);
        assert.deepEqual(world.sessions.get(source.agentSessionId!)?.map((turn) => turn.text), ['first', 'second'], 'the first attempt is untouched');
        const continued = await service.get(window, fork.id);
        assert.equal(users(continued).length, 3);
        assert.equal(continued.items.filter((item) => item.kind === 'assistant').length, 3, 'the load replay was not added again');
        // Both chats are listed in the project.
        const projects = await service.listProjects(window);
        assert.deepEqual(new Set(projects[0]?.sessions.map((session) => session.id)), new Set([created.id, fork.id]));
        await dispose();
    });

    it('forks an earlier message at the agent\'s cursor and restores its files only after consent', async () => {
        const { root, service, window, ref, world, dispose } = await setup('cursor', 'cursor');
        const file = path.join(root, 'a.txt');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, `put ${file} v1`, []);
        await service.prompt(window, created.id, `put ${file} v2`, []);
        await service.prompt(window, created.id, 'third', []);
        const source = await service.get(window, created.id);
        const [first, second, third] = users(source);
        assert.deepEqual(source.forkable, [first!.id, second!.id, third!.id]);
        assert.equal(fs.readFileSync(file, 'utf8'), 'v2');

        // The files go back to after the first turn: refused until the person confirmed it.
        await assert.rejects(service.fork(window, created.id, first!.id), /confirm it first/);
        assert.equal(world.forks.length, 0);
        const fork = await service.fork(window, created.id, first!.id, { restore: true });
        assert.equal(fs.readFileSync(file, 'utf8'), 'v1');
        const cut = source.items.findIndex((item) => item.id === second!.id);
        assert.deepEqual(fork.items.map((item) => item.id), source.items.slice(0, cut).map((item) => item.id));
        assert.equal(world.forks[0]?.cursorId?.startsWith('cur-'), true);
        assert.deepEqual(world.sessions.get(fork.agentSessionId!)?.map((turn) => turn.text), [`put ${file} v1`]);
        // The copied message keeps its checkpoint: both chats work in the project.
        assert.equal(users(fork)[0]?.checkpoint, first!.checkpoint);

        // The fork reloads its session in its own process and goes on; its own cursors make its messages forkable too.
        await waitFor(() => world.loads.includes(fork.agentSessionId!), 'the fork to load its session');
        await service.prompt(window, fork.id, 'again', []);
        const continued = await service.get(window, fork.id);
        assert.deepEqual(continued.forkable, users(continued).map((item) => item.id));
        assert.equal(continued.forkedFrom?.sessionId, created.id);
        await dispose();
    });

    it('after a restart offers the latest message, then the earlier ones once the agent replayed its cursors', async () => {
        const { service, makeService, window, ref, world, dispose } = await setup('restart', 'cursor');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'first', []);
        await service.prompt(window, created.id, 'second', []);
        await service.stopAll();
        const again = makeService();
        const reopened = await again.get(window, created.id);
        const [first, second] = users(reopened);
        assert.deepEqual(reopened.forkable, [second!.id], 'cursors died with the agent; the latest message stays forkable');
        // Forking starts the agent, whose session/load replays the messages with their cursors.
        const fork = await again.fork(window, created.id, first!.id, { restore: true });
        assert.equal(world.forks.at(-1)?.cursorId, `cur-${world.sessions.get(reopened.agentSessionId!)?.[1]?.messageId}`);
        assert.deepEqual(users(fork).map((item) => item.text), ['first']);
        assert.deepEqual((await again.get(window, created.id)).forkable, [first!.id, second!.id]);
        await again.stopAll();
        await dispose();
    });

    it('forks into a new worktree without touching the project\'s files', async () => {
        const { root, service, window, ref, world, dispose } = await setup('worktree', 'cursor');
        const file = path.join(root, 'a.txt');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, `put ${file} v1`, []);
        await service.prompt(window, created.id, `put ${file} v2`, []);
        const [first] = users(await service.get(window, created.id));
        const fork = await service.fork(window, created.id, first!.id, { worktree: true });
        assert.ok(fork.worktree && fs.existsSync(fork.worktree.cwd));
        assert.equal(fs.readFileSync(file, 'utf8'), 'v2', 'no restore without the project folder');
        assert.equal(world.forks[0]?.cwd, fork.worktree.cwd);
        assert.equal(users(fork)[0]?.checkpoint, undefined, 'checkpoints of the project do not apply to the worktree');
        await dispose();
    });

    it('refuses to fork while the agent works', async () => {
        const { service, window, ref, dispose } = await setup('busy', 'whole');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'first', []);
        const [first] = users(await service.get(window, created.id));
        const turn = service.prompt(window, created.id, 'second', []);
        await assert.rejects(service.fork(window, created.id, first!.id), /still working/);
        await turn;
        await dispose();
    });
});
