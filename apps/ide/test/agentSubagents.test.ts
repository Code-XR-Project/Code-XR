import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent, methods, type AgentContext } from '@agentclientprotocol/sdk';
import { applySessionEvent, emptySession, MAX_COMPACTION_SUMMARY, MAX_SUBAGENTS, type AgentSessionMessage, type AgentSessionState, type SessionEvent, type TranscriptItem } from '../src/shared/agentSession.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { AcpConnection } from '../src/main/agentSessions/acpConnection.ts';
import { compactionEvent, mapSessionUpdate, subagentEvent } from '../src/main/agentSessions/acpMapping.ts';
import { AgentCatalog } from '../src/main/agentSessions/agentCatalog.ts';
import { AgentSessionService, type WindowPort } from '../src/main/agentSessions/agentSessionService.ts';
import { SessionStore } from '../src/main/agentSessions/sessionStore.ts';
import { activeSubagents, subagentStateKey, subagentTone } from '../src/renderer/agentFirst/subagentsModel.ts';
import { compactionKey, contextWarning } from '../src/renderer/agentFirst/contextModel.ts';
import { en } from '../src/shared/i18n/messages.en.ts';
import { es } from '../src/shared/i18n/messages.es.ts';

/**
 * #587 (subagents) and #588 (context compaction, low-context warning): the
 * ACP mapping, the reducer, the chat's wording, and the service end to end
 * with a scripted agent that delegates to a child session.
 */

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-agent-subagents-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const AT = '2026-12-06T10:00:00.000Z';
const ctx = { newId: () => 'n1' };

