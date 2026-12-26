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
const { GitTimelineBlobIndex } = require('../../out/core/history/gitTimelineBlobIndex.js');
const { GitAnalysisSourceCatalog } = require('../../out/core/history/gitAnalysisEligibility.js');
const { gitOfflineEnvironment } = require('../../out/core/history/gitOfflineEnvironment.js');
const { withRepositorySizes } = require('../../out/core/history/workingCopySizes.js');

const identity = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd, ...args) => childProcess.execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...identity }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function withRepository(run, ...initOptions) {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-working-copy-')));
    const repo = path.join(base, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '--quiet', '-b', 'main', ...initOptions);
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

/** The files a comparison copies and the ones an export indexes for HEAD, each with its text. */
async function filesOfHead(repo, base, target = repo) {
    const sha = git(repo, 'rev-parse', 'HEAD');
    const source = { id: 'head', kind: 'gitRef', refType: 'commit', refName: sha, commitSha: sha, label: 'HEAD' };
    const service = new GitRepositoryService(target, path.join(base, 'snapshots-head'));
    const relative = path.relative(repo, target).split(path.sep).join('/') || '.';
    const index = new GitTimelineBlobIndex(repo, relative, 'directory', true);
    try {
        const { targetPath, warnings } = await service.materialize(source);
        const copied = {};
        for (const name of fs.readdirSync(targetPath, { recursive: true })) {
            const file = path.join(targetPath, name);
            if (fs.statSync(file).isFile()) {
                copied[name.split(path.sep).join('/')] = fs.readFileSync(file, 'utf8');
            }
        }
        const [revision] = await index.build([source]);
        const indexed = {};
        for (const file of revision.files) {
            indexed[file.relativePath] = (await index.readBlob(file.blobSha)).toString('utf8');
        }
        return { copied, indexed, warnings, indexWarnings: revision.warnings, failureReason: revision.failureReason };
    } finally {
        await index.dispose();
        await service.dispose();
    }
}

const POSIX_ONLY = process.platform === 'win32' ? 'the file system cannot hold these names' : false;

test('an exported scene in a commit is none of its files, as in the working copy (#1393)', () => withRepository(async ({ base, repo }) => {
    fs.mkdirSync(path.join(repo, 'app', 'demo', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'app', 'a.py'), 'a = 1\n');
    fs.writeFileSync(path.join(repo, 'app', 'demo', 'main.js'), 'let a;\n');
    fs.writeFileSync(path.join(repo, 'app', 'demo', 'lib', 'xr.js'), 'let b;\n');
    fs.writeFileSync(path.join(repo, 'app', 'demo', 'codexr-export-manifest.json'), '{}');
    git(repo, 'add', '-A');
    git(repo, 'commit', '--quiet', '-m', 'one');
    for (const target of [repo, path.join(repo, 'app')]) {
        const { copied, indexed } = await filesOfHead(repo, base, target);
        const only = [target === repo ? 'app/a.py' : 'a.py'];
        assert.deepEqual([Object.keys(copied), Object.keys(indexed)], [only, only]);
    }
    // The export itself, analysed on purpose.
    const { copied, indexed } = await filesOfHead(repo, base, path.join(repo, 'app', 'demo'));
    assert.deepEqual([Object.keys(copied).sort(), Object.keys(indexed).sort()], [['lib/xr.js', 'main.js'], ['lib/xr.js', 'main.js']]);
}));

test('a symbolic link in a revision is the file it points at, as in the working copy', { skip: POSIX_ONLY }, () => withRepository(async ({ base, repo }) => {
    fs.mkdirSync(path.join(repo, 'lib'));
    fs.writeFileSync(path.join(repo, 'lib', 'real.py'), 'a = 1\nb = 2\n');
    fs.symlinkSync('lib/real.py', path.join(repo, 'link.py'));
    fs.symlinkSync('nowhere.py', path.join(repo, 'dangling.py'));
    fs.symlinkSync('../outside.py', path.join(repo, 'outside.py'));
    git(repo, 'add', '-A');
    git(repo, 'commit', '--quiet', '-m', 'one');
    const expected = { 'lib/real.py': 'a = 1\nb = 2\n', 'link.py': 'a = 1\nb = 2\n' };
    const head = await filesOfHead(repo, base);
    assert.deepEqual(head.copied, expected);
    assert.deepEqual(head.indexed, expected);
    assert.equal(head.warnings.length, 2);
    assert.equal(head.indexWarnings.length, 2);
    // Git for Windows checks a link out as a small text file: both sides are that text.
    git(repo, 'config', 'core.symlinks', 'false');
    const plain = await filesOfHead(repo, base);
    assert.equal(plain.copied['link.py'], 'lib/real.py');
    assert.equal(plain.indexed['link.py'], 'lib/real.py');
}));

test('names with a line break and a repository folder that ends in a space are read', { skip: POSIX_ONLY }, () => withRepository(async ({ base, repo }) => {
    const spaced = `${repo} `;
    fs.renameSync(repo, spaced);
    for (const folder of ['s', '[slug]', ':(top)x']) {
        fs.mkdirSync(path.join(spaced, folder));
        fs.writeFileSync(path.join(spaced, folder, 'two\nlines.py'), 'a = 1\n');
    }
    git(spaced, 'add', '-A');
    git(spaced, 'commit', '--quiet', '-m', 'one');
    const all = await filesOfHead(spaced, base);
    assert.deepEqual(Object.keys(all.copied).sort(), [':(top)x/two\nlines.py', '[slug]/two\nlines.py', 's/two\nlines.py']);
    assert.deepEqual(all.copied, all.indexed);
    for (const folder of ['[slug]', ':(top)x']) {
        const one = await filesOfHead(spaced, base, path.join(spaced, folder));
        assert.deepEqual(one.copied, { 'two\nlines.py': 'a = 1\n' }, folder);
        const { workingTreeDirty } = await new GitRepositoryService(path.join(spaced, folder), path.join(base, 'snapshots')).listReferences();
        assert.equal(workingTreeDirty, false);
    }
}));

test('a SHA-256 repository offers its history', () => withRepository(async ({ base, repo, service }) => {
    fs.writeFileSync(path.join(repo, 'a.py'), 'a = 1\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '--quiet', '-m', 'one');
    git(repo, 'tag', 'v1');
    const { sources } = await service().listReferences();
    assert.deepEqual(sources.map((source) => source.refType ?? source.kind), ['workingCopy', 'tag', 'commit']);
    assert.equal((await service().listTimelineSources()).length, 1);
    const head = await filesOfHead(repo, base);
    assert.deepEqual(head.copied, { 'a.py': 'a = 1\n' });
    assert.deepEqual(head.indexed, { 'a.py': 'a = 1\n' });
}, '--object-format=sha256'));

test('Git answers in English and never holds a lock the user needs', () => {
    const environment = gitOfflineEnvironment({ PATH: 'x', LANG: 'es_ES.UTF-8', LC_ALL: 'es_ES.UTF-8', LANGUAGE: 'es' });
    assert.equal(environment.LC_ALL, 'C', 'the messages of a partial clone are recognised by their English text');
    assert.equal(environment.GIT_OPTIONAL_LOCKS, '0', 'git status takes index.lock to refresh the index');
});

test('revisions of a partial clone are offered again once their files were fetched', () => withRepository(async ({ base, repo }) => {
    fs.writeFileSync(path.join(repo, 'a.py'), 'a = 1\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '--quiet', '-m', 'one');
    fs.writeFileSync(path.join(repo, 'a.py'), 'a = 2\n');
    git(repo, 'commit', '--quiet', '-am', 'two');
    git(repo, 'config', 'uploadpack.allowFilter', 'true');
    const clone = path.join(base, 'clone');
    git(base, 'clone', '--quiet', '--filter=blob:none', `file://${repo}`, clone);
    fs.writeFileSync(path.join(base, 'data.json'), '[{"filePath":"a.py"}]');
    const service = new GitRepositoryService(clone, path.join(base, 'snapshots'));
    const catalog = new GitAnalysisSourceCatalog('directory', true, path.join(base, 'data.json'));
    const offered = async () => {
        const { sources, repositoryRoot, targetRelativePath } = await service.listReferences();
        const filtered = await catalog.filterSources({ repositoryRoot, targetRelativePath, sources });
        return filtered.sources.filter((source) => source.refType === 'commit').length;
    };
    try {
        assert.equal(await offered(), 1);
        git(clone, 'fetch', '--quiet', '--refetch', '--no-filter');
        assert.equal(await offered(), 2);
    } finally {
        await catalog.dispose();
    }
}));
