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
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');

const components = path.resolve(__dirname, '..', '..', 'templates', 'components');
const sandbox = vm.createContext({});
vm.runInContext(readAssembledRuntime('common', 'codexrCommonRuntime.js'), sandbox);
vm.runInContext(fs.readFileSync(path.join(components, 'codexr/agent-chat/codexrAgentChatRuntime.js'), 'utf8'), sandbox);
const runtime = sandbox.CodeXRAgentChatRuntime;
const chat = runtime.__testing;
const { buttonAt } = sandbox.CodeXRCommonRuntime.canvasPanel;
const plain = (value) => JSON.parse(JSON.stringify(value));
/** Every letter a tenth of a metre wide. */
const measure = (text) => Array.from(text).length / 10;

test('without a document it mounts nothing', () => {
    assert.equal(runtime.mount(), false);
    assert.deepEqual(plain(runtime.getState().messages), []);
});

/** What a message says once laid out: its words line by line. */
const linesOf = (markdown, width = 4) => {
    const lines = new Map();
    for (const mark of chat.layoutMarkdown(markdown, width, measure).marks.filter(({ kind }) => kind === 'text')) {
        const y = mark.y.toFixed(3);
        lines.set(y, (lines.get(y) ?? []).concat(mark));
    }
    return [...lines.values()].map((marks) => marks.sort((one, other) => one.x - other.x).map(({ text }) => text).join(''));
};
const styled = (markdown) => plain(chat.inlineRuns(markdown)).map(({ text, ...style }) => [text, Object.keys(style).join('+')]);

test('bold, italic, code and links are styles, not marks; what only looks like them is left alone', () => {
    assert.deepEqual(styled('I changed **two *big* files**, see [the `parser`](src/parser_(1).ts) and ~~no~~ `a | **b**`.'), [
        ['I changed ', ''], ['two ', 'bold'], ['big', 'bold+italic'], [' files', 'bold'], [', see ', ''], ['the ', 'link'], ['parser', 'link+code'], [' and ', ''], ['no', 'strike'], [' ', ''], ['a | **b**', 'code'], ['.', ''],
    ]);
    for (const text of ['snake_case_name and __init__.py', '2 * 3 * 4 and a*b*c', '**never closed', 'an [array](', '5 ~ 6']) {
        assert.equal(chat.inlineRuns(text).map((run) => run.text).join(''), text.replace('__init__', text.includes('__init__.') ? 'init' : ''), text);
    }
    assert.deepEqual(styled('\\*as it is\\*').map(([text, style]) => text + style).join(''), '*as it is*');
});

test('titles, lists, tasks, quotes and rules are blocks', () => {
    const blocks = plain(chat.parseMarkdown('## How it is\nText\n\n\n- one\n  1. nested\n- [x] done\n> said\n\n---'));
    assert.deepEqual(blocks.map((block) => [block.type, block.level ?? block.mark ?? null, block.mark ?? null]), [
        ['title', 2, null], ['text', null, null], ['gap', null, null], ['item', 0, '\u2022'], ['item', 1, '1.'], ['item', 0, '\u2611'], ['quote', null, null], ['gap', null, null], ['rule', null, null],
    ]);
    assert.deepEqual(linesOf('# Done\n- one\n- two'), ['Done', '\u2022one', '\u2022two']);
});

test('a code block keeps its spaces and its marks, also when the message was cut inside it', () => {
    assert.deepEqual(plain(chat.parseMarkdown('```js\nif (a) {\n  **b**\n}\n```\nBye')), [{ type: 'code', lines: ['if (a) {', '  **b**', '}'] }, { type: 'text', runs: [{ text: 'Bye' }] }]);
    assert.deepEqual(plain(chat.parseMarkdown('```\nnever closed')), [{ type: 'code', lines: ['never closed'] }]);
    assert.deepEqual(linesOf('```\n  indented\n```'), ['  indented']);
});

const TABLE = '| Carpeta | Lenguaje | Contenido |\n|---|:---:|---:|\n| backend/ | Python | Modelos, almacenamiento en **JSON** y API HTTP |\n| web/ | a \\| b |';

