/**
 * What a working copy and a revision of it must agree on: the same commit,
 * read from two places, is the same code.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');

const { GitRepositoryService } = require('../../out/core/history/gitRepositoryService.js');
const { withRepositorySizes } = require('../../out/core/history/workingCopySizes.js');

const identity = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd, ...args) => childProcess.execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...identity }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function withRepository(run) {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-working-copy-')));
    const repo = path.join(base, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '--quiet', '-b', 'main');
    git(repo, 'config', 'core.autocrlf', 'false');
    const service = (target = repo) => new GitRepositoryService(target, path.join(base, 'snapshots'));
    return Promise.resolve(run({ base, repo, service })).finally(() => fs.rmSync(base, { recursive: true, force: true }));
}

test('a CRLF checkout has the size Git stores, for a folder and for one file', () => withRepository(async ({ repo, service }) => {
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src', 'ñ a.py'), 'a = 1\nb = 2\nc = 3');
    fs.writeFileSync(path.join(repo, 'src', 'one.py'), 'a = 1\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '--quiet', '-m', 'one');
    // What Git for Windows does at checkout.
    git(repo, 'config', 'core.autocrlf', 'true');
    fs.rmSync(path.join(repo, 'src'), { recursive: true });
    git(repo, 'checkout', '--', '.');
    git(repo, 'config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(repo, 'src', 'one.py'), 'a = 1\n');

    const src = path.join(repo, 'src');
    const row = (name) => ({ filePath: path.join(src, name), totalLines: 3, fileSizeBytes: fs.statSync(path.join(src, name)).size });
    const rows = [row('ñ a.py'), row('one.py')];
    assert.equal(rows[0].fileSizeBytes, 19, 'the checkout really is CRLF');
    const sized = await withRepositorySizes(service(src), rows, src, 'directory');
    assert.deepEqual(sized.map((entry) => entry.fileSizeBytes), [17, 6]);

    const file = path.join(src, 'ñ a.py');
    const functions = await withRepositorySizes(service(file), [{ functionName: 'f', filePath: 'ñ a.py', fileSizeBytes: 19 }], file, 'file');
    assert.equal(functions[0].fileSizeBytes, 17);
}));

test('a commit is dated by its commit time, as the branch on it and the order of the movie are', () => withRepository(async ({ repo, service }) => {
    const commit = (text, authored, committed) => {
        fs.writeFileSync(path.join(repo, 'a.py'), text);
        git(repo, 'add', '-A');
        childProcess.execFileSync('git', ['commit', '--quiet', '-m', text.trim()], {
            cwd: repo, env: { ...process.env, ...identity, GIT_AUTHOR_DATE: authored, GIT_COMMITTER_DATE: committed },
        });
    };
    commit('a = 1\n', '2024-05-01T10:00:00Z', '2024-06-01T10:00:00Z');
    // Rebased: written before the first one, committed after it.
    commit('a = 2\n', '2024-01-01T10:00:00Z', '2024-07-01T10:00:00Z');
    git(repo, 'branch', 'same');
    const { sources } = await service().listReferences();
    assert.deepEqual(sources.filter((source) => source.kind === 'gitRef').map((source) => source.date), ['2024-07-01', '2024-07-01', '2024-06-01']);
    const timeline = await service().listTimelineSources(null);
    assert.deepEqual(timeline.map((source) => source.description), ['2024-06-01 a = 1', '2024-07-01 a = 2']);
}));

test('the commits of a detached HEAD are offered, and an empty repository offers none', () => withRepository(async ({ repo, service }) => {
    assert.deepEqual((await service().listReferences()).sources.map((source) => source.kind), ['workingCopy']);
    fs.writeFileSync(path.join(repo, 'a.py'), 'a = 1\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '--quiet', '-m', 'on main');
    git(repo, 'checkout', '--quiet', '--detach');
    git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'on no branch');
    const commits = (await service().listReferences()).sources.filter((source) => source.refType === 'commit');
    assert.deepEqual(commits.map((source) => source.commitSha).sort(), git(repo, 'rev-list', 'HEAD').split('\n').sort());
}));
