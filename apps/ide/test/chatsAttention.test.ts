import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectSessions, SessionSummary } from '../src/shared/agentSession.ts';
import { setLocale } from '../src/shared/i18n/i18n.ts';
import {
    attentionCounts, attentionText, focusAfterRender, needsYou, needsYouReason, nextAttention, parseCollapsed, rovingIndex, serializeCollapsed, shortTime, statusLabel,
} from '../src/renderer/agentFirst/sessionsModel.ts';
import { createSessionNoticeTracker, type NoticeHandle } from '../src/renderer/agentFirst/sessionNotices.ts';
import { createToastTimer, type TimerScheduler } from '../src/renderer/toastTimer.ts';

/** #508 / #509: the chats that need the person, and a calm, keyboard-friendly list. */

afterEach(() => setLocale('en'));

function summary(overrides: Partial<SessionSummary>): SessionSummary {
    return {
        id: 's', title: 'Chat', agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/p',
        createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', status: 'idle', unread: false, pendingChanges: 0,
        ...overrides,
    };
}

const projects: ProjectSessions[] = [
    {
        root: '/shop', name: 'shop', current: true, sessions: [
            summary({ id: 'done-old', unread: true, updatedAt: '2026-12-01T09:00:00.000Z' }),
            summary({ id: 'working', status: 'running' }),
            summary({ id: 'failed', status: 'error', unread: true }),
            summary({ id: 'failed-read', status: 'error' }),
            summary({ id: 'quiet' }),
        ],
    },
    {
        root: '/blog', name: 'blog', current: false, sessions: [
            summary({ id: 'done-new', unread: true, updatedAt: '2026-12-01T11:00:00.000Z' }),
            summary({ id: 'approve', status: 'awaiting' }),
        ],
    },
];

describe('"Needs you" (#508)', () => {
    it('pins approvals, then failures, then unread chats, across projects and newest first', () => {
        assert.deepEqual(needsYou(projects).map((entry) => [entry.session.id, entry.reason, entry.project.name]), [
            ['approve', 'awaiting', 'blog'],
            ['failed', 'failed', 'shop'],
            ['done-new', 'unread', 'blog'],
            ['done-old', 'unread', 'shop'],
        ]);
        assert.deepEqual(needsYou([]), []);
    });

    it('lets a failed chat go once it is read, but never an approval', () => {
        assert.equal(needsYouReason({ status: 'error', unread: false }), null);
        assert.equal(needsYouReason({ status: 'awaiting', unread: false }), 'awaiting');
        assert.equal(needsYouReason({ status: 'running', unread: false }), null);
        assert.equal(needsYouReason({ status: 'idle', unread: true }), 'unread');
    });

    it('walks the group from the active chat, wrapping, and starts at the most urgent', () => {
        assert.equal(nextAttention(projects, null)?.session.id, 'approve');
        assert.equal(nextAttention(projects, 'quiet')?.session.id, 'approve');
        assert.equal(nextAttention(projects, 'approve')?.session.id, 'failed');
        assert.equal(nextAttention(projects, 'done-old')?.session.id, 'approve');
        const single: ProjectSessions[] = [{ root: '/a', name: 'a', current: true, sessions: [summary({ id: 'only', status: 'awaiting' })] }];
        assert.equal(nextAttention(single, 'only'), null, 'nothing else needs the person');
        assert.equal(nextAttention(single, null)?.session.id, 'only');
        assert.equal(nextAttention([], null), null);
    });

    it('counts what the status bar and the badge show', () => {
        assert.deepEqual(attentionCounts(projects), { running: 1, waiting: 1, unread: 3, failed: 1, done: 2, needsYou: 4 });
        assert.equal(attentionText(attentionCounts(projects)), 'Agents: 1 working, 1 waiting for you, 1 failed, 2 done');
        assert.equal(attentionText({ running: 0, waiting: 0, failed: 0, done: 3 }), 'Agents: 3 done');
        assert.equal(attentionText({ running: 0, waiting: 0, failed: 0, done: 0 }), '');
    });

    it('remembers collapsed projects and survives bad storage', () => {
        const roots = new Set(['/b', '/a']);
        assert.deepEqual([...parseCollapsed(serializeCollapsed(roots))].sort(), ['/a', '/b']);
        assert.equal(parseCollapsed(null).size, 0);
        assert.equal(parseCollapsed('{not json').size, 0);
        assert.equal(parseCollapsed('{"a":1}').size, 0);
        assert.deepEqual([...parseCollapsed('["C:\\\\work\\\\shop", 3]')], ['C:\\work\\shop']);
    });
});

describe('the chats list in Spanish (#508)', () => {
    it('labels statuses, times and the attention summary', () => {
        setLocale('es');
        assert.equal(statusLabel({ status: 'idle', unread: true }), 'Terminado, sin leer');
        assert.equal(statusLabel({ status: 'awaiting', unread: false }), 'Necesita tu aprobación');
        assert.equal(statusLabel({ status: 'error', unread: false }), 'Ha fallado');
        const now = Date.parse('2026-12-01T12:00:00.000Z');
        assert.equal(shortTime('2026-12-01T11:59:50.000Z', now), 'ahora');
        assert.equal(shortTime('2026-12-01T11:55:00.000Z', now), '5 min');
        assert.equal(attentionText({ running: 2, waiting: 1, failed: 0, done: 1 }), 'Agentes: 2 trabajando, 1 espera tu respuesta, 1 terminado');
    });

    it('keeps the English labels in English', () => {
        assert.equal(statusLabel({ status: 'running', unread: false }), 'Working');
        assert.equal(shortTime('2026-12-01T09:00:00.000Z', Date.parse('2026-12-01T12:00:00.000Z')), '3 h');
    });
});

