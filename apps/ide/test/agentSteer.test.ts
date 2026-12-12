import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent, methods, type AgentContext } from '@agentclientprotocol/sdk';
import { applySessionEvent, startsTurn, type AgentSessionMessage, type SideQuestionEvent, type TranscriptItem } from '../src/shared/agentSession.ts';
import { forkTargets } from '../src/shared/sessionFork.ts';
import { lastUserIndex } from '../src/renderer/agentFirst/chatModel.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { AcpConnection } from '../src/main/agentSessions/acpConnection.ts';
import { AgentCatalog } from '../src/main/agentSessions/agentCatalog.ts';
import { AgentSessionService, supportsSteering, type WindowPort } from '../src/main/agentSessions/agentSessionService.ts';
import { SessionStore } from '../src/main/agentSessions/sessionStore.ts';

/**
 * #943 (M2) "Send now" (steering into the running turn, or interrupt and
 * send) and #592 (D8) read-only side questions in a fork of the session,
 * end to end through the service with a scripted in-process ACP agent.
 */

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-agent-steer-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));

interface World {
    readonly steering: boolean;
    readonly steers: { sessionId: string; text: string }[];
    readonly prompts: { sessionId: string; text: string }[];
    readonly modes: { sessionId: string; modeId: string }[];
    readonly cancels: string[];
    readonly closed: string[];
    readonly forks: string[];
    readonly permissionAnswers: unknown[];
    /** Ends the main turn that is waiting. */
    release: (() => void) | null;
    next: number;
}

function fakeAgent(world: World) {
    let client: AgentContext | null = null;
    const update = (sessionId: string, value: unknown): Promise<void> => (client as AgentContext).notify(methods.client.session.update, { sessionId, update: value as never });
    const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'acceptEdits', name: 'Accept edits' }, { id: 'plan', name: 'Plan mode' }] };
    const forks = new Set<string>();
    return agent({ name: 'fake' })
        .onConnect((connection) => {
            client = connection.client;
        })
        .onRequest(methods.agent.initialize, () => ({
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, close: {} } },
            ...(world.steering ? { _meta: { steering: { supported: true } } } : {}),
        }) as never)
        .onRequest(methods.agent.session.new, () => ({ sessionId: `s${++world.next}`, modes }))
        .onRequest('session/fork', { parse: (value: unknown) => value as { sessionId: string } }, async ({ params }) => {
            const sessionId = `fork${++world.next}`;
            forks.add(sessionId);
            world.forks.push(params.sessionId);
            // A fork announces itself before the client knows its id: it must not reach the chat.
            await update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'fork-only', description: 'x' }] });
            return { sessionId, modes };
        })
        .onRequest(methods.agent.session.setMode, ({ params }) => {
            world.modes.push({ sessionId: params.sessionId, modeId: params.modeId });
            return {};
        })
        .onRequest(methods.agent.session.close, ({ params }) => {
            world.closed.push(params.sessionId);
            return {};
        })
        .onNotification(methods.agent.session.cancel, ({ params }) => {
            world.cancels.push(params.sessionId);
            world.release?.();
        })
        .onRequest('_session/steering', { parse: (value: unknown) => value as { sessionId: string; prompt: { type: string; text?: string }[]; _meta?: unknown } }, ({ params }) => {
            assert.deepEqual(params._meta, { steering: { idleBehavior: 'promptRequired' } });
            if (!world.release) {
                return { outcome: 'promptRequired', reason: 'noRunningTurn' };
            }
            world.steers.push({ sessionId: params.sessionId, text: params.prompt[0]?.text ?? '' });
            return { outcome: 'injected' };
        })
        .onRequest(methods.agent.session.prompt, async ({ params, client: ctx }) => {
            const first = params.prompt[0];
            const text = first?.type === 'text' ? first.text : '';
            const sid = params.sessionId;
            world.prompts.push({ sessionId: sid, text });
            if (forks.has(sid)) {
                // The side question: reads, tries to write (refused), answers.
                await update(sid, { sessionUpdate: 'tool_call', toolCallId: 'r1', title: 'Read src/hot.ts', kind: 'read', status: 'completed' });
                const answer = await ctx.request(methods.client.session.requestPermission, {
                    sessionId: sid,
                    toolCall: { toolCallId: 'w1', title: 'Edit src/hot.ts', kind: 'edit' },
                    options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'never', name: 'Never', kind: 'reject_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
                });
                world.permissionAnswers.push(answer.outcome);
                await assert.rejects(ctx.request(methods.client.fs.writeTextFile, { sessionId: sid, path: 'x.txt', content: 'x' }), /read-only/);
                await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The hotspot is ' } });
                await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '`route()`.' } });
                return { stopReason: 'end_turn' };
            }
            if (text.startsWith('long')) {
                await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working on it...' } });
                const cancelled = await new Promise<boolean>((resolve) => {
                    world.release = () => resolve(world.cancels.includes(sid));
                });
                world.release = null;
                return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
            }
            await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `echo ${text}` } });
            return { stopReason: 'end_turn' };
        });
}

