const test = require('node:test');
const assert = require('node:assert/strict');
const q = require('../../out/core/agent-prompts/messageQueue.js');
const side = require('../../out/core/agent-prompts/sideQuestion.js');

// #943 (M2): the queue rules behind the IDE's queued-message cards (the extension gets them with its chat, #216).
const m = (id, text = id) => ({ id, text, payload: null });
const ids = (queue) => queue.map((item) => item.id + (item.now ? '!' : ''));

test('queued messages keep their order; edit keeps the position, an empty edit or Remove drops it', () => {
    let queue = q.enqueue(q.enqueue(q.enqueue([], m('a')), m('b')), m('c'));
    assert.deepEqual(ids(queue), ['a', 'b', 'c']);
    queue = q.editQueued(queue, 'b', 'better b');
    assert.deepEqual(ids(queue), ['a', 'b', 'c']);
    assert.equal(queue[1].text, 'better b');
    assert.deepEqual(ids(q.editQueued(queue, 'b', '   ')), ['a', 'c']);
    assert.deepEqual(ids(q.removeQueued(queue, 'a')), ['b', 'c']);
    assert.deepEqual(ids(q.editQueued(queue, 'zzz', 'x')), ['a', 'b', 'c']);
    assert.deepEqual(ids(q.enqueue(queue, m('a', 'again'))), ['b', 'c', 'a']);
});

test('Send now steers when the agent can, interrupts otherwise, and is a plain send when nothing runs', () => {
    assert.equal(q.sendNowStrategy({ running: false, canSteer: true }), 'send');
    assert.equal(q.sendNowStrategy({ running: true, canSteer: true }), 'steer');
    assert.equal(q.sendNowStrategy({ running: true, canSteer: false }), 'interrupt');
});

test('Send now by interrupting puts the message first, after earlier Send now presses; the rest keeps its order', () => {
    let queue = [m('a'), m('b'), m('c')];
    assert.equal(q.interruptPending(queue), false);
    queue = q.promoteForInterrupt(queue, queue[2]);
    assert.deepEqual(ids(queue), ['c!', 'a', 'b']);
    queue = q.promoteForInterrupt(queue, m('typed'));
    assert.deepEqual(ids(queue), ['c!', 'typed!', 'a', 'b']);
    assert.equal(q.interruptPending(queue), true);
    const next = q.nextToSend(queue);
    assert.equal(next.message.id, 'c');
    assert.deepEqual(ids(next.rest), ['typed!', 'a', 'b']);
    assert.equal(q.nextToSend([]), null);
    const taken = q.takeQueued([m('a'), m('b'), m('c')], 'b');
    assert.deepEqual([taken.message.id, ids(taken.rest)], ['b', ['a', 'c']]);
    assert.equal(q.takeQueued([], 'b'), null);
    assert.equal(q.queuedPreview('  one\n two  '), 'one two');
    assert.equal(q.queuedPreview('x'.repeat(200), 20).length, 20);
});

// #592 (D8): the side-question rules.
test('a side question picks the read-only mode, refuses every permission and quotes the answer for the chat', () => {
    assert.equal(side.readOnlyModeId([{ id: 'default' }, { id: 'acceptEdits' }, { id: 'plan', name: 'Plan Mode' }]), 'plan');
    assert.equal(side.readOnlyModeId([{ id: 'auto' }, { id: 'ro', name: 'Read-only' }]), 'ro');
    assert.equal(side.readOnlyModeId([{ id: 'default' }, { id: 'yolo' }]), null);
    assert.match(side.sideQuestionPrompt('  Which file is the hotspot? '), /Do not edit[\s\S]*Side question: Which file is the hotspot\?$/);
    assert.equal(side.refusalOption([{ optionId: 'y', kind: 'allow_once' }, { optionId: 'nn', kind: 'reject_always' }, { optionId: 'n', kind: 'reject_once' }]), 'n');
    assert.equal(side.refusalOption([{ optionId: 'nn', kind: 'reject_always' }]), 'nn');
    assert.equal(side.refusalOption([{ optionId: 'y', kind: 'allow_once' }]), null);
    assert.equal(side.sideAnswerInsertion('Why?\n', 'Because.\n\nReally.'), 'Side question: Why?\n\n> Because.\n>\n> Really.\n');
    assert.equal(side.validSideQuestion('  '), false);
    assert.equal(side.validSideQuestion('x'.repeat(side.MAX_SIDE_QUESTION + 1)), false);
    assert.equal(side.validSideQuestion('ok'), true);
});
