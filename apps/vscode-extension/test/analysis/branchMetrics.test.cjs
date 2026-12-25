const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const delta = require('../../out/core/metrics/branchMetricsDelta.js');
const { fileVersionDeltas } = require('../../out/core/metrics/fileVersionMetrics.js');
const { measureFileVersions, measureTwoVersions, isSafeRelativePath } = require('../../out/core/metrics/fileVersionMeasure.js');
const { compareBranchMetrics: compareWith, listCompareBases, readBaseVersion, isCommitHash, sourcePathCheck } = require('../../out/core/metrics/branchMetricsCompare.js');
const { isSupportedExtension } = require('../../out/core/analysis/languages/supportedLanguages.js');

const isSource = sourcePathCheck(isSupportedExtension);
const compareBranchMetrics = (request, deps) => compareWith(request, { isSource, ...deps });

// #946 (M6): the branch comparison and its primitive, the metrics of two
// versions of a file (#948 reuses it). The backend is replaced by a runner
// that measures JavaScript-like text the same way for every side: one
// function per "function" line, complexity 1 + its "if"s, NLOC the non-blank
// lines; the folder layout and the git calls are the real ones.

function fakeRun(calls = []) {
    return async (target, files) => {
        calls.push({ target, files: [...files] });
        return files.filter((file) => file.endsWith('.js')).map((file) => {
            const text = fs.readFileSync(file, 'utf8');
            const functions = [];
            text.split('\n').forEach((line, index) => {
                if (/function /.test(line)) {
                    functions.push({ functionName: /function (\w+)/.exec(line)[1], lineStart: index + 1, lineEnd: index + 1, lineCount: 1, complexity: 1, parameters: 0 });
                } else if (/\bif\b/.test(line) && functions.length > 0) {
                    functions[functions.length - 1].complexity += 1;
                }
            });
            return { relativePath: path.relative(target, file).split(path.sep).join('/'), status: 'success', nloc: text.split('\n').filter((line) => line.trim()).length, functions };
        });
    };
}

test('the name-status and numstat parsers read renames, copies and binary files', () => {
    const nameStatus = delta.parseNameStatus('M\0src/a.js\0R087\0old.js\0new.js\0A\0b.md\0D\0gone.js\0C100\0x.js\0y.js\0');
    assert.deepEqual(nameStatus, [
        { path: 'src/a.js', oldPath: null, status: 'modified' },
        { path: 'new.js', oldPath: 'old.js', status: 'renamed' },
        { path: 'b.md', oldPath: null, status: 'added' },
        { path: 'gone.js', oldPath: null, status: 'deleted' },
        { path: 'y.js', oldPath: null, status: 'added' },
    ]);
    const numstat = delta.parseNumstat('3\t1\tsrc/a.js\0' + '2\t0\t\0old.js\0new.js\0' + '-\t-\tlogo.png\0');
    assert.deepEqual(numstat.get('new.js'), { additions: 2, deletions: 0, binary: false });
    assert.deepEqual(numstat.get('logo.png'), { additions: 0, deletions: 0, binary: true });
    assert.deepEqual(delta.parseUntracked(' lead.js\0src/a.js\0'), [' lead.js', 'src/a.js']);
    const files = delta.mergeChangedFiles(nameStatus.slice(0, 2), numstat, [{ path: 'a-new.js', lines: 4, binary: false }]);
    assert.deepEqual(files.map((file) => [file.path, file.status, file.additions, file.deletions]), [['a-new.js', 'added', 4, 0], ['new.js', 'renamed', 2, 0], ['src/a.js', 'modified', 3, 1]]);
    assert.equal(isSource('src/a.ts'), true);
    assert.equal(isSource('README.md'), false);
    assert.equal(isSource('.config/Makefile'), false);
    assert.equal(delta.countLines('a\nb'), 2);
    assert.equal(delta.countLines('a\nb\n'), 2);
});

test('the default base is the remote default branch, else main or master, never the current branch', () => {
    const branches = delta.parseBranches('refs/heads/feature\nrefs/heads/trunk-like\nrefs/heads/main\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/main\n');
    assert.deepEqual(branches, ['feature', 'trunk-like', 'main', 'origin/main']);
    assert.equal(delta.defaultBaseBranch(branches, 'refs/remotes/origin/main', 'feature'), 'main');
    assert.equal(delta.defaultBaseBranch(['feature', 'origin/master'], null, 'feature'), 'origin/master');
    assert.equal(delta.defaultBaseBranch(['main'], null, 'main'), null);
    assert.equal(delta.isSafeRefName('origin/main'), true);
    for (const bad of ['--upload-pack=x', 'a..b', 'HEAD~1', 'x^', 'a b', 'a:b', '']) {
        assert.equal(delta.isSafeRefName(bad), false, bad);
    }
});

