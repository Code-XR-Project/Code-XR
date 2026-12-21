import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
    deltaForFunction, diffFunctionMetrics, formatFunctionDelta, functionDeltaSummary, functionLabel, functionRegressions, isNotableLineChange,
    type FunctionDelta,
} from '@codexr/core/metrics/functionMetricsDelta';
import { FunctionMetricsTracker } from '@codexr/core/metrics/functionMetricsTracker';
import { regressionPrompt } from '@codexr/core/agent-prompts/regressionPrompt';
import { metricLensTitle, type FileFunctionMetrics, type FunctionMetric, type MetricThresholds } from '../src/shared/problems.ts';
import { withFunctionDeltas } from '../src/main/analysis/metricDelta.ts';
import { measureTurnFunctions } from '../src/main/agentSessions/turnFunctionDelta.ts';
import {
    functionDeltaLine, metricDeltaFunctionLines, metricDeltaHeadline, regressionChipLabel, turnRegressions,
} from '../src/renderer/agentFirst/changesModel.ts';
import type { TurnMetricDeltaView } from '../src/shared/agentSession.ts';
import { setLocale } from '../src/shared/i18n/i18n.ts';

/** #520 (O18) and #527 (O25): the per-function delta of an agent turn and its regressions. */

const fn = (name: string, lineStart: number, complexity: number, lineCount = 10, parameters = 1): FunctionMetric =>
    ({ name, lineStart, lineEnd: lineStart + lineCount, complexity, lineCount, parameters });
const limits: MetricThresholds = { complexity: 10, lines: 50, parameters: 5 };

const before: FileFunctionMetrics[] = [
    { path: 'src/api.ts', functions: [fn('route', 10, 9, 40), fn('parse', 60, 3), fn('old', 80, 2)] },
    { path: 'src/other.ts', functions: [fn('untouched', 1, 4)] },
];
const after: FileFunctionMetrics[] = [
    { path: 'src/api.ts', functions: [fn('route', 10, 13, 62), fn('parse', 75, 3, 12), fn('helper', 90, 12, 20)] },
    { path: 'src/other.ts', functions: [fn('untouched', 1, 5)] },
];

afterEach(() => setLocale('en'));

describe('diffFunctionMetrics (#520)', () => {
    it('lists changed, new and removed functions of the changed paths, worst first', () => {
        const deltas = diffFunctionMetrics(before, after, ['src/api.ts']);
        assert.deepEqual(deltas.map((d) => [d.name, d.status]), [['helper', 'added'], ['route', 'changed'], ['old', 'removed']]);
        const route = deltas.find((d) => d.name === 'route');
        assert.deepEqual(route?.before, { complexity: 9, lineCount: 40, parameters: 1 });
        assert.deepEqual(route?.after, { complexity: 13, lineCount: 62, parameters: 1 });
        // parse only moved (lines shift, NLOC +2): not a change worth a line.
        assert.ok(!deltas.some((d) => d.name === 'parse'));
    });

    it('compares every file without paths, and a folder path covers the files under it', () => {
        assert.equal(diffFunctionMetrics(before, after).length, 4);
        assert.equal(diffFunctionMetrics(before, after, ['src']).length, 4);
        assert.equal(diffFunctionMetrics(before, after, ['src\\other.ts']).length, 1);
        assert.deepEqual(diffFunctionMetrics(before, after, ['README.md']), []);
    });

    it('pairs functions of the same name in source order and treats a deleted file as removed functions', () => {
        const a = [{ path: 'x.ts', functions: [fn('function', 1, 1), fn('function', 20, 2)] }];
        const b = [{ path: 'x.ts', functions: [fn('function', 1, 1), fn('function', 20, 6)] }];
        assert.deepEqual(diffFunctionMetrics(a, b).map((d) => [d.lineStart, d.status]), [[20, 'changed']]);
        assert.deepEqual(diffFunctionMetrics(a, [], ['x.ts']).map((d) => d.status), ['removed', 'removed']);
    });

    it('only calls an NLOC change notable when it is at least 5 lines and a quarter of the function', () => {
        assert.equal(isNotableLineChange(40, 62), true);
        assert.equal(isNotableLineChange(200, 210), false);
        assert.equal(isNotableLineChange(4, 8), false);
        assert.equal(isNotableLineChange(0, 5), true);
    });

    it('formats the lines an agent or a log reads', () => {
        const deltas = diffFunctionMetrics(before, after, ['src/api.ts']);
        assert.deepEqual(deltas.map(formatFunctionDelta), [
            '`helper()` in api.ts: new, CCN 12, NLOC 20',
            '`route()` in api.ts: CCN 9 -> 13 (+4), NLOC 40 -> 62 (+22)',
            '`old()` in api.ts: removed (CCN 2)',
        ]);
        assert.equal(functionDeltaSummary(deltas), '3 functions changed (1 new, 1 removed): CCN +14');
        assert.equal(functionDeltaSummary([]), 'No function changed.');
        assert.equal(functionLabel('Foo::bar(int)'), 'Foo::bar(int)');
    });
});

