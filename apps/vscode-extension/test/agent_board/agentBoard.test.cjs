const test = require('node:test');
const assert = require('node:assert/strict');
const { groupBoard, boardColumnOf, latestStep, boardMove } = require('../../out/core/agent-board/agentBoard.js');

// #530: the agent board's model lives in the core so this extension's chat can reuse it (the IDE tests it in depth).
test('the core groups chats into board columns, newest first (#530)', () => {
    const at = (minute) => `2026-12-05T10:${String(minute).padStart(2, '0')}:00.000Z`;
    const columns = groupBoard([
        { id: 'a', title: 'A', status: 'awaiting', unread: true, updatedAt: at(1) },
        { id: 'b', title: 'B', status: 'running', unread: false, updatedAt: at(2) },
        { id: 'c', title: 'C', status: 'idle', unread: true, updatedAt: at(3) },
        { id: 'd', title: 'D', status: 'idle', unread: true, updatedAt: at(4) },
        { id: 'e', title: 'E', status: 'error', unread: false, updatedAt: at(5) },
    ]);
    assert.deepEqual(columns.map((column) => [column.id, column.cards.map((card) => card.id)]), [['approval', ['a']], ['working', ['b']], ['done', ['d', 'c']], ['error', []], ['idle', ['e']]]);
    assert.equal(boardColumnOf({ status: 'error', unread: true }), 'error');
});

test('the core names the latest step and moves among cards (#530)', () => {
    assert.deepEqual(latestStep([{ kind: 'tool', id: 't', title: 'Read a.ts', status: 'in_progress' }]), { kind: 'tool', text: 'Read a.ts' });
    assert.deepEqual(boardMove('ArrowRight', { column: 0, row: 3 }, [4, 0, 2]), { column: 2, row: 1 });
});