test('two versions of a file give the complexity, LOC and function delta with the changed functions (#948 primitive)', async () => {
    const before = 'function a() {\n  return 1;\n}\n';
    const after = 'function a() {\n  if (x) {\n    if (y) return 2;\n  }\n  return 1;\n}\nfunction b() {}\n';
    const calls = [];
    const result = await measureTwoVersions('src/a.js', before, after, fakeRun(calls));
    assert.equal(result.measured, true);
    assert.deepEqual(result.before, { complexity: 1, codeLines: 3, functions: 1 });
    assert.deepEqual(result.after, { complexity: 4, codeLines: 7, functions: 2 });
    assert.deepEqual(result.delta, { complexity: 3, codeLines: 4, functions: 1 });
    assert.equal(result.tone, 'worse');
    assert.deepEqual(result.functions.map((fn) => [fn.name, fn.status]), [['a', 'changed'], ['b', 'added']]);
    // One backend run for both versions, from a temporary folder that is gone afterwards.
    assert.equal(calls.length, 1);
    assert.equal(calls[0].files.length, 2);
    assert.equal(fs.existsSync(calls[0].target), false);
    // A text the analyser does not read is unmeasured; a deleted file counts all its metrics as removed.
    assert.equal((await measureTwoVersions('README.md', 'a', 'b', fakeRun())).measured, false);
    const removed = await measureTwoVersions('src/a.js', before, null, fakeRun());
    assert.deepEqual(removed.delta, { complexity: -1, codeLines: -3, functions: -1 });
    assert.equal(removed.tone, 'better');
    assert.equal(isSafeRelativePath('../x.js'), false);
    assert.equal(isSafeRelativePath('C:/x.js'), false);
    assert.deepEqual((await measureFileVersions([{ path: '../escape.js', before: 'x', after: 'y' }], fakeRun())).map((entry) => entry.measured), [false]);
    assert.deepEqual(fileVersionDeltas([{ path: 'a.js', before: null, after: 'x' }], [{ relativePath: 'h/a.js', status: 'error', functions: [] }]).map((entry) => entry.measured), [false]);
});

function git(cwd, ...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
}

function makeRepo() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-branch-test-'));
    git(root, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'keep.js'), 'function keep() {\n  return 1;\n}\n');
    fs.writeFileSync(path.join(root, 'src', 'old.js'), 'function moved() {\n  if (a) return 1;\n  return 2;\n}\n');
    fs.writeFileSync(path.join(root, 'gone.js'), 'function gone() {\n  if (a) return 1;\n}\n');
    fs.writeFileSync(path.join(root, 'README.md'), '# Demo\n');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'checkout', '-q', '-b', 'feature');
    fs.writeFileSync(path.join(root, 'src', 'keep.js'), 'function keep() {\n  if (a) {\n    if (b) return 3;\n  }\n  return 1;\n}\n');
    git(root, 'mv', 'src/old.js', 'src/new.js');
    git(root, 'rm', '-q', 'gone.js');
    fs.writeFileSync(path.join(root, 'README.md'), '# Demo\n\nMore.\n');
    git(root, 'commit', '-qam', 'feature work');
    // Uncommitted work counts too: an untracked source file.
    fs.writeFileSync(path.join(root, 'src', 'fresh.js'), 'function fresh() {}\n');
    return root;
}