function fresh(): AgentSessionState {
    return emptySession({ id: 's1', title: 'New chat', agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/p', createdAt: AT, updatedAt: AT });
}

function reduce(events: readonly SessionEvent[], state: AgentSessionState = fresh()): AgentSessionState {
    return events.reduce((current, event) => applySessionEvent(current, event), state);
}

describe('Subagents: ACP mapping and reducer (#587)', () => {
    it('maps subagent_update with ACP patch semantics and per-child cancel', () => {
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'subagent_update', sessionId: 'child-1', title: '  Explore\n tests ', state: { state: 'running' }, capabilities: { cancel: {} } }, ctx), [
            { type: 'subagent', sessionId: 'child-1', title: 'Explore tests', state: { state: 'running' }, canCancel: true },
        ]);
        // Omitted fields stay omitted (unchanged); null clears; no cancel object means no Stop.
        assert.deepEqual(subagentEvent({ sessionId: 'c', title: null, state: null, capabilities: null }), { type: 'subagent', sessionId: 'c', title: null, state: null, canCancel: false });
        assert.deepEqual(subagentEvent({ sessionId: 'c', capabilities: {} }), { type: 'subagent', sessionId: 'c', canCancel: false });
        assert.deepEqual(subagentEvent({ sessionId: 'c', capabilities: { cancel: null } }), { type: 'subagent', sessionId: 'c', canCancel: false });
        assert.deepEqual(subagentEvent({ sessionId: 'c' }), { type: 'subagent', sessionId: 'c' });
        // Idle keeps its stop reason; an unrecognised state is unknown; a reason on another state is dropped.
        assert.deepEqual(subagentEvent({ sessionId: 'c', state: { state: 'idle', stopReason: 'error', error: { code: 1, message: 'x' } } })?.state, { state: 'idle', stopReason: 'error' });
        assert.deepEqual(subagentEvent({ sessionId: 'c', state: { state: 'sleeping' } })?.state, { state: 'unknown' });
        assert.deepEqual(subagentEvent({ sessionId: 'c', state: { state: 'running', stopReason: 'end_turn' } })?.state, { state: 'running' });
        // Malformed shapes are ignored, never thrown on.
        assert.equal(subagentEvent(null), null);
        assert.equal(subagentEvent({ sessionId: 7 }), null);
        assert.equal(subagentEvent({ sessionId: '' }), null);
        assert.deepEqual(subagentEvent({ sessionId: 'c', title: 42, state: 'running' }), { type: 'subagent', sessionId: 'c' });
        assert.equal(subagentEvent({ sessionId: 'c', title: 'x'.repeat(500) })?.title?.length, 200);
    });

    it('keeps one row per child and patches it in place', () => {
        let state = reduce([
            { type: 'subagent', sessionId: 'c1', title: 'Explore', description: 'Reads the tests', state: { state: 'running' }, canCancel: true },
            { type: 'subagent', sessionId: 'c2', state: { state: 'requires_action' } },
        ]);
        assert.deepEqual(state.subagents, [
            { sessionId: 'c1', title: 'Explore', description: 'Reads the tests', state: 'running', canCancel: true },
            { sessionId: 'c2', state: 'requires_action', canCancel: false },
        ]);
        assert.equal(state.items.length, 0, 'subagents never enter the transcript');
        state = reduce([{ type: 'subagent', sessionId: 'c1', state: { state: 'idle', stopReason: 'end_turn' } }], state);
        assert.deepEqual(state.subagents?.[0], { sessionId: 'c1', title: 'Explore', description: 'Reads the tests', state: 'idle', stopReason: 'end_turn', canCancel: true });
        state = reduce([{ type: 'subagent', sessionId: 'c1', title: null, state: null, canCancel: false }], state);
        assert.deepEqual(state.subagents?.[0], { sessionId: 'c1', description: 'Reads the tests', canCancel: false });
        state = reduce([{ type: 'subagent', sessionId: 'c1', state: { state: 'running', stopReason: 'error' } }], state);
        assert.deepEqual(state.subagents?.[0], { sessionId: 'c1', description: 'Reads the tests', state: 'running', canCancel: false });
        const reset = reduce([{ type: 'subagents-reset' }], state);
        assert.equal(reset.subagents, undefined);
        assert.equal(reduce([{ type: 'subagents-reset' }], reset), reset, 'nothing to reset changes nothing');
    });

    it('lists at most MAX_SUBAGENTS children', () => {
        const events: SessionEvent[] = Array.from({ length: MAX_SUBAGENTS + 5 }, (_, index) => ({ type: 'subagent', sessionId: `c${index}` }));
        const state = reduce(events);
        assert.equal(state.subagents?.length, MAX_SUBAGENTS);
        // A known child is still patched at the cap.
        assert.equal(reduce([{ type: 'subagent', sessionId: 'c0', title: 'First' }], state).subagents?.[0]?.title, 'First');
    });

    it('says each state in words, in English and Spanish', () => {
        assert.equal(subagentStateKey({ state: 'running' }), 'chat.subagent.running');
        assert.equal(subagentStateKey({ state: 'requires_action' }), 'chat.subagent.requiresAction');
        assert.equal(subagentStateKey({ state: 'idle' }), 'chat.subagent.idle');
        assert.equal(subagentStateKey({ state: 'idle', stopReason: 'end_turn' }), 'chat.subagent.idleDone');
        assert.equal(subagentStateKey({ state: 'idle', stopReason: 'error' }), 'chat.subagent.failed');
        assert.equal(subagentStateKey({ state: 'idle', stopReason: 'a_new_reason' }), 'chat.subagent.idle');
        assert.equal(subagentStateKey({ state: 'unknown' }), 'chat.subagent.unknown');
        assert.equal(subagentStateKey({}), 'chat.subagent.unset');
        assert.equal(subagentTone({ state: 'requires_action' }), 'attention');
        assert.equal(subagentTone({ state: 'idle', stopReason: 'error' }), 'failed');
        assert.equal(activeSubagents([{ sessionId: 'a', state: 'running', canCancel: false }, { sessionId: 'b', state: 'idle', canCancel: false }, { sessionId: 'c', state: 'requires_action', canCancel: false }]), 2);
        for (const key of ['chat.subagent.running', 'chat.subagent.requiresAction', 'chat.subagent.failed', 'chat.subagent.stop', 'chat.subagents'] as const) {
            assert.ok(en[key] && es[key] && en[key] !== es[key], key);
        }
    });
});

