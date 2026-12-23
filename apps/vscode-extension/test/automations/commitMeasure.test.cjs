'use strict';

/**
 * measureCommit (core/automations/commitMeasure) on a real repository, with a
 * stand-in for the backend that reads the files it is given: each `if` adds
 * one to the complexity of the only function. Pinned before ANA-8.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { measureCommit } = require('../../out/core/automations/commitMeasure.js');

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

function measured(file, root) {
    const complexity = 1 + (fs.readFileSync(file, 'utf8').match(/\bif\b/g)?.length ?? 0);
    return {
        relativePath: path.relative(root, file).replace(/\\/g, '/'), status: 'success',
        functions: [{ functionName: 'f', lineStart: 1, lineEnd: 2, lineCount: 2, complexity, parameters: 0 }],
    };
}

/** The backend leaves out a file it does not measure, or answers nothing for it. */
const isSource = (file) => file.endsWith('.py');
const backend = {
    measureFiles: async (target, files) => files.filter(isSource).map((file) => measured(file, target)),
    functionMetrics: async (file, _kind, root) => { if (!isSource(file)) { throw new Error('unsupported'); } return [measured(file, root)]; },
    dependencyGraph: async () => ({ nodes: [], edges: [] }),
};

async function withCommit(body) {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-commit-')));
    const write = (file, text) => {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
    };
    const commit = () => { git(root, 'add', '-A'); git(root, 'commit', '-qm', 'c'); return git(root, 'rev-parse', 'HEAD').trim(); };
    try {
        git(root, 'init', '-q');
        write('src/changed.py', 'if a:\n  b\n');
        write('src/gone.py', 'x\n');
        write('notes ñ.txt', 'one\ntwo\n');
        const from = commit();
        write('src/changed.py', 'if a:\n  if b:\n    c\n');
        fs.rmSync(path.join(root, 'src/gone.py'));
        write('src/new.py', 'y\n');
        write('src/big.py', `if a:\n${'#'.repeat(1024 * 1024)}\n`);
        write('notes ñ.txt', 'one\n');
        const to = commit();
        // Never the working tree: this edit is not committed.
        write('src/changed.py', 'if if if if\n');
        await body({ root, from, to });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

const FILES = ['notes ñ.txt', 'src/big.py', 'src/changed.py', 'src/gone.py', 'src/new.py'];
const COMPLEXITY = { kind: 'metric', metric: 'complexity', threshold: 1 };
const LINES = { kind: 'metric', metric: 'file-lines', threshold: 1 };
const run = (deps, at, triggers, files = FILES) => measureCommit(
    { git: async (cwd, args) => ({ stdout: git(cwd, ...args) }), ...backend, ...deps },
    { ...at, files, triggers, cyclesBefore: null },
);
/** path -> [lines, complexities] on each side; null: no file there. */
const brief = ({ files }) => Object.fromEntries(files.map(({ path: file, before, after }) => [file, [before, after].map((side) => (
    side && [side.lines, side.functions?.map((fn) => fn.complexity) ?? null]))]));

test('both sides of every file come from the commit, with their lines and functions', async () => {
    await withCommit(async (at) => {
        const leftovers = () => fs.readdirSync(os.tmpdir()).filter((name) => /^codexr-(automation|versions)-/.test(name));
        const before = leftovers();
        assert.deepEqual(brief(await run({}, at, [COMPLEXITY])), {
            'notes ñ.txt': [[2, null], [1, null]],
            'src/big.py': [null, [2, null]],
            'src/changed.py': [[2, [2]], [3, [3]]],
            'src/gone.py': [[1, [1]], null],
            'src/new.py': [null, [1, [1]]],
        });
        assert.deepEqual(leftovers(), before);
    });
});

test('a lines trigger runs no backend, and a backend that fails keeps the lines', async () => {
    await withCommit(async (at) => {
        const fail = async () => { throw new Error('no Python'); };
        const lines = { 'src/changed.py': [[2, null], [3, null]] };
        assert.deepEqual(brief(await run({ measureFiles: () => assert.fail('not needed'), functionMetrics: () => assert.fail('not needed') }, at, [LINES], ['src/changed.py'])), lines);
        assert.deepEqual(brief(await run({ measureFiles: fail, functionMetrics: fail }, at, [COMPLEXITY], ['src/changed.py'])), lines);
    });
});

test('at most 40 files are measured', async () => {
    await withCommit(async (at) => {
        const { files } = await run({}, at, [LINES], Array.from({ length: 60 }, (_, index) => `f${index}.py`));
        assert.equal(files.length, 40);
        assert.deepEqual(files[0], { path: 'f0.py', before: null, after: null });
    });
});
