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
