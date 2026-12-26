/**
 * The order in which measurements end is not the order in which they were
 * asked for: the metrics must end as the last content of each file.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { FunctionMetricsTracker } = require('../../out/core/metrics/functionMetricsTracker.js');

const payload = (complexityByPath) => Object.entries(complexityByPath).map(([relativePath, complexity]) => ({
    relativePath, status: 'success', nloc: 1,
    functions: complexity === null ? [] : [{ functionName: 'f', lineStart: 1, lineEnd: 1, lineCount: 1, complexity, parameters: 0 }],
}));

/** A tracker whose runs end when the test says so. */
function controlled(readChanges) {
    const runs = [];
    const tracker = new FunctionMetricsTracker((target, kind) => new Promise((resolve) => { runs.push({ target, kind, resolve }); }), { onChange() {}, readChanges });
    const started = async (count) => {
        while (runs.length < count) {
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
    };
    const end = async (index, answer) => {
        runs[index].resolve(payload(answer));
        await new Promise((resolve) => { setImmediate(resolve); });
    };
    const complexity = () => Object.fromEntries(tracker.snapshot.files.map((file) => [file.path, file.functions[0].complexity]));
    return { tracker, started, end, complexity };
}

test('a file saved while the whole folder is measured keeps the metrics of the save', async () => {
    const { tracker, started, end, complexity } = controlled();
    tracker.analyse('/p');
    tracker.fileChanged('/p', 'a.py', '/p/a.py');
    tracker.fileChanged('/p', 'gone.py', '/p/gone.py');
    await started(3);
    await end(1, { 'a.py': 9 });
    await end(2, { 'gone.py': null });
    // The folder run read both files before the save.
    await end(0, { 'a.py': 1, 'b.py': 2, 'gone.py': 3 });
    assert.deepEqual(complexity(), { 'a.py': 9, 'b.py': 2 });
    // A later analysis reads the files after the save: it is the newest again.
    tracker.analyse('/p');
    await started(4);
    await end(3, { 'a.py': 4, 'b.py': 2 });
    assert.deepEqual(complexity(), { 'a.py': 4, 'b.py': 2 });
    tracker.dispose();
});

test('of two measures of one file, the later one wins whichever run ends first', async () => {
    const { tracker, started, end, complexity } = controlled();
    tracker.analyse('/p');
    await end(0, { 'a.py': 1 });
    void tracker.remeasure('/p', [{ relativePath: 'a.py', absolutePath: '/p/a.py' }]);
    await started(2);
    void tracker.remeasure('/p', [{ relativePath: 'a.py', absolutePath: '/p/a.py' }]);
    await started(3);
    await end(2, { 'a.py': 3 });
    await end(1, { 'a.py': 2 });
    assert.deepEqual(complexity(), { 'a.py': 3 });
    tracker.dispose();
});

test('what a branch brought and took away again while it was measured leaves no metrics', async () => {
    const there = new Set(['new/a.py', 'new/b.py']);
    const looks = [];
    const { tracker, started, end, complexity } = controlled(async (_root, paths) => {
        looks.push(paths);
        const files = there.size > 0 ? [...there].map((name) => ({ relativePath: name, absolutePath: `/p/${name}` })) : [];
        return { files, gone: there.size > 0 ? [] : ['new'] };
    });
    tracker.analyse('/p');
    await end(0, { 'old.py': 1 });
    tracker.pathChanged('/p', 'new');
    await started(3);
    tracker.analyse('/p');
    await started(4);
    // Some systems tell only the folder.
    there.clear();
    tracker.pathChanged('/p', 'new');
    while (looks.length < 2) {
        await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
    await end(1, { 'new/a.py': 8 });
    await end(2, { 'new/b.py': 9 });
    assert.deepEqual(complexity(), { 'old.py': 1 });
    await end(3, { 'old.py': 1, 'new/a.py': 8, 'new/b.py': 9 });
    assert.deepEqual(complexity(), { 'old.py': 1 });
    // And when it is back, it is measured.
    there.add('new/a.py');
    tracker.pathChanged('/p', 'new');
    await started(5);
    await end(4, { 'new/a.py': 7 });
    assert.deepEqual(complexity(), { 'old.py': 1, 'new/a.py': 7 });
    tracker.dispose();
});
