const test = require('node:test');
const assert = require('node:assert/strict');
const {
    needsYouReason, needingInput, nextNeedingInput, matchesInboxFilter, applyInboxView, parseInboxView, serializeInboxView, adjacentSession,
    snoozeUntil, createSnooze, snoozeEnded, nextSnoozeWake, parseSnooze, DEFAULT_INBOX_VIEW,
} = require('../../out/core/agent-board/sessionInbox.js');

// #942 (M1): the session inbox rules the IDE's chats list and this extension's agent sessions share.
const at = (minute) => `2026-12-12T10:${String(minute).padStart(2, '0')}:00.000Z`;
const chat = (id, status, unread, minute, title = id) => ({ id, title, status, unread, updatedAt: at(minute) });

const sessions = [
    chat('done-old', 'idle', true, 1),
    chat('working', 'running', false, 2),
    chat('failed', 'error', true, 3),
    chat('read', 'idle', false, 4),
    chat('approval', 'awaiting', false, 5),
    chat('done-new', 'idle', true, 6),
    chat('failed-read', 'error', false, 7),
];

test('a chat needs the person for an approval, or for a failed or finished turn not read yet (#942)', () => {
    assert.equal(needsYouReason({ status: 'awaiting', unread: false }), 'awaiting');
    assert.equal(needsYouReason({ status: 'error', unread: true }), 'failed');
    assert.equal(needsYouReason({ status: 'idle', unread: true }), 'unread');
    assert.equal(needsYouReason({ status: 'error', unread: false }), null);
    assert.equal(needsYouReason({ status: 'running', unread: false }), null);
});

test('the next chat needing input: approvals, then failures, then unread, newest first, wrapping (#942)', () => {
    assert.deepEqual(needingInput(sessions).map((session) => session.id), ['approval', 'failed', 'done-new', 'done-old']);
    assert.equal(nextNeedingInput(sessions, null).id, 'approval');
    assert.equal(nextNeedingInput(sessions, 'read').id, 'approval');
    assert.equal(nextNeedingInput(sessions, 'approval').id, 'failed');
    assert.equal(nextNeedingInput(sessions, 'done-old').id, 'approval');
    assert.equal(nextNeedingInput([chat('only', 'awaiting', false, 1)], 'only'), null);
    assert.equal(nextNeedingInput([chat('x', 'idle', false, 1)], null), null);
    // Opening a failed chat reads it: the walk goes on after it, not from the top.
    const read = sessions.map((session) => (session.id === 'failed' ? { ...session, unread: false } : session));
    const before = needingInput(sessions).map((session) => session.id);
    assert.equal(nextNeedingInput(read, 'failed').id, 'approval', 'without the previous order it starts over');
    assert.equal(nextNeedingInput(read, 'failed', before).id, 'done-new');
    const allRead = sessions.map((session) => (session.id === 'done-old' ? { ...session, unread: false } : session));
    assert.equal(nextNeedingInput(allRead, 'done-old', before).id, 'approval', 'it wraps round');
});

test('the filter and sort of a chats list, stored per user (#942)', () => {
    const ids = (filter, sort = 'activity') => applyInboxView(sessions, { filter, sort }).map((session) => session.id);
    assert.deepEqual(ids('all'), ['failed-read', 'done-new', 'approval', 'read', 'failed', 'working', 'done-old']);
    assert.deepEqual(ids('needs-you'), ['done-new', 'approval', 'failed', 'done-old']);
    assert.deepEqual(ids('working'), ['working']);
    assert.deepEqual(ids('done'), ['failed-read', 'done-new', 'read', 'failed', 'done-old']);
    assert.equal(matchesInboxFilter({ status: 'awaiting', unread: false }, 'done'), false);
    const named = applyInboxView([chat('a', 'idle', false, 1, 'beta'), chat('b', 'idle', false, 2, 'Álpha'), chat('c', 'idle', false, 3, 'chat 10'), chat('d', 'idle', false, 4, 'chat 9')], { filter: 'all', sort: 'name' });
    assert.deepEqual(named.map((session) => session.title), ['Álpha', 'beta', 'chat 9', 'chat 10']);
    assert.deepEqual(parseInboxView(serializeInboxView({ filter: 'working', sort: 'name' })), { filter: 'working', sort: 'name' });
    assert.deepEqual(parseInboxView('{"filter":"nope","sort":"name"}'), { filter: 'all', sort: 'name' });
    assert.deepEqual(parseInboxView('not json'), DEFAULT_INBOX_VIEW);
    assert.deepEqual(parseInboxView(null), DEFAULT_INBOX_VIEW);
});

test('cycling through the chats shown wraps round both ways (#942)', () => {
    assert.equal(adjacentSession(['a', 'b', 'c'], 'b', 1), 'c');
    assert.equal(adjacentSession(['a', 'b', 'c'], 'c', 1), 'a');
    assert.equal(adjacentSession(['a', 'b', 'c'], 'a', -1), 'c');
    assert.equal(adjacentSession(['a', 'b', 'c'], null, 1), 'a');
    assert.equal(adjacentSession(['a', 'b', 'c'], 'gone', -1), 'c');
    assert.equal(adjacentSession(['a'], 'a', 1), null);
    assert.equal(adjacentSession([], null, 1), null);
});