describe('the lens of a function the turn changed (#520)', () => {
    const deltas = diffFunctionMetrics(before, after, ['src/api.ts']);

    it('finds the delta of the function under the lens, by name and line or by a unique name', () => {
        assert.equal(deltaForFunction(deltas, 'src/api.ts', fn('route', 10, 13, 62))?.status, 'changed');
        assert.equal(deltaForFunction(deltas, 'src/api.ts', fn('route', 14, 13, 62))?.status, 'changed');
        assert.equal(deltaForFunction(deltas, 'src/api.ts', fn('parse', 75, 3, 12)), null);
        assert.equal(deltaForFunction(deltas, 'src/other.ts', fn('route', 10, 13)), null);
        assert.equal(deltaForFunction(undefined, 'src/api.ts', fn('route', 10, 13)), null);
    });

    it('says by how much this turn moved each value', () => {
        const route = after[0]?.functions[0] as FunctionMetric;
        const baseline = deltaForFunction(deltas, 'src/api.ts', route)?.before ?? null;
        assert.equal(metricLensTitle(route, limits, baseline).title, '$(warning) CCN 13 (+4 this turn) > 10 · NLOC 62 (+22 this turn) > 50 · 1 param');
        assert.equal(metricLensTitle(route, { complexity: 0, lines: 0, parameters: 0 }).title, 'CCN 13 · NLOC 62 · 1 param');
        assert.equal(metricLensTitle(fn('helper', 90, 12, 20), { complexity: 0, lines: 0, parameters: 0 }, 'new').title, 'CCN 12 · NLOC 20 · 1 param · new this turn');
    });
});