describe('roving focus in the chats list (#509)', () => {
    it('moves with Up, Down, Home and End, and stops at the ends', () => {
        assert.equal(rovingIndex('ArrowDown', 0, 3), 1);
        assert.equal(rovingIndex('ArrowDown', 2, 3), 2);
        assert.equal(rovingIndex('ArrowUp', 0, 3), 0);
        assert.equal(rovingIndex('ArrowUp', 2, 3), 1);
        assert.equal(rovingIndex('Home', 2, 3), 0);
        assert.equal(rovingIndex('End', 0, 3), 2);
        assert.equal(rovingIndex('Enter', 0, 3), null);
        assert.equal(rovingIndex('ArrowDown', 0, 0), null);
    });

    it('gives the focus back to the same chat after a redraw, or to the one now in its place', () => {
        assert.equal(focusAfterRender({ key: 'b', index: 1 }, ['x', 'a', 'b']), 'b', 'same chat, even if it moved');
        assert.equal(focusAfterRender({ key: 'gone', index: 1 }, ['a', 'c']), 'c', 'the next one after a deletion');
        assert.equal(focusAfterRender({ key: 'gone', index: 5 }, ['a', 'c']), 'c', 'the last one when it was last');
        assert.equal(focusAfterRender({ key: 'gone', index: -1 }, ['a']), 'a');
        assert.equal(focusAfterRender(null, ['a']), null, 'the list did not have the focus');
        assert.equal(focusAfterRender({ key: 'a', index: 0 }, []), null);
    });
});

describe('one toast per chat (#509)', () => {
    function fakeToast(log: string[], name: string): NoticeHandle {
        return { close: () => log.push(`close ${name}`) };
    }

    it('replaces a chat\'s toast with the newer one and leaves other chats alone', () => {
        const log: string[] = [];
        const tracker = createSessionNoticeTracker();
        assert.ok(tracker.show('a', tracker.claim('a'), () => fakeToast(log, 'a1')));
        assert.ok(tracker.show('b', tracker.claim('b'), () => fakeToast(log, 'b1')));
        assert.ok(tracker.show('a', tracker.claim('a'), () => fakeToast(log, 'a2')));
        assert.deepEqual(log, ['close a1']);
        assert.equal(tracker.size, 2);
    });

    it('closes it when the chat is opened or read, and drops a toast prepared before that', () => {
        const log: string[] = [];
        const tracker = createSessionNoticeTracker();
        tracker.show('a', tracker.claim('a'), () => fakeToast(log, 'a1'));
        const late = tracker.claim('a');
        tracker.close('a');
        assert.deepEqual(log, ['close a1']);
        let made = false;
        assert.equal(tracker.show('a', late, () => {
            made = true;
            return fakeToast(log, 'late');
        }), false);
        assert.equal(made, false);
        assert.equal(tracker.size, 0);
        tracker.close('nothing');
        assert.deepEqual(log, ['close a1']);
    });

    it('forgets a toast that closed by itself, but not a newer one', () => {
        const log: string[] = [];
        const tracker = createSessionNoticeTracker();
        const first = fakeToast(log, 'a1');
        tracker.show('a', tracker.claim('a'), () => first);
        tracker.forget('a', first);
        assert.equal(tracker.size, 0);
        const second = fakeToast(log, 'a2');
        tracker.show('a', tracker.claim('a'), () => second);
        tracker.forget('a', first);
        assert.equal(tracker.size, 1);
    });
});

describe('the info toast timer (#509)', () => {
    function fakeClock(): TimerScheduler & { advance(ms: number): void } {
        let now = 0;
        let next = 1;
        const timers = new Map<number, { at: number; run: () => void }>();
        return {
            now: () => now,
            set(run, ms) {
                const id = next++;
                timers.set(id, { at: now + ms, run });
                return id;
            },
            clear(id) {
                timers.delete(id as number);
            },
            advance(ms) {
                now += ms;
                for (const [id, timer] of [...timers]) {
                    if (timer.at <= now) {
                        timers.delete(id);
                        timer.run();
                    }
                }
            },
        };
    }

    it('expires on its own', () => {
        const clock = fakeClock();
        let expired = 0;
        createToastTimer(6000, () => expired++, clock);
        clock.advance(5999);
        assert.equal(expired, 0);
        clock.advance(1);
        assert.equal(expired, 1);
    });

    it('pauses while hovered or focused, and resumes with the time left once neither holds', () => {
        const clock = fakeClock();
        let expired = 0;
        const timer = createToastTimer(6000, () => expired++, clock);
        clock.advance(2000);
        timer.hold('hover');
        timer.hold('focus');
        clock.advance(60_000);
        assert.equal(expired, 0);
        timer.release('hover');
        assert.ok(timer.paused, 'the focus still holds it');
        clock.advance(60_000);
        assert.equal(expired, 0);
        timer.release('focus');
        clock.advance(3999);
        assert.equal(expired, 0);
        clock.advance(1);
        assert.equal(expired, 1);
    });

    it('leaves a moment after being read to its last second, and stops for good when cancelled', () => {
        const clock = fakeClock();
        let expired = 0;
        const timer = createToastTimer(1000, () => expired++, clock);
        clock.advance(999);
        timer.hold('hover');
        timer.release('hover');
        clock.advance(1000);
        assert.equal(expired, 0);
        clock.advance(500);
        assert.equal(expired, 1);
        const other = createToastTimer(1000, () => expired++, clock);
        other.cancel();
        other.release('hover');
        clock.advance(5000);
        assert.equal(expired, 1);
    });
});