describe('Context compaction and the low-context warning (#588)', () => {
    it('maps compaction_update and summary chunks', () => {
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'compaction_update', compactionId: 'k1', status: 'in_progress' }, ctx), [{ type: 'compaction', id: 'k1', status: 'in_progress' }]);
        assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'compaction_summary_chunk', compactionId: 'k1', content: { type: 'text', text: 'Kept: ' } }, ctx), [{ type: 'compaction-chunk', id: 'k1', text: 'Kept: ' }]);
        assert.deepEqual(compactionEvent({ compactionId: 'k1', status: 'completed', summary: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], error: null }), { type: 'compaction', id: 'k1', status: 'completed', summary: 'a\n\nb', error: null });
        assert.deepEqual(compactionEvent({ compactionId: 'k1', status: 'paused', summary: null }), { type: 'compaction', id: 'k1', summary: null }, 'an unknown status keeps the last one');
        assert.deepEqual(compactionEvent({ compactionId: 'k1', status: 'failed', summary: [], error: 'Too big' }), { type: 'compaction', id: 'k1', status: 'failed', summary: '', error: 'Too big' });
        assert.equal(compactionEvent({ status: 'completed' }), null);
        assert.equal(compactionEvent('nope'), null);
    });

    it('shows a compaction as one divider, created where it started and patched in place', () => {
        let state = reduce([
            { type: 'assistant-chunk', text: 'Working' },
            { type: 'compaction-chunk', id: 'k1', text: 'Kept the ' },
            { type: 'assistant-chunk', text: 'More' },
            { type: 'compaction-chunk', id: 'k1', text: 'plan' },
        ]);
        const kinds = state.items.map((item) => item.kind);
        assert.deepEqual(kinds, ['assistant', 'compaction', 'assistant']);
        let divider = state.items[1] as Extract<TranscriptItem, { kind: 'compaction' }>;
        assert.deepEqual(divider, { kind: 'compaction', id: 'k1', status: 'in_progress', summary: 'Kept the plan' });
        state = reduce([{ type: 'compaction', id: 'k1', status: 'completed', summary: 'Final summary' }], state);
        divider = state.items[1] as Extract<TranscriptItem, { kind: 'compaction' }>;
        assert.deepEqual(divider, { kind: 'compaction', id: 'k1', status: 'completed', summary: 'Final summary' });
        state = reduce([{ type: 'compaction', id: 'k1', error: 'late' }, { type: 'compaction', id: 'k1', summary: null }], state);
        assert.deepEqual(state.items[1], { kind: 'compaction', id: 'k1', status: 'completed', summary: '', error: 'late' });
        state = reduce([{ type: 'compaction', id: 'k1', error: null }, { type: 'compaction-chunk', id: 'k1', text: 'x'.repeat(MAX_COMPACTION_SUMMARY + 10) }], state);
        assert.deepEqual(Object.keys(state.items[1]!).sort(), ['id', 'kind', 'status', 'summary']);
        assert.equal((state.items[1] as Extract<TranscriptItem, { kind: 'compaction' }>).summary.length, MAX_COMPACTION_SUMMARY);
        assert.equal(compactionKey('completed'), 'chat.compaction.completed');
        assert.equal(compactionKey('in_progress'), 'chat.compaction.inProgress');
        assert.equal(en['chat.compaction.completed'], 'Context compacted');
    });

    it('warns on the usage meter at 20 % or less of the context left', () => {
        assert.equal(contextWarning(null), null);
        assert.equal(contextWarning({ used: 159_999, size: 200_000 }), null);
        assert.deepEqual(contextWarning({ used: 160_000, size: 200_000 }), { percentLeft: 20 });
        assert.deepEqual(contextWarning({ used: 190_000, size: 200_000 }), { percentLeft: 5 });
        assert.equal(contextWarning({ used: 10, size: 0 }), null);
        assert.ok(en['chat.contextLow'].includes('{percent}') && es['chat.contextLow'].includes('{percent}'));
    });
});

// ---- The scripted agent that delegates ---------------------------------------

interface World {
    capabilities: Record<string, unknown> | null;
    readonly cancelled: string[];
}

