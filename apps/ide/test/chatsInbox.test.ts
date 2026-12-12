import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectSessions, SessionSummary } from '../src/shared/agentSession.ts';
import { setLocale } from '../src/shared/i18n/i18n.ts';
import {
    attentionCounts, cycleChat, filterLabel, needsYou, nextAttention, snoozedSessions, snoozeText, sortLabel, visibleSessions,
} from '../src/renderer/agentFirst/sessionsModel.ts';
import { createSnooze, type SessionSnooze } from '@codexr/core/agent-board/sessionInbox';
import { defaultKeybindings } from '../src/shared/defaultKeybindings.ts';

/** #942 (M1): the session inbox of the Chats view: snooze, filter and sort, cycling, the next chat needing input. */

afterEach(() => setLocale('en'));

function summary(overrides: Partial<SessionSummary>): SessionSummary {
    return {
        id: 's', title: 'Chat', agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/p',
        createdAt: '2026-12-12T10:00:00.000Z', updatedAt: '2026-12-12T10:00:00.000Z', status: 'idle', unread: false, pendingChanges: 0,
        ...overrides,
    };
}

const now = new Date(2026, 11, 12, 10, 0);
const snoozed = (overrides: Partial<SessionSummary>, kind: 'hour' | 'tomorrow' | 'change'): SessionSummary => {
    const base = summary(overrides);
    return { ...base, snooze: createSnooze(base, kind, now) };
};

const projects: ProjectSessions[] = [
    {
        root: '/shop', name: 'shop', current: true, sessions: [
            summary({ id: 'b-working', title: 'Beta', status: 'running', updatedAt: '2026-12-12T10:05:00.000Z' }),
            summary({ id: 'a-done', title: 'alpha', unread: true, updatedAt: '2026-12-12T10:01:00.000Z' }),
            summary({ id: 'c-read', title: 'Charlie', updatedAt: '2026-12-12T10:03:00.000Z' }),
            snoozed({ id: 'z-approve', title: 'Zulu', status: 'awaiting', updatedAt: '2026-12-12T10:09:00.000Z' }, 'change'),
            snoozed({ id: 'y-failed', title: 'Yankee', status: 'error', unread: true }, 'hour'),
        ],
    },
    {
        root: '/blog', name: 'blog', current: false, sessions: [
            summary({ id: 'approve', status: 'awaiting' }),
            snoozed({ id: 'later', status: 'running' }, 'tomorrow'),
        ],
    },
];

describe('the session inbox (#942)', () => {
    it('keeps snoozed chats out of "Needs you", the next-chat walk and the counts', () => {
        assert.deepEqual(needsYou(projects).map((entry) => entry.session.id), ['approve', 'a-done']);
        assert.equal(nextAttention(projects, 'approve')?.session.id, 'a-done');
        assert.equal(nextAttention(projects, 'a-done')?.session.id, 'approve');
        const counts = attentionCounts(projects);
        assert.equal(counts.needsYou, 2);
        assert.equal(counts.waiting, 1);
        assert.equal(counts.failed, 0);
        assert.equal(counts.running, 2, 'a snoozed chat that works still counts as working');
    });

    it('filters and sorts a project\'s list, snoozed chats out', () => {
        const shop = projects[0]!;
        const ids = (filter: 'all' | 'needs-you' | 'working' | 'done', sort: 'activity' | 'name' = 'activity'): string[] => visibleSessions(shop, { filter, sort }).map((session) => session.id);
        assert.deepEqual(ids('all'), ['b-working', 'c-read', 'a-done']);
        assert.deepEqual(ids('all', 'name'), ['a-done', 'b-working', 'c-read']);
        assert.deepEqual(ids('needs-you'), ['a-done']);
        assert.deepEqual(ids('working'), ['b-working']);
        assert.deepEqual(ids('done'), ['c-read', 'a-done']);
        assert.equal(filterLabel('needs-you'), 'Needs you');
        assert.equal(sortLabel('name'), 'Sort by name');
        setLocale('es');
        assert.equal(filterLabel('done'), 'Terminados');
        assert.equal(sortLabel('activity'), 'Ordenar por última actividad');
    });

    it('cycles through the window\'s own chats as the list shows them, wrapping', () => {
        const view = { filter: 'all', sort: 'name' } as const;
        assert.equal(cycleChat(projects, view, 'a-done', 1), 'b-working');
        assert.equal(cycleChat(projects, view, 'c-read', 1), 'a-done');
        assert.equal(cycleChat(projects, view, 'a-done', -1), 'c-read');
        assert.equal(cycleChat(projects, view, null, -1), 'c-read');
        assert.equal(cycleChat(projects, view, 'approve', 1), 'a-done', 'a chat of another project starts from the top');
        assert.equal(cycleChat(projects, { filter: 'working', sort: 'activity' }, 'b-working', 1), null);
    });

    it('lists the snoozed chats, the first to wake on top, and says until when', () => {
        assert.deepEqual(snoozedSessions(projects).map((entry) => entry.session.id), ['y-failed', 'later', 'z-approve']);
        const hour = projects[0]!.sessions[4]!.snooze as SessionSnooze;
        const tomorrow = projects[1]!.sessions[1]!.snooze as SessionSnooze;
        const change = projects[0]!.sessions[3]!.snooze as SessionSnooze;
        assert.equal(snoozeText(change, now), 'until it changes');
        assert.equal(snoozeText(hour, now, 'en-GB'), 'until 11:00');
        assert.equal(snoozeText(tomorrow, now, 'en-GB'), 'until tomorrow, 08:00');
        setLocale('es');
        assert.equal(snoozeText(change, now), 'hasta que cambie');
        assert.equal(snoozeText(tomorrow, now, 'es'), 'hasta mañana a las 08:00');
    });

    it('gives the commands their keys: Ctrl/Cmd+Shift+J, and Ctrl+[ / Ctrl+] outside the editor', () => {
        assert.deepEqual(defaultKeybindings('chat.nextNeedingAttention', 'darwin'), ['CmdOrCtrl+Shift+J', 'CmdOrCtrl+K CmdOrCtrl+N']);
        assert.deepEqual(defaultKeybindings('chat.previousChat', 'win32'), ['Ctrl+[']);
        assert.deepEqual(defaultKeybindings('chat.nextChat', 'darwin'), ['Ctrl+]']);
    });
});

describe('walking the chats that need you (#942)', () => {
    it('goes on after a chat that opening it read, instead of starting over', () => {
        const order = needsYou(projects).map((entry) => entry.session.id);
        assert.deepEqual(order, ['approve', 'a-done']);
        const read: ProjectSessions[] = projects.map((project) => ({ ...project, sessions: project.sessions.map((session) => (session.id === 'a-done' ? { ...session, unread: false } : session)) }));
        assert.equal(nextAttention(read, 'a-done', order)?.session.id, 'approve');
        assert.equal(nextAttention(read, 'approve', order), null, 'the approval alone: no other chat');
    });
});