describe('the turn view (#520)', () => {
    const deltas = diffFunctionMetrics(before, after, ['src/api.ts']);

    it('adds the functions to a scene delta, or makes a view of them alone', () => {
        assert.equal(withFunctionDeltas(null, []), null);
        assert.equal(withFunctionDeltas(null, null), null);
        const alone = withFunctionDeltas(null, deltas, 2);
        assert.equal(alone?.functions?.length, 2);
        assert.equal(alone?.moreFunctions, 1);
        assert.match(alone?.summary ?? '', /^3 functions changed/);
        const scene: TurnMetricDeltaView = { summary: 's', totals: [{ metric: 'codeLines', before: 1, after: 2 }], files: [], moreFiles: 0 };
        assert.equal(withFunctionDeltas(scene, deltas)?.totals.length, 1);
        assert.equal(withFunctionDeltas(scene, deltas)?.functions?.length, 3);
    });

    it('renders one line per function in the chat, in English and Spanish', () => {
        const view = withFunctionDeltas(null, deltas, 2) as TurnMetricDeltaView;
        assert.deepEqual(metricDeltaFunctionLines(view), [
            'helper() in api.ts: new, CCN 12, NLOC 20',
            'route() in api.ts: CCN 9 -> 13 (+4), NLOC 40 -> 62 (+22)',
            'and 1 more functions',
        ]);
        assert.equal(metricDeltaHeadline(view), 'helper() in api.ts: new, CCN 12, NLOC 20; route() in api.ts: CCN 9 -> 13 (+4), NLOC 40 -> 62 (+22)');
        setLocale('es');
        assert.equal(functionDeltaLine(deltas[2] as FunctionDelta), 'old() en api.ts: eliminada (CCN 2)');
    });

    it('re-measures the changed files and diffs them against the snapshot before the turn', async () => {
        const root = path.resolve('/project');
        const calls: string[] = [];
        const tracker = new FunctionMetricsTracker(async (target) => {
            calls.push(target);
            if (target.endsWith('api.ts')) {
                return [{ relativePath: 'src/api.ts', functions: [{ functionName: 'route', lineStart: 10, lineEnd: 70, lineCount: 62, complexity: 13, parameters: 1 }] }];
            }
            return [];
        }, { onChange: () => undefined });
        // Seed the tracker as an analysis would.
        (tracker as unknown as { root: string; files: FileFunctionMetrics[] }).root = root;
        (tracker as unknown as { root: string; files: FileFunctionMetrics[] }).files = before;
        const baseline = tracker.snapshot;
        const deltas = await measureTurnFunctions({
            baseline,
            root,
            changed: ['src/api.ts', 'src/gone.ts'],
            remeasure: (files, signal) => tracker.remeasure(root, files, signal),
            exists: async (file) => !file.endsWith('gone.ts'),
            timeoutMs: 5000,
        });
        assert.deepEqual(calls, [path.join(root, 'src', 'api.ts')]);
        assert.deepEqual(deltas?.map((d) => [d.name, d.status]), [['route', 'changed'], ['old', 'removed'], ['parse', 'removed']]);
        // The tracker kept the fresh measurement (the Problems panel and the lenses follow).
        assert.equal(tracker.snapshot?.files.find((file) => file.path === 'src/api.ts')?.functions[0]?.complexity, 13);
        // No baseline of this folder: no delta.
        assert.equal(await measureTurnFunctions({ baseline: null, root, changed: ['a.ts'], remeasure: async () => null, exists: async () => true, timeoutMs: 10 }), null);
        assert.equal(await tracker.remeasure(path.resolve('/elsewhere'), []), null);
    });

    it('gives the delta up when the re-measure takes longer than its bound', async () => {
        const root = path.resolve('/project');
        const deltas = await measureTurnFunctions({
            baseline: { root, files: before },
            root,
            changed: ['src/api.ts'],
            remeasure: (_files, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(null))),
            exists: async () => true,
            timeoutMs: 20,
        });
        assert.equal(deltas, null);
    });
});

describe('regressions over the Problems limits (#527)', () => {
    const deltas = diffFunctionMetrics(before, after, ['src/api.ts']);

    it('flags a function that crossed a limit it was within, and a new one born over it', () => {
        const regressions = functionRegressions(deltas, limits);
        assert.deepEqual(regressions.map((r) => [r.delta.name, r.crossed]), [['helper', ['complexity']], ['route', ['complexity', 'lines']]]);
        // Already over the limit before: not this turn's regression.
        const worse: FunctionDelta = { path: 'a.ts', name: 'big', lineStart: 1, status: 'changed', before: { complexity: 20, lineCount: 5, parameters: 1 }, after: { complexity: 25, lineCount: 5, parameters: 1 } };
        assert.deepEqual(functionRegressions([worse], limits), []);
        // A limit of 0 is off.
        assert.deepEqual(functionRegressions(deltas, { complexity: 0, lines: 0, parameters: 0 }), []);
    });

    it('drafts a prompt listing each function with its before and after against the limit', () => {
        const text = regressionPrompt(functionRegressions(deltas, limits), limits);
        assert.match(text, /^Your last changes pushed these functions over the project's Code-XR limits\./);
        assert.match(text, /- `helper` in `src\/api\.ts` \(line 90, new\): CCN 12 \(limit 10\)/);
        assert.match(text, /- `route` in `src\/api\.ts` \(line 10\): CCN 9 -> 13 \(limit 10\); NLOC 40 -> 62 \(limit 50\)/);
        assert.match(text, /Keep the behaviour and the public signatures unchanged\./);
    });

    it('feeds the chip: none without limits or functions, a count otherwise, en and es', () => {
        const view = withFunctionDeltas(null, deltas) as TurnMetricDeltaView;
        assert.equal(turnRegressions(view, null).length, 0);
        assert.equal(turnRegressions({ summary: '', totals: [], files: [], moreFiles: 0 }, limits).length, 0);
        const regressions = turnRegressions(view, limits);
        assert.equal(regressionChipLabel(regressions), '2 functions over a Problems limit');
        setLocale('es');
        assert.equal(regressionChipLabel(regressions.slice(0, 1)), '1 función supera un límite de Problemas');
    });
});
