import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listAgentTraceSources } from '@codexr/core/agent-flow/agentTraceSources';
import { AgentFlowService, registerAgentFlowController } from '@codexr/core/agent-flow/agentFlowService';
import type { AgentTraceEvent } from '@codexr/core/agent-flow/agentFlowModels';
import { AgentFlowFeed, agentFlowSourceId, rebasePath, transcriptAsEvents } from '../src/main/agentSessions/agentFlowFeed.ts';
import { applySessionEvent, type AgentSessionState, type SessionEvent, type TranscriptItem } from '../src/shared/agentSession.ts';

/** Agent Flow (#319, AG7): every IDE chat feeds the XR scene's fifth analysis. */

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-agent-flow-'));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

function project(name: string): string {
    const root = path.join(temp, name);
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    return root;
}

function state(id: string, root: string, items: readonly TranscriptItem[] = [], extra: Partial<AgentSessionState> = {}): AgentSessionState {
    return {
        id, title: 'Fix the parser', agentRef: 'acp:claude-code', agentName: 'Claude Code', workspaceRoot: root,
        createdAt: '2026-11-28T09:00:00.000Z', updatedAt: '2026-11-28T09:00:00.000Z', status: 'idle', unread: false, pendingChanges: 0,
        items, ...extra,
    } as AgentSessionState;
}

function follow(sourceId: string, root: string): AgentTraceEvent[] {
    const source = listAgentTraceSources(root, { home: temp }).find((candidate) => candidate.id === sourceId);
    assert.ok(source, `${sourceId} is listed for ${root}`);
    const events: AgentTraceEvent[] = [];
    source.follow((batch) => events.push(...batch))();
    return events;
}

