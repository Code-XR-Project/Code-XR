const test = require('node:test');
const assert = require('node:assert/strict');
const { parseContextMention, findContextMentions, fitContextBlocks, checkPromptImage } = require('../../out/core/agent-prompts/contextMentions.js');
const { parsePromptFile, matchPromptCommand, expandPrompt, mergePromptLibrary, BUILTIN_PROMPTS } = require('../../out/core/agent-prompts/promptLibrary.js');

// #522 / #528: the composer's mentions and the prompt library live in the core so this extension's chat can reuse them (the IDE tests them in depth).
test('the core parses context mentions and keeps context blocks within the budget (#522)', () => {
    assert.deepEqual(parseContextMention('@metrics:src\\a.ts'), { kind: 'metrics', argument: 'src/a.ts' });
    assert.equal(parseContextMention('@metrics:../a.ts'), null);
    assert.deepEqual(findContextMentions('check @hotspots, @diff and mail@terminal').map((mention) => mention.kind), ['hotspots', 'diff']);
    const blocks = fitContextBlocks([{ label: '@diff', body: 'x'.repeat(1000) }], 500);
    assert.ok(blocks[0].text.length <= 500);
    assert.equal(checkPromptImage('image/png', 'AAAA'), null);
    assert.equal(checkPromptImage('image/tiff', 'AAAA'), 'type');
});

test('the core parses prompt files and expands their placeholders (#528)', () => {
    const prompt = parsePromptFile('.codexr/prompts/review.md', '---\nname: review\ndescription: Review\n---\nReview {{diff}}');
    assert.deepEqual(prompt.placeholders, ['diff']);
    const library = mergePromptLibrary([prompt]);
    assert.equal(library.length, BUILTIN_PROMPTS.length + 1);
    const match = matchPromptCommand('/review now', library);
    assert.equal(expandPrompt(match.prompt, { diff: 'D' }, match.input), 'Review D\n\nnow');
});
