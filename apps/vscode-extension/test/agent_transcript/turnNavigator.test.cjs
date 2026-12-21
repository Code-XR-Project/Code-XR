const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTurnNavigator, turnTone, promptPreview, PROMPT_PREVIEW_LENGTH } = require('../../out/core/agent-transcript/turnNavigator.js');

const delta = (totals, extra = {}) => ({ summary: 'summary line', totals, files: [], moreFiles: 0, ...extra });
const change = (metric, before, after) => ({ metric, before, after });

// #589 (D5): the turn navigator rail model lives in the core so this extension can reuse it once it has an agent chat (#216).
test('one entry per user turn, with its prompt preview and turn-end (#589)', () => {
    const entries = buildTurnNavigator([
        { kind: 'user', id: 'u1', text: 'Fix   the\nlogin form' },
        { kind: 'assistant', id: 'a1', text: 'Done' },
        { kind: 'turn-end', id: 't1', stopReason: 'end_turn', at: 'x', metricDelta: delta([change('maxComplexity', 9, 4)]) },
        { kind: 'user', id: 'u2', text: 'x'.repeat(200) },
        { kind: 'tool', id: 'tool1', title: 'Edit' },
    ]);
    assert.equal(entries.length, 2);
    assert.deepEqual(entries[0], { index: 0, itemId: 'u1', turnEndId: 't1', promptPreview: 'Fix the login form', tone: 'better', summary: 'summary line', worse: 0, better: 1 });
    assert.equal(entries[1].index, 1);
    assert.equal(entries[1].turnEndId, null);
    assert.equal(entries[1].tone, 'unmeasured');
    assert.equal(entries[1].promptPreview.length, PROMPT_PREVIEW_LENGTH);
    assert.ok(entries[1].promptPreview.endsWith('…'));
});

test('a turn the agent never closed keeps its mark, unmeasured (#589)', () => {
    const entries = buildTurnNavigator([
        { kind: 'user', id: 'u1', text: 'first' },
        { kind: 'user', id: 'u2', text: 'second' },
        { kind: 'turn-end', id: 't2', metricDelta: delta([change('avgComplexity', 2, 3)]) },
        { kind: 'turn-end', id: 'stray' },
    ]);
    assert.deepEqual(entries.map((entry) => [entry.itemId, entry.turnEndId, entry.tone]), [['u1', null, 'unmeasured'], ['u2', 't2', 'worse']]);
    assert.deepEqual(buildTurnNavigator(null), []);
    assert.deepEqual(buildTurnNavigator([null, { kind: 'user', id: 'u', text: 42 }]).map((entry) => entry.promptPreview), ['']);
});

test('the tone rule: unmeasured, worse, better, neutral (#589)', () => {
    assert.equal(turnTone(undefined).tone, 'unmeasured');
    assert.equal(turnTone(null).tone, 'unmeasured');
    // A pending delta (not measured on fresh data) is not measured.
    assert.equal(turnTone(delta([], { freshness: 'timeout' })).tone, 'unmeasured');
    assert.equal(turnTone(delta([change('maxComplexity', 1, 9)], { freshness: 'fresh' })).tone, 'worse');
    // Only lines or counts moved: neutral.
    assert.equal(turnTone(delta([change('codeLines', 10, 40), change('functionCount', 1, 3)])).tone, 'neutral');
    // Majority of complexity signals; added functions do not vote.
    assert.deepEqual(turnTone(delta([change('maxComplexity', 9, 5), change('avgComplexity', 3, 2), change('codeLines', 1, 2)], {
        functions: [{ before: { complexity: 3 }, after: { complexity: 4 } }, { before: null, after: { complexity: 30 } }],
    })), { tone: 'better', worse: 1, better: 2 });
    assert.equal(turnTone(delta([change('maxComplexity', 9, 5), change('avgComplexity', 2, 3)])).tone, 'neutral');
    // Maintainability rising is better.
    assert.equal(turnTone(delta([change('averageMaintainabilityIndex', 60, 70)])).tone, 'better');
    // A function crossing a limit is decisive.
    assert.equal(turnTone(delta([change('maxComplexity', 20, 10), change('avgComplexity', 4, 3), change('highComplexityFunctions', 1, 2)])).tone, 'worse');
    // A function-only delta.
    assert.equal(turnTone(delta([], { functions: [{ before: { complexity: 9 }, after: { complexity: 3 } }] })).tone, 'better');
    // Unknown shapes never crash.
    assert.equal(turnTone({ summary: 's', totals: 'nope', functions: 7 }).tone, 'neutral');
    assert.equal(turnTone(delta([change('maxComplexity', null, 4)])).tone, 'neutral');
    assert.equal(turnTone(delta([null, 3, change('maxComplexity', 1, 2)], { functions: [null, { before: null, after: null }] })).tone, 'worse');
});

test('promptPreview collapses whitespace and cuts with an ellipsis (#589)', () => {
    assert.equal(promptPreview('  a\n\tb  '), 'a b');
    assert.equal(promptPreview('abcdef', 4), 'abc…');
});