describe('Agent Flow feed of the IDE chats', () => {
    it('lists a chat as a live trace source of its project, seeded from what the chat already holds', () => {
        const root = project('seeded');
        const feed = new AgentFlowFeed(() => Date.parse('2026-11-28T09:05:00.000Z'));
        const items: TranscriptItem[] = [
            { kind: 'user', id: 'u1', text: 'Fix the parser', at: '2026-11-28T09:00:01.000Z' },
            { kind: 'tool', id: 't1', title: 'Read parser.ts', toolKind: 'read', status: 'completed', locations: [{ path: path.join(root, 'src/parser.ts') }], content: [] },
        ];
        const chat = state('s1', root, items);
        // The first event the feed sees is already in the transcript: it is drawn once.
        feed.onEvent({ state: chat, root, workRoot: root }, { type: 'tool', id: 't1', status: 'completed' });
        const events = follow(agentFlowSourceId('s1'), root);
        assert.deepEqual(events.map((event) => event.type), ['turn-start', 'step']);
        const step = events[1] as Extract<AgentTraceEvent, { type: 'step' }>;
        assert.equal(step.kind, 'read');
        assert.deepEqual(step.locations, [{ path: path.join(root, 'src/parser.ts') }]);
        assert.equal(listAgentTraceSources(project('elsewhere'), { home: temp }).some((source) => source.id === agentFlowSourceId('s1')), false);
        feed.dispose();
    });

    it('hides the Claude Code transcript of a chat: the scene lists the chat once (#326)', () => {
        const root = project('once');
        const home = path.join(temp, 'home-once');
        const claudeDir = path.join(home, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
        fs.mkdirSync(claudeDir, { recursive: true });
        fs.writeFileSync(path.join(claudeDir, 'acp-42.jsonl'), `${JSON.stringify({ type: 'user', cwd: root, sessionId: 'acp-42', message: { role: 'user', content: 'Run the tests' } })}\n`);
        const feed = new AgentFlowFeed(() => 1_000);
        const info = { state: state('s9', root), root, workRoot: root };
        feed.onEvent(info, { type: 'status', status: 'running' });
        const ids = () => listAgentTraceSources(root, { home }).map((source) => source.id).sort();
        assert.deepEqual(ids(), ['claude-code:acp-42', agentFlowSourceId('s9')]);
        feed.onEvent(info, { type: 'agent-session', agentSessionId: 'acp-42' });
        assert.deepEqual(ids(), [agentFlowSourceId('s9')]);
        // A chat first seen after its agent session exists starts with the id.
        const restored = { state: state('s10', root, [], { agentSessionId: 'acp-42' }), root, workRoot: root };
        feed.onEvent(restored, { type: 'status', status: 'idle' });
        feed.forget('s9');
        assert.deepEqual(ids(), [agentFlowSourceId('s10')]);
        feed.dispose();
        assert.deepEqual(ids(), ['claude-code:acp-42']);
    });

    it('maps later events as they come, and keeps the title and liveness of the chat', () => {
        const root = project('live');
        const feed = new AgentFlowFeed(() => 1_000);
        const chat = state('s2', root);
        const info = { state: chat, root, workRoot: root };
        feed.onEvent(info, { type: 'status', status: 'running' });
        const later: SessionEvent[] = [
            { type: 'user', id: 'u1', text: 'Add a test', at: '2026-11-28T09:00:02.000Z' },
            { type: 'tool', id: 't1', title: 'Edit parser.ts', toolKind: 'edit', status: 'completed', content: [{ type: 'diff', path: path.join(root, 'src/parser.ts'), oldText: 'a', newText: 'a\nb' }] },
            { type: 'assistant-chunk', text: 'Done' },
            { type: 'title', title: 'Parser test' },
            { type: 'turn-end', id: 'e1', stopReason: 'end_turn', at: '2026-11-28T09:00:09.000Z' },
        ];
        for (const event of later) {
            feed.onEvent(info, event);
        }
        const source = listAgentTraceSources(root, { home: temp }).find((candidate) => candidate.id === agentFlowSourceId('s2'));
        assert.equal(source?.label(), 'Parser test');
        assert.equal(source?.isLive(), true);
        const events = follow(agentFlowSourceId('s2'), root);
        assert.deepEqual(events.map((event) => event.type), ['turn-start', 'step', 'turn-end']);
        const step = events[1] as Extract<AgentTraceEvent, { type: 'step' }>;
        assert.equal(step.kind, 'write');
        assert.equal(step.added, 1);
        feed.onEvent(info, { type: 'status', status: 'error' });
        assert.equal(source?.isLive(), false);
        feed.forget('s2');
        assert.equal(listAgentTraceSources(root, { home: temp }).some((candidate) => candidate.id === agentFlowSourceId('s2')), false);
    });

    it('a chat opened again keeps the time of every step and permission', () => {
        const root = project('reopened');
        const at = (seconds: number) => new Date(Date.parse('2026-11-28T09:00:00.000Z') + seconds * 1000).toISOString();
        const happened: [number, SessionEvent][] = [
            [0, { type: 'user', id: 'u1', text: 'Fix it', at: at(0) }],
            [60, { type: 'tool', id: 'r', title: 'Read', toolKind: 'read', status: 'completed', locations: [{ path: path.join(root, 'src/parser.ts') }] }],
            [300, { type: 'tool', id: 'e', title: 'Edit', toolKind: 'edit', status: 'pending' }],
            [301, { type: 'permission', id: 'p', toolCallId: 'e', title: 'Edit', options: [{ id: 'ok', name: 'Allow', kind: 'allow_once' }] }],
            [310, { type: 'permission-resolved', id: 'p', outcome: 'ok' }],
            [320, { type: 'tool', id: 'e', status: 'completed' }],
            [600, { type: 'turn-end', id: 'e1', stopReason: 'end_turn', at: at(600) }],
        ];
        const stored = happened.reduce((chat, [s, event]) => applySessionEvent(chat, event, at(s)), state('s-again', root));
        const feed = new AgentFlowFeed(() => Date.parse(at(9_000)));
        feed.onEvent({ state: stored, root, workRoot: root }, { type: 'status', status: 'idle' });
        const seconds = follow(agentFlowSourceId('s-again'), root).map((event) => (event.at - Date.parse(at(0))) / 1000);
        assert.deepEqual(seconds, [0, 60, 300, 301, 310, 600]);
        feed.dispose();
    });

    it('announces the MCP servers a chat is started with, and draws a call to one as an MCP step (#601)', () => {
        const root = project('mcp');
        const feed = new AgentFlowFeed(() => 1_000, { mcpServers: (forRoot) => (forRoot === root ? ['code-xr'] : []) });
        const info = { state: state('s-mcp', root), root, workRoot: root };
        feed.onEvent(info, { type: 'status', status: 'running' });
        feed.onEvent(info, { type: 'user', id: 'u1', text: 'Which files are hotspots?', at: '2026-11-28T09:00:02.000Z' });
        feed.onEvent(info, { type: 'tool', id: 't1', title: 'mcp__code-xr__hotspots', toolKind: 'other', toolName: 'mcp__code-xr__hotspots', status: 'completed', content: [] });
        const events = follow(agentFlowSourceId('s-mcp'), root);
        assert.deepEqual(events.map((event) => event.type), ['mcp-servers', 'turn-start', 'step']);
        assert.deepEqual((events[0] as Extract<AgentTraceEvent, { type: 'mcp-servers' }>).servers, ['code-xr']);
        const step = events[2] as Extract<AgentTraceEvent, { type: 'step' }>;
        assert.equal(step.kind, 'mcp');
        assert.deepEqual(step.mcp, { server: 'code-xr', tool: 'hotspots' });
        feed.dispose();
    });

    it('draws the sub-agents of a Claude Code chat, live and when seeded from its transcript (hangar fix)', () => {
        const root = project('subagents');
        const parser = path.join(root, 'src/parser.ts');
        const events: SessionEvent[] = [
            { type: 'user', id: 'u1', text: 'Map the parser', at: '2026-11-28T09:00:02.000Z' },
            { type: 'tool', id: 'agent-1', title: 'Map the parser', toolKind: 'think', status: 'in_progress', toolName: 'Agent', rawInput: '{"description":"Map the parser"}' },
            { type: 'tool', id: 'r1', title: 'Read parser.ts', toolKind: 'read', status: 'completed', toolName: 'Read', parentToolUseId: 'agent-1', locations: [{ path: parser }] },
            { type: 'tool', id: 'agent-1', status: 'completed' },
            { type: 'turn-end', id: 'e1', stopReason: 'end_turn', at: '2026-11-28T09:00:09.000Z' },
        ];
        const check = (followed: AgentTraceEvent[]) => {
            const steps = followed.filter((event): event is Extract<AgentTraceEvent, { type: 'step' }> => event.type === 'step');
            const delegate = steps.find((step) => step.id === 'agent-1');
            assert.equal(delegate?.kind, 'delegate');
            assert.deepEqual(delegate?.spawns, { id: 'agent-1', label: 'Map the parser' });
            assert.equal(steps.find((step) => step.id === 'r1')?.actor, 'agent-1');
        };
        const feed = new AgentFlowFeed(() => 1_000);
        const live = { state: state('s-live', root), root, workRoot: root };
        for (const event of events) {
            feed.onEvent(live, event);
        }
        check(follow(agentFlowSourceId('s-live'), root));
        const items: TranscriptItem[] = [
            { kind: 'user', id: 'u1', text: 'Map the parser', at: '2026-11-28T09:00:02.000Z' },
            { kind: 'tool', id: 'agent-1', title: 'Map the parser', toolKind: 'think', status: 'completed', locations: [], content: [], rawInput: '{"description":"Map the parser"}', toolName: 'Agent' },
            { kind: 'tool', id: 'r1', title: 'Read parser.ts', toolKind: 'read', status: 'completed', locations: [{ path: parser }], content: [], toolName: 'Read', parentToolUseId: 'agent-1' },
        ];
        const seeded = transcriptAsEvents(items).map((entry) => entry.event);
        assert.deepEqual(seeded.filter((event) => event.type === 'tool').map((event) => [(event as { toolName?: string }).toolName, (event as { parentToolUseId?: string }).parentToolUseId]), [['Agent', undefined], ['Read', 'agent-1']]);
        feed.forget('s-live');
    });

    it('a clock set back in the middle of a chat never puts a new step before the ones already there', () => {
        const root = project('clock');
        const start = Date.parse('2026-11-28T09:00:00.000Z');
        let now = start + 10_000;
        const feed = new AgentFlowFeed(() => now);
        const info = { state: state('s-clock', root), root, workRoot: root };
        feed.onEvent(info, { type: 'status', status: 'running' });
        feed.onEvent(info, { type: 'tool', id: 't1', toolKind: 'read', status: 'completed' });
        now = start - 60_000;
        feed.onEvent(info, { type: 'turn-end', id: 'e1', stopReason: 'end_turn', at: new Date(now).toISOString() });
        feed.onEvent(info, { type: 'tool', id: 't2', toolKind: 'read', status: 'completed' });
        now = start + 12_000;
        feed.onEvent(info, { type: 'tool', id: 't3', toolKind: 'read', status: 'completed' });
        assert.deepEqual(follow(agentFlowSourceId('s-clock'), root).map((event) => event.at - start), [10_000, 10_000, 10_000, 12_000]);
        // The same when the chat is read from what was stored.
        const at = (offset: number) => new Date(start + offset).toISOString();
        const stored = state('s-clock-2', root, [
            { kind: 'user', id: 'u1', text: 'one', at: at(10_000) }, { kind: 'user', id: 'u2', text: 'two', at: at(-60_000) },
        ]);
        feed.onEvent({ state: stored, root, workRoot: root }, { type: 'status', status: 'idle' });
        const times = follow(agentFlowSourceId('s-clock-2'), root).map((event) => event.at);
        assert.deepEqual(times, [...times].sort((a, b) => a - b));
        feed.dispose();
    });

    it('moves the paths of a chat that works in a worktree onto the project folder', () => {
        const root = project('rebased');
        const worktree = path.join(temp, 'worktrees', 'rebased-1');
        assert.equal(rebasePath(path.join(worktree, 'src/a.ts'), worktree, root), path.join(root, 'src/a.ts'));
        assert.equal(rebasePath(path.join(temp, 'outside.ts'), worktree, root), path.join(temp, 'outside.ts'));
        assert.equal(rebasePath('src/a.ts', worktree, root), 'src/a.ts');
        const feed = new AgentFlowFeed(() => 1_000);
        const info = { state: state('s3', root), root, workRoot: worktree };
        feed.onEvent(info, { type: 'status', status: 'running' });
        feed.onEvent(info, { type: 'tool', id: 't1', toolKind: 'read', status: 'completed', locations: [{ path: path.join(worktree, 'src/a.ts'), line: 4 }] });
        const step = follow(agentFlowSourceId('s3'), root).find((event) => event.type === 'step') as Extract<AgentTraceEvent, { type: 'step' }>;
        assert.deepEqual(step.locations, [{ path: path.join(root, 'src/a.ts'), line: 4 }]);
        // The lines it wrote (the floors) and the files a search printed are of the project folder too.
        feed.onEvent(info, {
            type: 'tool', id: 't2', toolKind: 'edit', status: 'completed',
            content: [{ type: 'diff', path: path.join(worktree, 'src/a.ts'), oldText: null, newText: 'const a = 2;\n' }],
        });
        feed.onEvent(info, {
            type: 'tool', id: 't3', toolKind: 'search', status: 'completed', rawInput: '{"command":"grep -rn alpha ."}',
            content: [{ type: 'text', text: `${path.join(worktree, 'src/a.ts')}:1:alpha\n` }],
        });
        const steps = follow(agentFlowSourceId('s3'), root).filter((event) => event.type === 'step');
        assert.deepEqual(steps.map((event) => (event.lines ?? []).map((touch) => touch.path)), [[path.join(root, 'src/a.ts')], [path.join(root, 'src/a.ts')], []]);
        assert.deepEqual(steps.flatMap((event) => event.hits ?? []), [path.join(root, 'src/a.ts')]);
        // And so is the folder a command runs in.
        for (const [id, cwd] of Object.entries({ t4: worktree, t5: path.join(worktree, 'src') })) {
            feed.onEvent(info, { type: 'tool', id, toolKind: 'execute', status: 'completed', rawInput: JSON.stringify({ command: 'cat a.ts', cwd }) });
        }
        const folders = follow(agentFlowSourceId('s3'), root).flatMap((event) => (event.type === 'step' && event.cwd ? [event.cwd] : []));
        assert.deepEqual(folders, [root, path.join(root, 'src')]);
        feed.dispose();
    });

    it('turns a permission request into a wait, allowed or rejected by the kind of the option picked', () => {
        const root = project('permission');
        const feed = new AgentFlowFeed(() => 1_000);
        const options = [{ id: 'yes', name: 'Allow', kind: 'allow_once' as const }, { id: 'no', name: 'Reject', kind: 'reject_once' as const }];
        let chat = state('s5', root);
        feed.onEvent({ state: chat, root, workRoot: root }, { type: 'status', status: 'running' });
        feed.onEvent({ state: chat, root, workRoot: root }, { type: 'permission', id: 'q1', title: 'Run npm test?', options });
        chat = state('s5', root, [{ kind: 'permission', id: 'q1', title: 'Run npm test?', options, outcome: 'no' }]);
        feed.onEvent({ state: chat, root, workRoot: root }, { type: 'permission-resolved', id: 'q1', outcome: 'no' });
        const waits = follow(agentFlowSourceId('s5'), root).filter((event) => event.type === 'step') as Extract<AgentTraceEvent, { type: 'step' }>[];
        assert.deepEqual(waits.map((step) => [step.kind, step.status]), [['wait', 'running'], ['wait', 'failed']]);
        feed.dispose();
    });

    it('replays a stored turn with its metric delta', () => {
        const events = transcriptAsEvents([
            { kind: 'user', id: 'u1', text: 'Go', at: '2026-11-28T09:00:00.000Z' },
            { kind: 'assistant', id: 'a1', text: 'Working' },
            {
                kind: 'turn-end', id: 'e1', stopReason: 'end_turn', at: '2026-11-28T09:01:00.000Z',
                metricDelta: { summary: '1 file', totals: [], files: [{ path: 'src/a.ts', status: 'modified', changes: [{ metric: 'codeLines', before: 10, after: 14 }] }], moreFiles: 0 },
            },
        ]);
        assert.deepEqual(events.map((entry) => entry.event.type), ['user', 'metric-delta', 'turn-end']);
    });

    it('Watch in XR opens the chat on the table of every scene of its project, and reaches none when no scene is open', () => {
        const root = project('watched');
        fs.writeFileSync(path.join(root, 'src/parser.ts'), 'export const a = 1;\n');
        const staticRoot = path.join(temp, 'watched-static');
        fs.mkdirSync(staticRoot, { recursive: true });
        fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify([{ relativePath: 'src/parser.ts', codeLines: 40, cyclomaticComplexityNumber: 6, language: 'TypeScript' }]));
        const feed = new AgentFlowFeed(() => 1_000);
        const items: TranscriptItem[] = [
            { kind: 'user', id: 'u1', text: 'Read the parser', at: '2026-11-28T09:00:01.000Z' },
            { kind: 'tool', id: 't1', title: 'Read parser.ts', toolKind: 'read', status: 'completed', locations: [{ path: path.join(root, 'src/parser.ts') }], content: [] },
        ];
        const info = { state: state('s4', root, items), root, workRoot: root };
        assert.equal(feed.watch(info), 0);

        const service = new AgentFlowService({ root, staticRoot, discovery: { home: temp }, throttleMs: 10_000 });
        let activated = 0;
        const unregister = registerAgentFlowController({ service, activate: () => { activated += 1; } });
        try {
            assert.equal(feed.watch(info), 1);
            assert.equal(activated, 1);
            const dataset = service.rebuildNow();
            assert.ok(dataset);
            assert.equal(dataset.session.id, agentFlowSourceId('s4'));
            const read = dataset.steps.find((step) => step.kind === 'read');
            assert.ok(read, 'the read step is on the table');
            assert.equal(dataset.files[read.files[0]!]!.path, 'src/parser.ts');
        } finally {
            unregister();
            service.dispose();
            feed.dispose();
        }
    });

    it('a deleted chat takes the Claude Code transcript of it out of the scene too, also after a restart', async () => {
        const root = project('deleted');
        const home = path.join(temp, 'home-deleted');
        const claudeDir = path.join(home, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
        fs.mkdirSync(claudeDir, { recursive: true });
        fs.writeFileSync(path.join(claudeDir, 'acp-77.jsonl'), `${JSON.stringify({ type: 'user', cwd: root, sessionId: 'acp-77', message: { role: 'user', content: 'Demo' } })}\n`);
        fs.writeFileSync(path.join(claudeDir, 'acp-78.jsonl'), `${JSON.stringify({ type: 'user', cwd: root, sessionId: 'acp-78', message: { role: 'user', content: 'Other' } })}\n`);
        const hiddenFile = path.join(temp, 'hidden', 'agent-flow-hidden-sessions.json');
        const feed = new AgentFlowFeed(() => 1_000, { hiddenFile });
        const info = { state: state('s77', root, [], { agentSessionId: 'acp-77' }), root, workRoot: root };
        feed.onEvent(info, { type: 'status', status: 'idle' });
        const ids = () => listAgentTraceSources(root, { home }).map((source) => source.id).sort();
        assert.deepEqual(ids(), ['claude-code:acp-78', agentFlowSourceId('s77')]);
        feed.forget('s77', 'acp-77');
        assert.deepEqual(ids(), ['claude-code:acp-78'], 'neither the chat nor its transcript comes back');
        feed.dispose();
        // The write is asynchronous: wait for it, then a new feed (a restart) reads it back.
        const deadline = Date.now() + 2_000;
        while (!fs.existsSync(hiddenFile) && Date.now() < deadline) { await new Promise((resolve) => setTimeout(resolve, 20)); }
        assert.deepEqual(JSON.parse(fs.readFileSync(hiddenFile, 'utf8')), ['acp-77']);
        new AgentFlowFeed(() => 1_000, { hiddenFile }).dispose();
        assert.deepEqual(ids(), ['claude-code:acp-78']);
    });
});
