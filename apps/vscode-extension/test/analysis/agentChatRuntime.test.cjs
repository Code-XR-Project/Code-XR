/**
 * #1202: the panel of the conversation beside the shared screen, its pure
 * parts. The panel itself is checked in Chromium by
 * `test/runners/run-agent-call-harness.cjs --chat`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.resolve(__dirname, '..', '..', 'templates', 'components', 'codexr', 'agent-chat', 'codexrAgentChatRuntime.js');
const sandbox = {};
vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox);
const runtime = sandbox.CodeXRAgentChatRuntime;
const chat = runtime.__testing;
const plain = (value) => JSON.parse(JSON.stringify(value));
/** Every letter a tenth of a metre wide. */
const measure = (text) => Array.from(text).length / 10;

test('without a document it mounts nothing', () => {
    assert.equal(runtime.mount(), false);
    assert.deepEqual(plain(runtime.getState().messages), []);
});

test('Markdown reads as text: lists and paragraphs stay, marks go, a code block is only named', () => {
    assert.equal(chat.plainText('## Done\n\nI changed **two** files, see [the parser](src/parser.ts) and `run()`:\n\n- one\n* _two_\n\n```js\nlet a = 1;\n```\nBye.', 'Code'),
        'Done\n\nI changed two files, see the parser and run():\n\n\u2022 one\n\u2022 two\n\n[Code]\nBye.');
    assert.equal(chat.plainText('```\nnever closed', 'Code'), '[Code]');
    assert.equal(chat.plainText('snake_case_name and 2 * 3 * 4', 'Code'), 'snake_case_name and 2 * 3 * 4');
});

test('lines fit the bubble, and a word longer than a line is broken', () => {
    assert.deepEqual(plain(chat.wrapText('one two three\n\nabcdefghijkl', 0.7, measure)), ['one two', 'three', '', 'abcdefg', 'hijkl']);
    for (const line of chat.wrapText('\u{1F600}'.repeat(9), 0.4, measure)) { assert.ok(measure(line) <= 0.4); }
});

const message = (who, text, at, name = who) => ({ who, text, at, name, note: '' });

test('the person\'s messages are on the right and the chat\'s on the left, one under the other, named once in a row', () => {
    const { bubbles, height } = chat.layoutMessages([message('person', 'Hi', 1), message('agent', 'Hello', 2), message('agent', 'More', 3)], 3.4, measure);
    assert.ok(bubbles[0].x + bubbles[0].width > 3.2 && bubbles[0].x > 1.7);
    assert.ok(bubbles[1].x < 0.2);
    assert.deepEqual(bubbles.map((bubble) => bubble.label), ['person', 'agent', '']);
    assert.ok(bubbles[0].y + bubbles[0].height < bubbles[1].top && bubbles[1].y + bubbles[1].height < bubbles[2].y);
    assert.ok(height > bubbles[2].y + bubbles[2].height);
});

test('it follows the end, but a long answer, and the one being read, from its start', () => {
    const messages = [message('person', 'Hi', 1), message('agent', 'word '.repeat(400).trim(), 2), message('agent', 'word '.repeat(400).trim(), 3)];
    const layout = chat.layoutMessages(messages, 3.4, measure);
    assert.equal(chat.followScroll(layout, 3, 0), layout.bubbles[2].top);
    assert.equal(chat.followScroll(layout, 3, 2), layout.bubbles[1].top);
    const short = chat.layoutMessages(messages.slice(0, 1), 3.4, measure);
    assert.equal(chat.followScroll(short, 3, 0), 0);
    assert.equal(chat.followScroll(chat.layoutMessages([], 3.4, measure), 3, 0), 0);
});

test('a press finds the button under it, and only one that does something now', () => {
    const design = { width: 3.4, height: 3.6 };
    const at = (control) => ({ x: (control.x + (control.width / 2)) / design.width, y: 1 - ((control.y + (control.height / 2)) / design.height) });
    const all = chat.controlsOf(design, { canUp: true, canDown: false, pending: 2, canType: true });
    assert.deepEqual(plain(all.map((control) => [control.id, chat.controlAt(all, design, at(control))])), [['down', null], ['up', 'up'], ['next', 'next'], ['type', 'type']]);
    assert.equal(chat.controlAt(all, design, { x: 0.5, y: 0.5 }), null);
    assert.deepEqual(plain(chat.controlsOf(design, { pending: 0 }).map((control) => control.id)), ['down', 'up']);
});

test('the words being said now are a draft until they are in the conversation; anything odd from the room is left out', () => {
    assert.equal(chat.draftOf({ draft: 'said before' }), null);
    assert.deepEqual(plain(chat.draftOf({ listening: true, draft: 'Run the' })), { stage: 'listening', text: 'Run the' });
    assert.deepEqual(plain(chat.draftOf({ sending: true })), { stage: 'sending', text: '' });
    assert.deepEqual(plain(chat.cleanEntries([null, { text: 3 }, { text: '' }, { text: 'Hi', who: 'boss' }])), [{ id: '', who: 'agent', name: '', text: 'Hi', at: 0, final: true }]);
    assert.deepEqual(plain(chat.cleanEntries('x')), []);
});
