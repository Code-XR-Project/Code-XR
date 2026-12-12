const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { applyPendingEdit, crossedHotspots, formatSigned } = require('../../out/core/agent-review/metricImpact.js');
const { measureTextImpact, isImpactSupported } = require('../../out/core/agent-review/metricImpactRunner.js');

const fn = (functionName, complexity, lineCount = 3) => ({ functionName, lineStart: 1, lineEnd: lineCount, lineCount, complexity, parameters: 0 });

/** A backend stand-in: reads the two files it is given and reports one function per `if` count. */
function fakeRun(seen = []) {
    return async (target, files) => {
        seen.push({ target, files });
        return files.map((file) => {
            const text = fs.readFileSync(file, 'utf8');
            const ifs = (text.match(/\bif\b/g) || []).length;
            return { relativePath: path.relative(target, file).replace(/\\/g, '/'), status: 'success', nloc: text.split('\n').filter(Boolean).length, functions: [fn('run', 1 + ifs)] };
        });
    };
}

// #948 (M8): the impact of a pending edit is shared core, reused by this extension's "Show Metric Impact of Unsaved Changes".
test('a pending edit is placed in the file as the agent describes it (#948)', () => {
    assert.deepEqual(applyPendingEdit(null, null, 'new'), { before: null, after: 'new' });
    assert.deepEqual(applyPendingEdit('old', null, 'new'), { before: 'old', after: 'new' });
    assert.deepEqual(applyPendingEdit('a\nb\nc\n', 'b\n', 'B\nB2\n'), { before: 'a\nb\nc\n', after: 'a\nB\nB2\nc\n' });
    assert.deepEqual(applyPendingEdit('a\r\nb\r\nc\r\n', 'a\nb', 'x\ny'), { before: 'a\r\nb\r\nc\r\n', after: 'x\r\ny\r\nc\r\n' });
    assert.equal(applyPendingEdit('a', 'missing', 'b'), null);
    assert.equal(applyPendingEdit(null, 'x', 'y'), null);
});

test('only functions the change pushes past the threshold are named (#948)', () => {
    const deltas = [
        { path: 'a.ts', name: 'grew', lineStart: 1, status: 'changed', before: { complexity: 8, lineCount: 9, parameters: 0 }, after: { complexity: 14, lineCount: 20, parameters: 0 } },
        { path: 'a.ts', name: 'wasHot', lineStart: 1, status: 'changed', before: { complexity: 12, lineCount: 9, parameters: 0 }, after: { complexity: 15, lineCount: 20, parameters: 0 } },
        { path: 'a.ts', name: 'fresh', lineStart: 1, status: 'added', before: null, after: { complexity: 11, lineCount: 20, parameters: 0 } },
        { path: 'a.ts', name: 'small', lineStart: 1, status: 'added', before: null, after: { complexity: 2, lineCount: 2, parameters: 0 } },
    ];
    assert.deepEqual(crossedHotspots(deltas, 10).map((delta) => delta.name), ['grew', 'fresh']);
    assert.deepEqual(crossedHotspots(deltas, 0), []);
    assert.equal(formatSigned(3), '+3');
    assert.equal(formatSigned(-2), '-2');
    assert.equal(formatSigned(0), '0');
});

test('the impact is measured on both texts in one run, with a timeout (#948)', async () => {
    const seen = [];
    const result = await measureTextImpact({ path: 'src/app.ts', before: 'x\n', after: 'if (a) {}\nif (b) {}\n', run: fakeRun(seen) });
    assert.equal(result.status, 'ready');
    assert.deepEqual(result.impact.before, { complexity: 1, codeLines: 1, functions: 1 });
    assert.deepEqual(result.impact.after, { complexity: 3, codeLines: 2, functions: 1 });
    assert.equal(result.impact.tone, 'worse');
    assert.equal(seen[0].files.length, 2);
    assert.equal(fs.existsSync(seen[0].target), false, 'the temporary folder is removed');

    const created = await measureTextImpact({ path: '/abs/../new.py', before: null, after: 'if x: pass\n', run: fakeRun() });
    assert.equal(created.status, 'ready');
    assert.equal(created.impact.before, null);

    assert.deepEqual(await measureTextImpact({ path: 'README.md', before: 'a', after: 'b', run: fakeRun() }), { status: 'unsupported' });
    assert.equal(isImpactSupported('a.rs'), true);
    const slow = await measureTextImpact({ path: 'a.ts', before: 'a', after: 'b', timeoutMs: 20, run: (_t, _f, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) });
    assert.deepEqual(slow, { status: 'unavailable', reason: 'timeout' });
    const deaf = await measureTextImpact({ path: 'a.ts', before: 'a', after: 'b', timeoutMs: 20, run: () => new Promise(() => undefined) });
    assert.deepEqual(deaf, { status: 'unavailable', reason: 'timeout' }, 'a runner that ignores the signal is given up too');
    const failed = await measureTextImpact({ path: 'a.ts', before: 'a', after: 'b', run: async () => { throw new Error('no python'); } });
    assert.deepEqual(failed, { status: 'unavailable', reason: 'error', message: 'no python' });
    assert.deepEqual(await measureTextImpact({ path: 'a.ts', before: 'a', after: 'bb', maxChars: 1, run: fakeRun() }), { status: 'unavailable', reason: 'too-large' });
});

test('the summary line reads the same in both hosts (#948)', () => {
    const { metricImpactSummary } = require('../../out/core/agent-review/metricImpact.js');
    const impact = {
        path: 'a.ts', measured: true, tone: 'worse',
        before: { complexity: 12, codeLines: 40, functions: 3 }, after: { complexity: 15, codeLines: 48, functions: 4 },
        delta: { complexity: 3, codeLines: 8, functions: 1 },
        functions: [{ path: 'a.ts', name: 'run', lineStart: 3, status: 'changed', before: { complexity: 9, lineCount: 9, parameters: 0 }, after: { complexity: 12, lineCount: 15, parameters: 0 } }],
    };
    assert.deepEqual(metricImpactSummary(impact, 10), ['Complexity +3 (12 to 15) · lines of code +8 · functions +1', 'Past the complexity limit: run (9 to 12)']);
    assert.deepEqual(metricImpactSummary({ ...impact, after: impact.before, functions: [] }, 10), ['No change to complexity, lines of code or functions']);
});
