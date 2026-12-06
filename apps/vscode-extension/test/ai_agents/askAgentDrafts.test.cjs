const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
    draftForLine, draftForTopHotspot, expandLibraryPrompt, nextPromptDrafts, parseAskAboutFunctionArgs, promptFileNames, promptLibraryFrom,
    relativeToRoot, selectionValue,
} = require('../../out/features/ai-agents/services/askAgentDrafts.js');
const { hotspotListText, topHotspots } = require('../../out/core/agent-prompts/hotspotPrompt.js');

// #536 (O33): the VS Code adapters of "Ask agent" (#514) and the prompt
// library (#528) only call the shared core; these are their pure parts.

const root = path.resolve('/work/project');
const files = [
    { path: 'src/a.ts', functions: [{ name: 'outer', lineStart: 1, lineEnd: 40, lineCount: 30, complexity: 4, parameters: 2 }, { name: 'inner', lineStart: 10, lineEnd: 20, lineCount: 8, complexity: 2, parameters: 0 }] },
    { path: 'src/b.ts', functions: [{ name: 'parseConfig', lineStart: 12, lineEnd: 88, lineCount: 64, complexity: 27, parameters: 3 }] },
];
const measured = { snapshot: { root, files, measuredAt: 0 }, thresholds: { complexity: 10, lines: 50, parameters: 5 } };
const empty = { snapshot: null, thresholds: measured.thresholds };

test('command arguments: a CodeLens passes (uri, line[, intent]); a menu\'s Uri object is ignored', () => {
    assert.deepEqual(parseAskAboutFunctionArgs(['file:///a.ts', 12, 'tests']), { uri: 'file:///a.ts', line: 12, intent: 'tests' });
    assert.deepEqual(parseAskAboutFunctionArgs([{ scheme: 'file' }]), { uri: undefined, line: undefined, intent: undefined });
    assert.deepEqual(parseAskAboutFunctionArgs(['', 0, 'delete-everything']), { uri: undefined, line: undefined, intent: undefined });
    assert.equal(parseAskAboutFunctionArgs(['x', 2.5]).line, undefined);
});

test('a file maps to the analysed root with forward slashes, and nothing outside it does', () => {
    assert.equal(relativeToRoot(root, path.join(root, 'src', 'b.ts')), 'src/b.ts');
    assert.equal(relativeToRoot(root, path.resolve('/work/other/b.ts')), null);
    assert.equal(relativeToRoot(root, root), null);
});

test('"Ask agent" from a line drafts the core prompt about the innermost function, with the limits', () => {
    const draft = draftForLine(measured, 'src/a.ts', 15, 'explain');
    assert.equal(draft.target.name, 'inner');
    assert.match(draft.text, /^Explain what the function `inner` in `src\/a\.ts` \(lines 10-20\) does\./);
    assert.match(draft.text, /CCN\): 2 \(limit 10\)/);
    assert.equal(draftForLine(measured, 'src/a.ts', 41), null);
    assert.equal(draftForLine(measured, 'src/c.ts', 1), null);
    assert.equal(draftForLine(empty, 'src/a.ts', 15), null);
});

test('"Ask agent" about the top hotspot picks the most complex function, defaulting to refactor', () => {
    const draft = draftForTopHotspot(measured);
    assert.equal(draft.target.name, 'parseConfig');
    assert.match(draft.text, /^Refactor the function `parseConfig`/);
    assert.match(draft.text, /CCN\): 27 \(over the limit of 10\)/);
    assert.equal(draftForTopHotspot(empty), null);
});

test('the core lists the hotspots for {{hotspots}}, hottest first', () => {
    assert.deepEqual(topHotspots(files, 2).map((target) => target.name), ['parseConfig', 'outer']);
    assert.equal(hotspotListText(files, 1), '- `parseConfig` in `src/b.ts` (lines 12-88): CCN 27, NLOC 64, 3 parameters');
    assert.equal(hotspotListText([]), '');
});

test('the library reads only .md files, merges them over the built-in prompts and skips invalid ones', () => {
    assert.deepEqual(promptFileNames([
        { name: 'b.md', isFile: true }, { name: 'a.MD', isFile: true }, { name: 'notes.txt', isFile: true }, { name: 'dir.md', isFile: false },
    ]), ['a.MD', 'b.md']);
    const library = promptLibraryFrom([
        { name: 'review.md', text: '---\nname: xr-review-turn\ndescription: Ours\n---\nLook at {{diff}} and {{selection}}' },
        { name: 'bad name!.md', text: 'body' },
        { name: 'empty.md', text: '---\nname: empty\n---\n' },
    ]);
    assert.deepEqual(library.map((prompt) => prompt.name), ['xr-refactor-hotspot', 'xr-review-turn']);
    const review = library.find((prompt) => prompt.name === 'xr-review-turn');
    assert.equal(review.source, 'project');
    assert.equal(review.file, '.codexr/prompts/review.md');
    assert.deepEqual(review.placeholders, ['diff', 'selection']);
});

test('placeholder values fit the budget, empty ones get the core note, the extra input is appended', () => {
    const prompt = promptLibraryFrom([{ name: 'p.md', text: 'A {{diff}} B {{selection}}' }]).find((candidate) => candidate.name === 'p');
    const text = expandLibraryPrompt(prompt, { diff: 'x'.repeat(100), selection: '' }, 'and be brief', 100);
    assert.match(text, /^A x{50}\n\.\.\. \(truncated to fit the context budget\) B \(nothing is selected in the editor\)\n\nand be brief$/);
});

test('{{selection}} says where the text is and fences it past any backticks inside', () => {
    assert.equal(selectionValue('src/a.ts', 3, 4, 'a\r\nb'), '`src/a.ts` (lines 3-4):\n```\na\nb\n```');
    assert.equal(selectionValue('src/a.ts', 3, 3, 'x ```` y'), '`src/a.ts` (line 3):\n`````\nx ```` y\n`````');
    assert.equal(selectionValue('src/a.ts', 3, 3, '   '), '');
});

test('Suggest next prompts (#586): the active file\'s hotspots first, then the project\'s, drafted by the shared core', () => {
    const drafts = nextPromptDrafts(measured, 'src/a.ts');
    assert.deepEqual(drafts.map((draft) => [draft.target.name, draft.inActiveFile]), [['outer', true], ['parseConfig', false], ['outer', true]]);
    assert.equal(drafts[0].label, 'Simplify `outer()` in a.ts: a hotspot with cyclomatic complexity 4');
    assert.match(drafts[1].label, /^Simplify `parseConfig\(\)` in b\.ts: a hotspot with cyclomatic complexity 27 \(limit 10\)$/);
    assert.match(drafts[2].text, /^Add unit tests for the function `outer`/);
    assert.deepEqual(nextPromptDrafts(measured).map((draft) => draft.target.name), ['parseConfig', 'outer', 'parseConfig']);
    assert.deepEqual(nextPromptDrafts(empty), []);
});