async function setup(name: string, steering: boolean) {
    const dir = path.join(base, name);
    const root = path.join(dir, 'project');
    fs.mkdirSync(root, { recursive: true });
    const catalog = new AgentCatalog({ packagesDir: path.join(dir, 'packages'), store: new JsonKeyValueStore(path.join(dir, 'agents.json')), env: { PATH: '' }, platform: process.platform, execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
    const custom = await catalog.saveCustom({ name: 'Fake', command: process.execPath, args: [] });
    const world: World = { steering, steers: [], prompts: [], modes: [], cancels: [], closed: [], forks: [], permissionAnswers: [], release: null, next: 0 };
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
        connect: (_launch, _cwd, handlers) => AcpConnection.inProcess(fakeAgent(world), handlers),
        spawnAllowed: true,
        probeDir: path.join(dir, 'probe'),
        homeDir: os.homedir(),
        terminalEnv: { PATH: process.env['PATH'] ?? '' },
        cancelGraceMs: 2000,
    });
    return { service, window, world, messages, ref: `acp:${custom.id}`, dispose: () => service.stopAll() };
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

function users(items: readonly TranscriptItem[]): Extract<TranscriptItem, { kind: 'user' }>[] {
    return items.filter((item): item is Extract<TranscriptItem, { kind: 'user' }> => item.kind === 'user');
}

describe('Send now (#943)', () => {
    it('reads the steering capability from initialize\'s _meta', () => {
        assert.equal(supportsSteering({ protocolVersion: 1, _meta: { steering: { supported: true } } } as never), true);
        assert.equal(supportsSteering({ protocolVersion: 1, _meta: { steering: {} } } as never), false);
        assert.equal(supportsSteering({ protocolVersion: 1 } as never), false);
    });

    it('steers a message into the running turn, marks it in the transcript and keeps the turn whole', async () => {
        const { service, window, world, ref, dispose } = await setup('steer', true);
        const created = await service.create(window, ref);
        const running = service.prompt(window, created.id, 'long task', []);
        await waitFor(() => world.release !== null, 'the long turn');
        const state = await service.get(window, created.id);
        assert.equal(state.steering, true);
        assert.equal(state.sideQuestions, true);
        assert.equal(await service.steer(window, created.id, 'also add tests', []), 'injected');
        assert.deepEqual(world.steers, [{ sessionId: 's1', text: 'also add tests' }]);
        world.release?.();
        await running;
        const done = await service.get(window, created.id);
        const [first, steered] = users(done.items);
        assert.equal(steered?.text, 'also add tests');
        assert.equal(steered?.steered, true);
        assert.equal(first?.steered, undefined);
        // One turn: the steered message is inside it, not the start of another.
        assert.equal(done.items.filter((item) => item.kind === 'turn-end').length, 1);
        assert.equal(startsTurn(steered), false);
        assert.equal(lastUserIndex(done.items), done.items.indexOf(first!));
        assert.deepEqual(forkTargets(done.items, { whole: true, cursors: [] }).map((target) => target.messageId), [first!.id]);
        // Nothing running: the renderer sends it itself.
        assert.equal(await service.steer(window, created.id, 'later', []), 'idle');
        await assert.rejects(service.steer(window, created.id, '', []), /A message needs text/);
        await dispose();
    });

    it('answers unsupported without steering, and a Send now cancel marks the turn interrupted', async () => {
        const { service, window, world, ref, dispose } = await setup('interrupt', false);
        const created = await service.create(window, ref);
        const running = service.prompt(window, created.id, 'long task', []);
        await waitFor(() => world.release !== null, 'the long turn');
        assert.equal((await service.get(window, created.id)).steering, false);
        assert.equal(await service.steer(window, created.id, 'stop and do this', []), 'unsupported');
        await service.cancel(window, created.id, { sendNow: true });
        await running;
        const end = (await service.get(window, created.id)).items.at(-1);
        assert.equal(end?.kind, 'turn-end');
        assert.equal(end?.kind === 'turn-end' && end.stopReason, 'cancelled');
        assert.equal(end?.kind === 'turn-end' && end.interrupted, true);
        // A plain Stop is not marked.
        const second = service.prompt(window, created.id, 'long again', []);
        await waitFor(() => world.release !== null, 'the second long turn');
        await service.cancel(window, created.id);
        await second;
        const plain = (await service.get(window, created.id)).items.at(-1);
        assert.equal(plain?.kind === 'turn-end' && plain.interrupted, undefined);
        await dispose();
    });
});

describe('Side questions (#592)', () => {
    it('forks the running session, asks it read-only, refuses its writes, streams the answer aside and closes the fork', async () => {
        const { service, window, world, messages, ref, dispose } = await setup('side', true);
        const created = await service.create(window, ref);
        const running = service.prompt(window, created.id, 'long task', []);
        await waitFor(() => world.release !== null, 'the long turn');
        const before = await service.get(window, created.id);
        const { sideId } = await service.askSide(window, created.id, 'Which function is the hotspot?');
        const sideEvents = (): SideQuestionEvent[] => messages.flatMap((message) => (message.kind === 'side' && message.sideId === sideId ? [message.event] : []));
        await waitFor(() => sideEvents().some((event) => event.type === 'end'), 'the side answer');
        const events = sideEvents();
        assert.deepEqual(events.filter((event) => event.type === 'text').map((event) => event.type === 'text' && event.text).join(''), 'The hotspot is `route()`.');
        assert.ok(events.some((event) => event.type === 'activity' && event.text === 'Read src/hot.ts'));
        assert.ok(events.some((event) => event.type === 'refused' && event.title === 'Edit src/hot.ts'));
        assert.deepEqual(events.at(-1), { type: 'end', stopReason: 'end_turn' });
        // Forked from the chat's own session, switched to plan mode, told to change nothing, refused once (never "always").
        assert.deepEqual(world.forks, ['s1']);
        const fork = world.prompts.find((prompt) => prompt.sessionId.startsWith('fork'));
        assert.ok(fork);
        assert.deepEqual(world.modes, [{ sessionId: fork.sessionId, modeId: 'plan' }]);
        assert.match(fork.text, /Do not edit[\s\S]*Side question: Which function is the hotspot\?/);
        assert.deepEqual(world.permissionAnswers, [{ outcome: 'selected', optionId: 'no' }]);
        await waitFor(() => world.closed.includes(fork.sessionId), 'the fork closed');
        // The main turn went on untouched: no cancel, nothing of the side in its transcript or its commands.
        assert.deepEqual(world.cancels, []);
        const during = await service.get(window, created.id);
        assert.equal(during.status, 'running');
        assert.ok(!JSON.stringify(during.items).includes('hotspot'));
        assert.deepEqual(during.commands, before.commands);
        assert.equal(messages.some((message) => message.kind === 'event' && message.event.type === 'permission'), false);
        world.release?.();
        await running;
        // The renderer's copy of the chat, from the events alone, has no trace of it either.
        let replayed = created;
        for (const message of messages) {
            if (message.kind === 'event' && message.sessionId === created.id) {
                replayed = applySessionEvent(replayed, message.event, message.updatedAt);
            }
        }
        assert.ok(!JSON.stringify(replayed.items).includes('hotspot'));
        await assert.rejects(service.askSide(window, created.id, '  '), /needs text/);
        await dispose();
    });

    it('stops a side question that is still answering', async () => {
        const { service, window, world, ref, messages, dispose } = await setup('side-stop', false);
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'hello', []);
        const { sideId } = await service.askSide(window, created.id, 'long question');
        await service.closeSide(window, created.id, sideId);
        await waitFor(() => messages.some((message) => message.kind === 'side' && message.event.type === 'end'), 'the end');
        assert.equal(world.cancels.length > 0 || world.prompts.some((prompt) => prompt.sessionId.startsWith('fork')), true);
        await service.closeSide(window, created.id, sideId);
        await dispose();
    });
});