test('a branch is compared with its merge base: every changed file, metrics per source file and a total', async (t) => {
    const root = makeRepo();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const run = (args) => Promise.resolve(git(root, ...args));
    const bases = await listCompareBases(run);
    assert.equal(bases.current, 'feature');
    assert.equal(bases.defaultBase, 'main');
    assert.deepEqual(bases.branches, ['feature', 'main']);

    const report = await compareBranchMetrics({ mode: 'branch', ref: 'main' }, { git: run, run: fakeRun(), root });
    assert.equal(isCommitHash(report.base.commit), true);
    assert.equal(report.base.commit, git(root, 'rev-parse', 'main').trim());
    const rows = Object.fromEntries(report.files.map((file) => [file.path, file]));
    assert.deepEqual(Object.keys(rows), ['README.md', 'gone.js', 'src/fresh.js', 'src/keep.js', 'src/new.js']);
    assert.equal(rows['README.md'].measure, 'unsupported');
    assert.equal(rows['README.md'].additions, 2);
    assert.equal(rows['src/new.js'].status, 'renamed');
    assert.equal(rows['src/new.js'].oldPath, 'src/old.js');
    assert.deepEqual(rows['src/new.js'].delta, { complexity: 0, codeLines: 0, functions: 0 });
    assert.deepEqual(rows['src/keep.js'].delta, { complexity: 2, codeLines: 3, functions: 0 });
    assert.equal(rows['src/keep.js'].tone, 'worse');
    assert.deepEqual(rows['gone.js'].delta, { complexity: -2, codeLines: -3, functions: -1 });
    assert.deepEqual(rows['src/fresh.js'].delta, { complexity: 1, codeLines: 1, functions: 1 });
    assert.deepEqual(report.totals.delta, { complexity: 1, codeLines: 1, functions: 0 });
    assert.equal(report.totals.measuredFiles, 4);
    assert.equal(report.notMeasured, 0);
    assert.equal(await readBaseVersion(run, report.base.commit, 'src/old.js'), 'function moved() {\n  if (a) return 1;\n  return 2;\n}\n');
    assert.equal(await readBaseVersion(run, report.base.commit, 'src/fresh.js'), null);
    await assert.rejects(readBaseVersion(run, 'HEAD', 'x'), /Not a commit/);

    const markdown = delta.branchReportMarkdown(report, 'demo');
    assert.match(markdown, /Compared against main \(merge base [0-9a-f]{7}\)\. 5 files changed/);
    assert.match(markdown, /\| M \| `src\/keep\.js` \| \+3 -0 \| 1 → 3 \| \+2 \| 3 → 6 \| \+3 \| 1 → 1 \| 0 \|/);
    assert.match(markdown, /\| M \| `README\.md` \| \+2 -0 \| no metrics/);
    assert.match(markdown, /\*\*Total\*\*/);
});

test('the last commit mode compares the working tree with HEAD, and the limit leaves files visibly unmeasured', async (t) => {
    const root = makeRepo();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const run = (args) => Promise.resolve(git(root, ...args));
    const report = await compareBranchMetrics({ mode: 'commit' }, { git: run, run: fakeRun(), root });
    assert.deepEqual(report.files.map((file) => file.path), ['src/fresh.js']);
    const capped = await compareBranchMetrics({ mode: 'branch', ref: 'main' }, { git: run, run: fakeRun(), root, maxFiles: 2 });
    assert.equal(capped.notMeasured, 2);
    assert.deepEqual(capped.files.filter((file) => file.measure === 'over-limit').map((file) => file.path), ['src/keep.js', 'src/new.js']);
    assert.match(delta.branchReportMarkdown(capped, 'demo'), /2 files not measured: only the first 2 changed source files are analysed\./);
    await assert.rejects(compareBranchMetrics({ mode: 'branch', ref: '--output=x' }, { git: run, run: fakeRun(), root }), /not a branch name/);
    await assert.rejects(compareBranchMetrics({ mode: 'branch', ref: 'nope' }, { git: run, run: fakeRun(), root }), /was not found/);
});

test('a changed file with one version that cannot be read is not measured, never counted as added or deleted', async (t) => {
    const root = makeRepo();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    // Grown past the size limit in one, and the old text of the other cannot be read.
    fs.appendFileSync(path.join(root, 'src', 'keep.js'), `// ${'x'.repeat(1024 * 1024)}\n`);
    const run = async (args) => {
        if (args[0] === 'show' && args[1].endsWith('old.js')) {
            throw new Error('stdout maxBuffer length exceeded');
        }
        return git(root, ...args);
    };
    const report = await compareBranchMetrics({ mode: 'branch', ref: 'main' }, { git: run, run: fakeRun(), root });
    const rows = Object.fromEntries(report.files.map((file) => [file.path, file]));
    for (const file of ['src/keep.js', 'src/new.js']) {
        assert.equal(rows[file].measure, 'unsupported', file);
        assert.equal(rows[file].delta, null, file);
    }
    assert.deepEqual(report.totals.delta, { complexity: -1, codeLines: -2, functions: 0 });
});

test('many long paths are measured in several runs, each short enough for a Windows command line', async () => {
    const calls = [];
    const folder = Array.from({ length: 6 }, (_, index) => `folder-${index}-${'n'.repeat(20)}`).join('/');
    const versions = Array.from({ length: 80 }, (_, index) => ({ path: `${folder}/file-${index}.js`, before: 'function a() {}\n', after: 'function a() {\n  if (b) return;\n}\n' }));
    const deltas = await measureFileVersions(versions, fakeRun(calls));
    for (const call of calls) {
        assert.ok(call.files.reduce((sum, file) => sum + file.length + 3, 0) < 30000);
    }
    assert.equal(calls.flatMap((call) => call.files).length, 160);
    assert.equal(deltas.length, 80);
    assert.ok(deltas.every((entry) => entry.measured && entry.delta.complexity === 1));
});
