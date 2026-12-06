const test = require('node:test');
const assert = require('node:assert/strict');
const { splitHunks, revertHunks, keepHunks, StaleHunkError } = require('../../out/core/agent-review/hunkReview.js');
const { formatReviewComments } = require('../../out/core/agent-review/reviewComments.js');

// #521: per-hunk review lives in the core so this extension's chat can reuse it (the IDE tests it in depth).
test('the core splits base -> disk into hunks and reverts or keeps one of them (#521)', () => {
    const base = 'a\r\nb\r\nc\r\nd\r\n';
    const disk = 'A\r\nb\r\nc\r\nD\r\n';
    const hunks = splitHunks(base, disk);
    assert.equal(hunks.length, 2);
    assert.equal(revertHunks(base, disk, [hunks[0].id]), 'a\r\nb\r\nc\r\nD\r\n');
    assert.equal(keepHunks(base, disk, [hunks[1].id]), 'a\r\nb\r\nc\r\nD\r\n');
    assert.throws(() => revertHunks(base, disk, ['nope']), StaleHunkError);
});

test('the core formats line comments as one follow-up prompt (#521)', () => {
    const text = formatReviewComments([{ path: 'src/a.ts', line: 3, comment: 'Use a constant.', hunk: { baseLines: ['x = 1'], diskLines: ['x = 2'] } }]);
    assert.match(text, /1\. src\/a\.ts:3 — Use a constant\.\n {3}```diff\n {3}-x = 1\n {3}\+x = 2\n {3}```/);
});