test('a snooze ends when its time passes or when the chat changes into a state that needs the person (#942)', () => {
    const now = new Date(2026, 11, 12, 22, 30);
    assert.equal(snoozeUntil('hour', now), new Date(2026, 11, 12, 23, 30).toISOString());
    assert.equal(snoozeUntil('tomorrow', now), new Date(2026, 11, 13, 8, 0).toISOString());
    assert.equal(snoozeUntil('tomorrow', new Date(2026, 11, 31, 1, 0)), new Date(2027, 0, 1, 8, 0).toISOString());
    assert.equal(snoozeUntil('change', now), null);

    const running = chat('r', 'running', false, 1);
    const hour = createSnooze(running, 'hour', now);
    assert.equal(snoozeEnded(hour, running, now), false);
    assert.equal(snoozeEnded(hour, running, new Date(now.getTime() + 59 * 60 * 1000)), false);
    assert.equal(snoozeEnded(hour, running, new Date(now.getTime() + 60 * 60 * 1000)), true);

    const untilChange = createSnooze(running, 'change', now);
    assert.equal(snoozeEnded(untilChange, running, new Date(2030, 0, 1)), false, 'no clock ends it');
    assert.equal(snoozeEnded(untilChange, { ...running, status: 'idle', unread: true, updatedAt: at(9) }, now), true, 'it finished');
    assert.equal(snoozeEnded(untilChange, { ...running, status: 'error', unread: true, updatedAt: at(9) }, now), true, 'it failed');
    assert.equal(snoozeEnded(untilChange, { ...running, status: 'awaiting', updatedAt: at(9) }, now), true, 'it asks for input');
    assert.equal(snoozeEnded(untilChange, { ...running, status: 'idle', unread: false, updatedAt: at(9) }, now), false, 'read elsewhere: nothing new for the person');

    // Snoozed while it already needed the person: it stays snoozed until something new happens.
    const unread = chat('u', 'idle', true, 4);
    const waiting = createSnooze(unread, 'tomorrow', now);
    assert.equal(waiting.reason, 'unread');
    assert.equal(snoozeEnded(waiting, unread, now), false);
    assert.equal(snoozeEnded(waiting, { ...unread, updatedAt: at(20) }, now), true, 'another turn finished');
    assert.equal(snoozeEnded(waiting, { ...unread, status: 'awaiting' }, now), true, 'it now asks for an approval');
});

test('snoozes are read back strictly and wake at the earliest time (#942)', () => {
    const now = new Date(2026, 11, 12, 10, 0);
    const hour = createSnooze(chat('a', 'running', false, 1), 'hour', now);
    const change = createSnooze(chat('b', 'running', false, 1), 'change', now);
    const tomorrow = createSnooze(chat('c', 'running', false, 1), 'tomorrow', now);
    assert.equal(nextSnoozeWake([change, tomorrow, hour]), hour.until);
    assert.equal(nextSnoozeWake([change]), null);
    assert.deepEqual(parseSnooze(JSON.parse(JSON.stringify(hour))), hour);
    assert.equal(parseSnooze({ ...hour, kind: 'forever' }), null);
    assert.equal(parseSnooze({ ...hour, until: 5 }), null);
    assert.equal(parseSnooze(null), null);
});

test('sessions known only from the agent history: live ones work, changed ones are unread until seen (#942)', () => {
    const { activityInbox, parseSeenSessions, markSessionSeen } = require('../../out/core/agent-board/sessionInbox.js');
    const seen = parseSeenSessions(undefined, 1000);
    assert.deepEqual(seen, { since: 1000, seen: {} });
    const inbox = activityInbox([
        { id: 'old', label: 'Old', updatedAt: 500, live: false },
        { id: 'new', label: 'New', updatedAt: 2000, live: false },
        { id: 'live', label: 'Live', updatedAt: 3000, live: true },
    ], seen);
    assert.deepEqual(inbox.map((session) => [session.id, session.status, session.unread]), [['old', 'idle', false], ['new', 'idle', true], ['live', 'running', false]]);
    assert.equal(nextNeedingInput(inbox, null).id, 'new');
    const after = markSessionSeen(seen, 'new', 2500);
    assert.equal(activityInbox([{ id: 'new', label: 'New', updatedAt: 2000, live: false }], after)[0].unread, false);
    assert.deepEqual(parseSeenSessions({ since: 7, seen: { a: 1, b: 'x' } }, 99), { since: 7, seen: { a: 1 } });
    assert.deepEqual(Object.keys(markSessionSeen({ since: 0, seen: { a: 1, b: 2 } }, 'c', 3, 2).seen), ['c', 'b']);
});
