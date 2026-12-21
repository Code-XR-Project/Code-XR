const test = require('node:test');
const assert = require('node:assert/strict');
const { nextPromptSuggestions, nextPromptLabel, MAX_NEXT_PROMPTS } = require('../../out/core/agent-prompts/nextPrompts.js');
const { hotspotPrompt } = require('../../out/core/agent-prompts/hotspotPrompt.js');

// #586 (D2): the Code-XR suggestions behind the IDE's chips and the extension's "Suggest next prompts".
const thresholds = { complexity: 10, lines: 60, parameters: 5 };
const m = (complexity, lineCount = 20, parameters = 1) => ({ complexity, lineCount, parameters });

test('a turn that raised a function\'s complexity suggests simplifying it, then testing it', () => {
    const deltas = [{ path: 'src/api.ts', name: 'route', lineStart: 12, status: 'changed', before: m(4), after: m(11, 40) }];
    const out = nextPromptSuggestions({ kind: 'turn', deltas, thresholds });
    assert.deepEqual(out.map((s) => [s.intent, s.reason]), [['simplify', 'complexity-rose'], ['tests', 'complexity-rose']]);
    assert.equal(out[0].before, 4);
    assert.equal(out[0].limit, 10);
    assert.equal(nextPromptLabel(out[0]), 'Simplify `route()` in api.ts: its cyclomatic complexity rose from 4 to 11 in the last turn (limit 10)');
    assert.match(out[0].prompt, /^Refactor the function `route` in `src\/api\.ts` \(line 12\) to reduce its complexity\.\nIts cyclomatic complexity rose from 4 to 11 in your last changes\.\n\nCode-XR measured it as:/);
    assert.match(out[0].prompt, /CCN\): 11 \(over the limit of 10\)/);
    assert.match(out[1].prompt, /^Add unit tests for the function `route`/);
    assert.match(nextPromptLabel(out[1]), /^Add tests for `route\(\)` in api\.ts/);
});

test('small rises, removed and simple new functions are left out; new complex functions get tests', () => {
    const deltas = [
        { path: 'a.ts', name: 'tiny', lineStart: 1, status: 'changed', before: m(3), after: m(4) },
        { path: 'a.ts', name: 'gone', lineStart: 5, status: 'removed', before: m(9), after: null },
        { path: 'a.ts', name: 'helper', lineStart: 9, status: 'added', before: null, after: m(2) },
        { path: 'b.ts', name: 'parse', lineStart: 3, status: 'added', before: null, after: m(7) },
    ];
    const out = nextPromptSuggestions({ kind: 'turn', deltas, thresholds });
    assert.deepEqual(out.map((s) => [s.intent, s.target.name]), [['tests', 'parse']]);
    assert.equal(nextPromptLabel(out[0]), 'Add tests for `parse()` in b.ts: it is new, with cyclomatic complexity 7');
    assert.match(out[0].prompt, /\nYou added it in your last changes\.\n/);
    // A rise of one counts when it crosses the limit.
    const crossed = nextPromptSuggestions({ kind: 'turn', deltas: [{ path: 'a.ts', name: 'x', lineStart: 1, status: 'changed', before: m(10), after: m(11) }], thresholds });
    assert.equal(crossed[0]?.intent, 'simplify');
    assert.deepEqual(nextPromptSuggestions({ kind: 'turn', deltas: [], thresholds }), []);
});

test('at most two simplify suggestions, the biggest rise first, capped at the limit', () => {
    const deltas = [
        { path: 'a.ts', name: 'small', lineStart: 1, status: 'changed', before: m(2), after: m(5) },
        { path: 'a.ts', name: 'big', lineStart: 9, status: 'changed', before: m(2), after: m(12) },
        { path: 'a.ts', name: 'mid', lineStart: 20, status: 'changed', before: m(2), after: m(8) },
        { path: 'c.ts', name: 'fresh', lineStart: 1, status: 'added', before: null, after: m(6) },
    ];
    const out = nextPromptSuggestions({ kind: 'turn', deltas, thresholds: null });
    assert.equal(out.length, MAX_NEXT_PROMPTS);
    assert.deepEqual(out.map((s) => `${s.intent}:${s.target.name}`), ['simplify:big', 'simplify:mid', 'tests:fresh']);
    assert.equal(out[0].limit, undefined, 'no thresholds, no limit');
    assert.equal(nextPromptSuggestions({ kind: 'turn', deltas }, 1).length, 1);
    assert.deepEqual(nextPromptSuggestions({ kind: 'turn', deltas }, 0), []);
});

test('hotspots (the extension\'s source) suggest simplifying the two hottest and testing the hottest', () => {
    const hot = (name, complexity) => ({ path: 'src/h.ts', name, lineStart: complexity, lineEnd: complexity + 10, complexity, lineCount: 30, parameters: 2 });
    const hotspots = [hot('a', 20), hot('b', 12), hot('c', 3)];
    const out = nextPromptSuggestions({ kind: 'hotspots', hotspots, thresholds });
    assert.deepEqual(out.map((s) => `${s.intent}:${s.target.name}`), ['simplify:a', 'simplify:b', 'tests:a']);
    assert.equal(nextPromptLabel(out[0]), 'Simplify `a()` in h.ts: a hotspot with cyclomatic complexity 20 (limit 10)');
    assert.equal(out[0].prompt, hotspotPrompt(hotspots[0], 'refactor', thresholds), 'the same draft as Ask agent');
    assert.deepEqual(nextPromptSuggestions({ kind: 'hotspots', hotspots: [hot('c', 3)] }), [], 'trivial functions are not worth a nudge');
    assert.equal(nextPromptSuggestions({ kind: 'hotspots', hotspots: [hot('a', 20), hot('a', 20)] }).length, 2, 'duplicates collapse');
});
