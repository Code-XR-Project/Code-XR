import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentView, ProjectSessions, SessionSummary } from '../src/shared/agentSession.ts';
import { agentGroups, chatConnectionBanner, chatConnectionLabel, hubConnection, hubSummary, monogram, recentChats } from '../src/renderer/agentFirst/agentHubModel.ts';

/**
 * Epic #1093: the Agents home's model (#1095) and a chat's connection words
 * (#1096), on top of the shared `@codexr/core/agent-connections`.
 */

const agent = (over: Partial<AgentView> & Pick<AgentView, 'ref' | 'name'>): AgentView => ({ kind: 'acp', description: 'An agent.', availability: 'available', ...over });

const session = (id: string, updatedAt: string, agentName = 'Claude Code'): SessionSummary => ({
    id, title: id, agentRef: 'acp:claude', agentName, workspaceRoot: '/p', createdAt: updatedAt, updatedAt, status: 'idle', unread: false, pendingChanges: 0,
});

describe('Agents home model (#1095)', () => {
    it('groups the ACP agents by company, Anthropic, OpenAI, Google, local models, then the person\'s own; the IDE\'s agents are not cards', () => {
        const groups = agentGroups([
            agent({ ref: 'acp:mine', name: 'My agent' }),
            agent({ ref: 'acp:local-1', name: 'Qwen', local: { server: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen', hasKey: false } }),
            agent({ ref: 'acp:gemini', name: 'Gemini CLI', preset: 'gemini' }),
            agent({ ref: 'acp:claude', name: 'Claude Code', preset: 'claude' }),
            agent({ ref: 'acp:codex', name: 'Codex', preset: 'codex' }),
            agent({ ref: 'builtin:p1', name: 'Helper', kind: 'builtin' }),
        ]);
        assert.deepEqual(groups.map((group) => [group.label, group.agents.map((each) => each.name)]), [
            ['Anthropic', ['Claude Code']], ['OpenAI', ['Codex']], ['Google', ['Gemini CLI']], ['Local models', ['Qwen']], ['Your agents', ['My agent']],
        ]);
    });

    it('says what each card shows: version, sign-in, sync, and the next action', () => {
        const ready = hubConnection(agent({ ref: 'acp:claude', name: 'Claude Code', preset: 'claude', availability: 'ready', installedVersion: '0.113.0', chatSync: { tool: 'Claude Code', verdict: 'two-way', enabled: true, folder: '~/.claude', continueCommand: 'claude --resume {id}' } as NonNullable<AgentView['chatSync']> }));
        assert.deepEqual([ready.label, ready.detail, ready.action], ['Connected', 'v0.113.0 · Signed in · Chats synced', 'new-chat']);
        const login = hubConnection(agent({ ref: 'acp:codex', name: 'Codex', preset: 'codex', availability: 'needs-login' }));
        assert.deepEqual([login.label, login.action, login.tone], ['Needs sign-in', 'sign-in', 'warn']);
        assert.equal(hubConnection(agent({ ref: 'acp:codex', name: 'Codex', availability: 'available' }), true).state, 'checking');
        assert.equal(hubConnection(agent({ ref: 'acp:gemini', name: 'Gemini CLI', preset: 'gemini', availability: 'missing' }), true).state, 'not-installed');
    });

    it('sums the agents up for the status bar, and says nothing when none is set up', () => {
        assert.equal(hubSummary([agent({ ref: 'a', name: 'A', availability: 'missing' })]), null);
        const summary = hubSummary([agent({ ref: 'a', name: 'A', availability: 'ready' }), agent({ ref: 'b', name: 'B', availability: 'needs-login' })]);
        assert.equal(summary?.text, '1 needs sign-in, 1 connected');
        assert.equal(summary?.summary.tone, 'warn');
    });

    it('lists the latest chats of every project and agent, newest first', () => {
        const projects: ProjectSessions[] = [
            { root: '/a', name: 'a', current: true, sessions: [session('a1', '2026-12-20T10:00:00Z'), session('a2', '2026-12-20T12:00:00Z', 'Codex')] },
            { root: '/b', name: 'b', current: false, sessions: [session('b1', '2026-12-20T11:00:00Z', 'Gemini CLI')] },
        ];
        assert.deepEqual(recentChats(projects).map((chat) => `${chat.project.name}/${chat.session.id}`), ['a/a2', 'b/b1', 'a/a1']);
        assert.equal(recentChats(projects, 1).length, 1);
    });

    it('draws a neutral two-letter monogram, never a vendor logo', () => {
        assert.deepEqual(['Claude Code', 'Codex', 'Gemini CLI', 'qwen2.5-coder'].map(monogram), ['CC', 'CO', 'GC', 'QC']);
    });
});

describe('A chat\'s connection (#1096)', () => {
    it('labels each state and asks for Reconnect only once the IDE gave up', () => {
        assert.equal(chatConnectionLabel(undefined), null);
        assert.deepEqual(chatConnectionLabel({ state: 'connected' }), { text: 'Connected', tone: 'ok' });
        assert.deepEqual(chatConnectionLabel({ state: 'reconnecting', attempt: 2, of: 3 }), { text: 'Reconnecting (2 of 3)', tone: 'warn' });
        assert.equal(chatConnectionBanner({ state: 'connected' }, 'Codex'), null);
        assert.deepEqual(chatConnectionBanner({ state: 'reconnecting', attempt: 1, of: 3 }, 'Codex'), { text: 'Codex stopped. Reconnecting (1 of 3)...', reconnect: false });
        const banner = chatConnectionBanner({ state: 'disconnected', reason: 'The agent exited with code 1.' }, 'Codex');
        assert.equal(banner?.reconnect, true);
        assert.equal(banner?.text, 'Codex is not connected: The agent exited with code 1. Reconnect now, or send a message to start it again.');
    });
});