test('a table is a table: its columns line up, inside the panel, and no pipes or dashes are left', () => {
    const [table] = chat.parseMarkdown(TABLE);
    assert.deepEqual([table.type, plain(table.align), table.rows.length, table.rows[2].length], ['table', ['left', 'center', 'right'], 3, 3]);
    assert.equal(table.rows[2][1][0].text, 'a | b');
    for (const width of [4.4, 3.6]) {
        const { marks, width: used } = chat.layoutMarkdown(TABLE, width, measure);
        const texts = marks.filter((mark) => mark.kind === 'text');
        assert.equal(texts.some((mark) => /^\||---/.test(mark.text)), false);
        assert.equal(texts.find((mark) => mark.text === 'Carpeta').x, texts.find((mark) => mark.text === 'web/').x);
        assert.ok(used <= width + 1e-9 && marks.every((mark) => mark.x >= 0 && mark.x + mark.width <= width + 1e-9), `inside ${width}`);
    }
    assert.equal(chat.parseMarkdown('a | b\nplain').some((block) => block.type === 'table'), false);
});

test('a table with too many columns for the panel reads row by row, each value with its title', () => {
    const wide = `|${'abcdefghij'.split('').join('|')}|\n|${'-|'.repeat(10)}\n|${'0123456789'.split('').join('|')}|`;
    assert.deepEqual(linesOf(wide, 4).slice(0, 2), ['a: 0', 'b: 1']);
});

test('columns share the room: what they ask for, else more for the ones with more to say', () => {
    assert.deepEqual(plain(chat.columnWidths([1, 2], [1, 1], 4)), [1, 2]);
    assert.deepEqual(plain(chat.columnWidths([1, 5], [1, 1], 4)), [1, 3]);
    assert.deepEqual(plain(chat.columnWidths([4, 4], [3, 3], 4)), [2, 2]);
});

test('lines fit the bubble, and a word longer than a line is broken', () => {
    const wrap = (text, width) => plain(chat.wrapRuns([{ text }], width, measure, 0.16)).map((line) => line.parts.map((part) => part.text).join(''));
    assert.deepEqual(wrap('one two three\n\nabcdefghijkl', 0.7), ['one two', 'three', '', 'abcdefg', 'hijkl']);
    for (const line of wrap('\u{1F600}'.repeat(9), 0.4)) { assert.ok(measure(line) <= 0.4 + 1e-9); }
    assert.deepEqual(plain(chat.wrapRuns(chat.inlineRuns('a **b**, c'), 9, measure, 0.16))[0].parts.map((part) => part.text), ['a', ' ', 'b', ', c'], 'the comma stays with its word');
});

