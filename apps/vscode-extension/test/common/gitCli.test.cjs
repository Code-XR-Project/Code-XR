'use strict';

// #1245: the one runner of the `git` command, against a real git.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runGit, GitCommandError, GitCancelledError } = require(path.join(__dirname, '..', '..', 'out', 'core', 'common', 'gitCli.js'));

async function repository(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-gitcli-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    await runGit(dir, ['init', '--quiet'], { ownRepositoryOnly: true });
    return dir;
}

test('names come back as they are written, and a pathspec is a plain name', async (t) => {
    const dir = await repository(t);
    fs.writeFileSync(path.join(dir, 'año.ts'), '');
    fs.writeFileSync(path.join(dir, 'b.ts'), '');
    assert.equal((await runGit(dir, ['ls-files', '--others'])).stdout, 'año.ts\nb.ts\n');
    assert.equal((await runGit(dir, ['ls-files', '--others', '--', '*.ts'])).stdout, '');
    assert.equal((await runGit(dir, ['ls-files', '--others', '--', '*.ts'], { literalPathspecs: false })).stdout, 'año.ts\nb.ts\n');
});

test('a repository cannot run a command of its own through what Code-XR asks', { skip: process.platform === 'win32' }, async (t) => {
    const dir = await repository(t);
    const script = path.join(dir, 'monitor.sh');
    fs.writeFileSync(script, `#!/bin/sh\ntouch "${path.join(dir, 'ran')}"\n`, { mode: 0o755 });
    await runGit(dir, ['config', 'core.fsmonitor', script]);
    await runGit(dir, ['status', '--porcelain']);
    assert.equal(fs.existsSync(path.join(dir, 'ran')), false);
});

test('GIT_DIR of the host is ignored only when asked', async (t) => {
    const [mine, other] = [await repository(t), await repository(t)];
    const before = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(other, '.git');
    t.after(() => { if (before === undefined) { delete process.env.GIT_DIR; } else { process.env.GIT_DIR = before; } });
    const gitDir = async (options) => fs.realpathSync(path.resolve(mine, (await runGit(mine, ['rev-parse', '--git-dir'], options)).stdout.trim()));
    assert.equal(await gitDir({ ownRepositoryOnly: true }), fs.realpathSync(path.join(mine, '.git')));
    assert.equal(await gitDir({}), fs.realpathSync(path.join(other, '.git')));
});

test('failures: git\'s own words, the exit codes that are fine, a cancel', async (t) => {
    const dir = await repository(t);
    await assert.rejects(runGit(dir, ['rev-parse', '--verify', 'nothing']), (error) => error instanceof GitCommandError && error.exitCode === 128 && /single revision/.test(error.message));
    assert.equal((await runGit(dir, ['config', '--get', 'no.key'], { okExitCodes: [1] })).exitCode, 1);
    await assert.rejects(runGit(dir, ['status'], { signal: AbortSignal.abort() }), GitCancelledError);
    assert.equal((await runGit(dir, ['hash-object', '--stdin'], { input: 'x' })).stdout.trim().length, 40);
});