function delegatingAgent(world: World) {
    let client: AgentContext | null = null;
    const update = (sessionId: string, value: unknown): Promise<void> => (client as AgentContext).notify(methods.client.session.update, { sessionId, update: value as never });
    return agent({ name: 'delegating' })
        .onConnect((connection) => {
            client = connection.client;
        })
        .onRequest(methods.agent.initialize, { parse: (value: unknown) => value as { clientCapabilities?: Record<string, unknown> } }, ({ params }) => {
            world.capabilities = params.clientCapabilities ?? null;
            return { protocolVersion: 1, agentCapabilities: {} } as never;
        })
        .onRequest(methods.agent.session.new, () => ({ sessionId: 'parent' }))
        .onNotification(methods.agent.session.cancel, ({ params }) => {
            world.cancelled.push(params.sessionId);
        })
        .onRequest(methods.agent.session.prompt, async ({ params }) => {
            const sid = params.sessionId;
            await update(sid, { sessionUpdate: 'subagent_update', sessionId: 'child-a', title: 'Explore', state: { state: 'running' }, capabilities: { cancel: {} } });
            await update(sid, { sessionUpdate: 'subagent_update', sessionId: 'child-b', title: 'Review', state: { state: 'running' } });
            // The children's own traffic arrives with their session ids, on the same connection.
            await update('child-a', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'CHILD TEXT' } });
            await update('child-a', { sessionUpdate: 'tool_call', toolCallId: 'child-tool', title: 'Child tool', kind: 'read', status: 'in_progress' });
            await update('child-a', { sessionUpdate: 'subagent_update', sessionId: 'grandchild', title: 'Nested' });
            await update(sid, { sessionUpdate: 'compaction_update', compactionId: 'k1', status: 'in_progress' });
            await update(sid, { sessionUpdate: 'compaction_summary_chunk', compactionId: 'k1', content: { type: 'text', text: 'The plan so far' } });
            await update(sid, { sessionUpdate: 'compaction_update', compactionId: 'k1', status: 'completed' });
            await update(sid, { sessionUpdate: 'subagent_update', sessionId: 'child-b', state: { state: 'idle', stopReason: 'end_turn' } });
            await update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'parent reply' } });
            return { stopReason: 'end_turn' };
        });
}

async function setup(name: string) {
    const dir = path.join(base, name);
    const root = path.join(dir, 'project');
    fs.mkdirSync(root, { recursive: true });
    const catalog = new AgentCatalog({ packagesDir: path.join(dir, 'packages'), store: new JsonKeyValueStore(path.join(dir, 'agents.json')), env: { PATH: '' }, platform: process.platform, execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
    const custom = await catalog.saveCustom({ name: 'Delegating', command: process.execPath, args: [] });
    const world: World = { capabilities: null, cancelled: [] };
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
        connect: (_launch, _cwd, handlers) => AcpConnection.inProcess(delegatingAgent(world), handlers),
        spawnAllowed: true,
        probeDir: path.join(dir, 'probe'),
        homeDir: os.homedir(),
        terminalEnv: { PATH: process.env['PATH'] ?? '' },
    });
    return { service, window, world, messages, ref: `acp:${custom.id}` };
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

describe('Subagents and compaction with a scripted ACP agent (#587, #588)', () => {
    it('advertises both capabilities, keeps children out of the transcript and stops only the child', async () => {
        const { service, window, world, messages, ref } = await setup('delegating');
        const created = await service.create(window, ref);
        await service.prompt(window, created.id, 'delegate', []);
        assert.deepEqual(world.capabilities?.['subagents'], {});
        assert.deepEqual((world.capabilities?.['session'] as Record<string, unknown> | undefined)?.['compaction'], {});

        const state = await service.get(window, created.id);
        const text = JSON.stringify(state.items);
        assert.ok(!text.includes('CHILD TEXT') && !text.includes('child-tool'), 'a child\'s own messages and tools stay out of the parent transcript');
        assert.deepEqual(state.items.map((item) => item.kind), ['user', 'compaction', 'assistant', 'turn-end']);
        assert.deepEqual(state.items[1], { kind: 'compaction', id: 'k1', status: 'completed', summary: 'The plan so far' });
        assert.deepEqual(state.subagents, [
            { sessionId: 'child-a', title: 'Explore', state: 'running', canCancel: true },
            { sessionId: 'child-b', title: 'Review', state: 'idle', stopReason: 'end_turn', canCancel: false },
        ], 'a nested announcement on a child\'s session is not one of this chat\'s rows');

        // The renderer rebuilds the same state from the events.
        let replayed = created;
        for (const message of messages) {
            if (message.kind === 'event' && message.sessionId === created.id) {
                replayed = applySessionEvent(replayed, message.event, message.updatedAt);
            }
        }
        assert.deepEqual(replayed.subagents, state.subagents);

        await assert.rejects(service.cancelSubagent(window, created.id, 'child-b'), /cannot be stopped/);
        await assert.rejects(service.cancelSubagent(window, created.id, 'nobody'), /cannot be stopped/);
        await assert.rejects(service.cancelSubagent(window, created.id, 42), /cannot be stopped/);
        await service.cancelSubagent(window, created.id, 'child-a');
        await waitFor(() => world.cancelled.length > 0, 'the child cancel');
        assert.deepEqual(world.cancelled, ['child-a'], 'session/cancel names the child, never the parent');

        await service.stopAll();
        assert.equal((await service.get(window, created.id)).subagents, undefined, 'subagents end with the agent');
    });
});