test('a very long line of open marks does not hold the page', () => {
    const started = Date.now();
    for (const mark of ['*', '**a ', '_a ', '[', '`', '~~a ', '|', '- ']) { chat.layoutMarkdown(mark.repeat(4000 / mark.length), 4, measure); }
    assert.ok(Date.now() - started < 2000);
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

test('on a phone held upright the person is turned just enough to have the panel in the view', () => {
    assert.equal(chat.turnToFit(-0.2, 0.3, 0.35), 0, 'it is already');
    assert.ok(Math.abs(chat.turnToFit(-0.2, 0.4, 0.35) - 0.1) < 1e-9, 'both fit: centred');
    assert.ok(Math.abs(chat.turnToFit(-0.4, 0.6, 0.35) - 0.25) < 1e-9, 'too wide: its right side is in');
});

test('a press finds the button under it, and only one that does something now', () => {
    const design = { width: 3.4, height: 3.6 };
    const at = (control) => ({ x: (control.x + (control.width / 2)) / design.width, y: 1 - ((control.y + (control.height / 2)) / design.height) });
    const all = chat.controlsOf(design, { up: true, down: false }, { pending: 2, canType: true });
    assert.deepEqual(plain(all.map((control) => [control.id, buttonAt(all, design.width, design.height, at(control))])), [['down', null], ['up', 'up'], ['next', 'next'], ['type', 'type']]);
    assert.equal(buttonAt(all, design.width, design.height, { x: 0.5, y: 0.5 }), null);
    assert.deepEqual(plain(chat.controlsOf(design, { up: false, down: false }, { pending: 0 }).map((control) => control.id)), ['down', 'up']);
});

test('the words being said now are a draft until they are in the conversation; anything odd from the room is left out', () => {
    assert.equal(chat.draftOf({ draft: 'said before' }), null);
    assert.deepEqual(plain(chat.draftOf({ listening: true, draft: 'Run the' })), { stage: 'listening', text: 'Run the' });
    assert.deepEqual(plain(chat.draftOf({ sending: true })), { stage: 'sending', text: '' });
    assert.deepEqual(plain(chat.cleanEntries([null, { text: 3 }, { text: '' }, { text: 'Hi', who: 'boss' }])), [{ id: '', who: 'agent', name: '', text: 'Hi', at: 0, final: true, typed: false }]);
    assert.deepEqual(plain(chat.cleanEntries('x')), []);
});

/** The panel with a canvas that only writes down what is drawn on it; `entries` are the room's. */
function drawnPanel(entries, more = {}) {
    const texts = [];
    const ctx = new Proxy({ measureText: (text) => ({ width: Array.from(text).length * 10 }) }, { get: (target, key) => target[key] ?? (() => {}) });
    ctx.fillText = (text) => texts.push({ text, align: ctx.textAlign, direction: ctx.direction });
    const saved = [];
    ctx.save = () => saved.push(ctx.textAlign);
    ctx.restore = () => { ctx.textAlign = saved.pop(); };
    Object.assign(chat.state, {
        client: null, receivedAt: Date.now(), agent: { label: 'Claude Code' }, draft: null, readingAt: 0, pending: 0, scroll: 0, follow: true, stay: null, unseen: false, view: null, drawnKey: '',
        design: { width: 3.4, height: 3.6 }, panel: { ctx, paint: (_buttons, draw) => draw() }, ...more,
    });
    const panel = {
        texts, state: chat.state,
        show(list) { chat.applyEntity({ entries: list }); chat.render(); return panel; },
        /** The first bubble whose message has this text. */
        bubble: (text) => chat.state.view.layout.bubbles.find(({ message: { text: whole } }) => whole === text),
        end: () => chat.state.view.layout.height - chat.state.view.room,
    };
    return panel.show(entries);
}
const said = (who, text, at, more) => ({ id: `m${at}`, who, name: who, text, at: Date.now() + at, ...more });
const LONG = Array.from({ length: 40 }, (_, index) => `Step ${index}.\n`).join('\n');

test('a wheel turned where there is nothing to scroll, or sideways, does not stop the panel from keeping up', () => {
    const panel = drawnPanel([said('person', 'Hi', 1)]);
    chat.scrollBy(-0.6);
    assert.equal(panel.state.follow, true, 'everything fits: it is at the end whichever way the wheel turns');
    panel.show([said('person', 'Hi', 1), said('agent', LONG, 2), said('agent', 'Done', 3)]);
    assert.ok(Math.abs(panel.state.scroll - panel.end()) < 1e-9);
    chat.scrollBy(0);
    assert.equal(panel.state.follow, true, 'a swipe to the side');
    chat.scrollBy(-0.005);
    assert.equal(panel.state.follow, false, 'the least step back is a step back');
});

test('the end of a long answer can be read: the panel stays there until something new comes', () => {
    const before = [said('person', 'Hi', 1), said('agent', LONG, 2)];
    const panel = drawnPanel([before[0], { ...before[1], id: 'working', final: false }]);
    assert.equal(panel.state.scroll, panel.bubble(LONG).top, 'a long answer opens at its start');
    for (let step = 0; step < 20 && chat.state.view.controls[0].on; step += 1) { chat.press('down'); }
    assert.ok(Math.abs(panel.state.scroll - panel.end()) < 1e-9);
    panel.show(before);
    assert.ok(Math.abs(panel.state.scroll - panel.end()) < 1e-9, 'the same words, now as the answer');
    chat.state.readingAt = before[1].at;
    chat.render();
    assert.ok(Math.abs(panel.state.scroll - panel.end()) < 1e-9, 'also while that answer is read aloud');
    chat.state.readingAt = 0;
    chat.render();
    assert.ok(Math.abs(panel.state.scroll - panel.end()) < 1e-9, 'and after');
    panel.show([...before, said('agent', `${LONG}Bye`, 3)]);
    assert.equal(panel.state.scroll, panel.bubble(`${LONG}Bye`).top, 'the next one is followed, from its start');
    chat.scrollBy(99);
    chat.state.readingAt = before[1].at;
    chat.render();
    assert.equal(panel.state.scroll, panel.bubble(LONG).top, 'reading another message aloud goes to it');
});

test('a long message of a chat still at work is read from its start, not from the "is working" under it', () => {
    const panel = drawnPanel([said('person', 'Hi', 1), said('agent', LONG, 2, { final: false })]);
    assert.equal(chat.state.view.layout.bubbles.at(-1).message.status, true);
    assert.equal(panel.state.scroll, panel.bubble(LONG).top);
    panel.show([said('person', 'Hi', 1), said('agent', 'On it', 2, { final: false })]);
    assert.equal(panel.state.scroll, Math.max(0, panel.end()), 'a short one still shows the end');
    panel.show([said('person', LONG, 3)]);
    assert.ok(Math.abs(panel.state.scroll - panel.end()) < 1e-9, 'under what the person said, it is the news');
});

test('the name over a person\'s message ends at its right edge instead of running out of the panel', () => {
    const { texts } = drawnPanel([said('person', 'Hi', 1, { name: 'Maximiliano' }), said('agent', 'Hello', 2, { name: 'Claude' })]);
    assert.deepEqual(texts.filter(({ text }) => ['Maximiliano', 'Claude'].includes(text)).map(({ align }) => align), ['right', 'left']);
});

test('"is working" goes when the chat closes in the middle of its turn; a guest, who never sees the chat itself, keeps it', () => {
    const working = () => chat.state.view.layout.bubbles.some(({ message: { status } }) => status);
    const entries = [said('person', 'Hi', 1)];
    try {
        sandbox.location = { hostname: 'localhost' };
        drawnPanel(entries);
        assert.equal(working(), true);
        drawnPanel(entries, { agent: null });
        assert.equal(working(), false, 'closed');
        sandbox.CodeXRAgentFlowRuntime = { representedChat: () => ({ working: true }) };
        drawnPanel(entries, { agent: null });
        assert.equal(working(), true, 'a chat on the table that takes no words may be working all the same');
        delete sandbox.CodeXRAgentFlowRuntime;
        sandbox.location = { hostname: '192.168.1.20' };
        drawnPanel(entries, { agent: null });
        assert.equal(working(), true, 'a guest');
    } finally {
        delete sandbox.location;
        delete sandbox.CodeXRAgentFlowRuntime;
    }
});

test('one very long word in a table does not leave the other columns without room', () => {
    assert.deepEqual(plain(chat.columnWidths([1, 9, 1], [1, 9, 0.5], 4)), [1, 2.5, 0.5]);
    const path = 'apps/vscode-extension/templates/components/codexr/agent-chat/runtime.js';
    const lines = linesOf(`| File | Notes |\n|---|---|\n| ${path} | several words here |`, 4);
    for (const word of ['Notes', 'several', 'words', 'here']) { assert.ok(lines.some((line) => line.includes(word)), `${word} is whole`); }
});

test('a line of code breaks where its letters end, also with letters twice as wide, and an emoji stays whole', () => {
    const wide = (text) => Array.from(text).reduce((sum, letter) => sum + (letter.codePointAt(0) > 0x2000 ? 0.2 : 0.1), 0);
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    for (const line of ['\u6f22'.repeat(60), family.repeat(20), 'x'.repeat(90)]) {
        const drawn = chat.layoutMarkdown(`\`\`\`\n${line}\n\`\`\``, 4, wide).marks.filter(({ kind }) => kind === 'text').map(({ text }) => text);
        assert.equal(drawn.join(''), line);
        for (const text of drawn) { assert.ok(wide(text) <= 3.8 + 1e-9, `${wide(text)} m`); }
        assert.ok(line[0] !== family[0] || drawn.every((text) => text.length % family.length === 0), 'whole');
    }
});

test('what a person typed keeps its indentation and its spaces', () => {
    const { texts } = drawnPanel([said('person', 'def f(x):\n    if x:\n\treturn  1', 1)]);
    const drawn = texts.map(({ text }) => text.replace(/\u00a0/g, ' '));
    for (const line of ['def f(x):', '    if x:', '    return  1']) { assert.ok(drawn.includes(line), JSON.stringify([line, drawn])); }
    const long = drawnPanel([said('person', `${'word '.repeat(60)}   end`, 1)]);
    assert.ok(long.bubble(`${'word '.repeat(60)}   end`).marks.length > 5, 'it still wraps');
});

test('Arabic and Hebrew go from right to left also when a line changes style, and the Latin words in them do not', () => {
    // "\u05e9\u05dc\u05d5\u05dd" and "\u05e2\u05d5\u05dc\u05dd" are Hebrew words of four letters.
    const [one, two] = ['\u05e9\u05dc\u05d5\u05dd', '\u05e2\u05d5\u05dc\u05dd'];
    const placed = (markdown) => chat.layoutMarkdown(markdown, 4, measure).marks.map(({ text, x, width, style }) => [text, Number(x.toFixed(2)), Number((x + width).toFixed(2)), Boolean(style.rtl)]);
    assert.deepEqual(plain(placed(`${one} **${two}**`)), [[one, 0.5, 0.9, true], [' ', 0.4, 0.5, true], [two, 0, 0.4, true]]);
    assert.deepEqual(plain(placed(`${one} foo \`bar\``)), [[`${one} `, 0.7, 1.2, true], ['foo', 0, 0.3, false], [' ', 0.3, 0.4, false], ['bar', 0.4, 0.7, false]], 'Latin words keep their own order');
    assert.deepEqual(plain(placed(`${one} ${two}\n\nfoo **${one}** bar`)), [[`${one} ${two}`, 0, 0.9, true], ['foo', 0, 0.3, false], [' ', 0.3, 0.4, false], [one, 0.4, 0.8, false], [' ', 0.8, 0.9, false], ['bar', 0.9, 1.2, false]], 'a line that starts in Latin is left as it was');
    const lines = chat.layoutMarkdown(`${two} `.repeat(12).trim(), 4, measure).marks;
    assert.equal(new Set(lines.map(({ x, width }) => (x + width).toFixed(3))).size, 1, 'its lines end together on the right');
    const { texts } = drawnPanel([said('person', one, 1), said('agent', 'Hello', 2)]);
    assert.deepEqual([one, 'Hello'].map((text) => texts.find((drawn) => drawn.text === text).direction), ['rtl', 'ltr']);
});

test('commands, sums and names with a number keep their order inside Arabic or Hebrew', () => {
    const one = '\u05e9\u05dc\u05d5\u05dd';
    const read = (marks) => marks.filter(({ kind }) => kind === 'text').sort((a, b) => a.y - b.y || a.x - b.x).map(({ text }) => text).join('').replace(/ +/g, ' ').trim();
    const seen = (markdown) => read(chat.layoutMarkdown(markdown, 8, measure).marks);
    assert.equal(seen(`${one} \`npm run build && npm test\` ${one}`), `${one} npm run build && npm test ${one}`);
    assert.equal(seen(`${one} \`x = 1 + 2\` ${one}`), `${one} x = 1 + 2 ${one}`);
    assert.equal(seen(`${one} React 19 + Vite 8 ${one}`), `${one}React 19 + Vite 8${one} `.trim());
    // Each line of what a person typed has its own direction.
    const { marks } = chat.layoutMessages([{ who: 'person', text: `${one}\ngit log -5 | head -3`, name: 'x', note: '' }], 8, measure).bubbles[0];
    const typed = marks.filter(({ text }) => text && text.includes('git'));
    assert.deepEqual(plain(typed.map(({ text, style }) => [text, Boolean(style.rtl)])), [['git log -5 | head -3', false]]);
});
