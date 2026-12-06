const test = require('node:test');
const assert = require('node:assert/strict');
const { diffFunctionMetrics, formatFunctionDelta, functionRegressions, deltaForFunction } = require('../../out/core/metrics/functionMetricsDelta.js');
const { metricLensTitle } = require('../../out/core/metrics/functionMetrics.js');
const { regressionPrompt } = require('../../out/core/agent-prompts/regressionPrompt.js');

// #520/#527: the per-function delta and its regression rule live in the core so
// this extension can diff a file against git HEAD with the same rules the
// Code-XR IDE applies to an agent turn (the IDE tests them in depth).

const fn = (name, lineStart, complexity, lineCount = 10, parameters = 1) => ({ name, lineStart, lineEnd: lineStart + lineCount, complexity, lineCount, parameters });
const head = [{ path: 'src/api.ts', functions: [fn('route', 10, 9, 40)] }];
const workingTree = [{ path: 'src/api.ts', functions: [fn('route', 10, 13, 62), fn('helper', 80, 3)] }];
const limits = { complexity: 10, lines: 50, parameters: 5 };

test('the core diffs two measurements per function and formats host-neutral lines (#520)', () => {
    const deltas = diffFunctionMetrics(head, workingTree, ['src/api.ts']);
    assert.deepEqual(deltas.map(formatFunctionDelta), [
        '`route()` in api.ts: CCN 9 -> 13 (+4), NLOC 40 -> 62 (+22)',
        '`helper()` in api.ts: new, CCN 3, NLOC 10',
    ]);
    const route = workingTree[0].functions[0];
    const baseline = deltaForFunction(deltas, 'src/api.ts', route).before;
    assert.match(metricLensTitle(route, { complexity: 0, lines: 0, parameters: 0 }, baseline).title, /^CCN 13 \(\+4 this turn\) · NLOC 62 \(\+22 this turn\)/);
});

test('the regression rule flags only the limits a change crossed, and drafts a prompt (#527)', () => {
    const regressions = functionRegressions(diffFunctionMetrics(head, workingTree), limits);
    assert.deepEqual(regressions.map((r) => [r.delta.name, r.crossed]), [['route', ['complexity', 'lines']]]);
    assert.match(regressionPrompt(regressions, limits), /`route` in `src\/api\.ts` \(line 10\): CCN 9 -> 13 \(limit 10\); NLOC 40 -> 62 \(limit 50\)/);
});
