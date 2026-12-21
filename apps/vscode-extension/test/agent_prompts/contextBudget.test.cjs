const test = require('node:test');
const assert = require('node:assert/strict');
const { CONTEXT_LOW_THRESHOLD, contextLeftPercent, contextLeftRatio, isContextLow } = require('../../out/core/agent-prompts/contextBudget.js');

// #588: the context meter's warning threshold lives in the core so this extension's chat (#216) can reuse it.
test('the core measures how much of the context window is left (#588)', () => {
    assert.equal(contextLeftRatio(0, 200_000), 1);
    assert.equal(contextLeftRatio(150_000, 200_000), 0.25);
    assert.equal(contextLeftRatio(200_000, 200_000), 0);
    assert.equal(contextLeftRatio(250_000, 200_000), 0, 'a window used beyond its size has nothing left');
    assert.equal(contextLeftRatio(10, 0), undefined);
    assert.equal(contextLeftRatio(-1, 100), undefined);
    assert.equal(contextLeftRatio(Number.NaN, 100), undefined);
    assert.equal(contextLeftRatio(10, Number.POSITIVE_INFINITY), undefined);
    assert.equal(contextLeftPercent(150_001, 200_000), 24);
    assert.equal(contextLeftPercent(1, 0), undefined);
});

test('the core warns when 20 % or less of the context window is left (#588)', () => {
    assert.equal(CONTEXT_LOW_THRESHOLD, 0.2);
    assert.equal(isContextLow(159_999, 200_000), false, 'just over 20 % left');
    assert.equal(isContextLow(160_000, 200_000), true, 'exactly 20 % left');
    assert.equal(isContextLow(199_000, 200_000), true);
    assert.equal(isContextLow(300_000, 200_000), true);
    assert.equal(isContextLow(0, 200_000), false);
    assert.equal(isContextLow(10, 0), false, 'no warning without a known window');
    assert.equal(isContextLow(50, 100, 0.5), true, 'a custom threshold');
    assert.equal(isContextLow(49, 100, 0.5), false);
    assert.equal(isContextLow(50, 100, Number.NaN), false);
});
