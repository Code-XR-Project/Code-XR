const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
    discoverInstructionFiles, estimateTokens, findRepoRoot, foldersUpTo, isWindowsPath, joinPath, parentFolder, relativeTo, sameFolder,
    readersText, oversizeReason, OVERSIZE_TOKENS,
} = require('../../out/core/agent-context/instructionFiles.js');
const { readInstructionFiles } = require('../../out/core/agent-context/instructionFilesFs.js');

// #944 (M3): the instruction files an agent loads, shared by the IDE's context inspector and "Code-XR: Show Agent Context Files".

/** A fake file system over a map of absolute file path -> length, in the paths' own flavour. */
function fakeFs(files, separator) {
    const split = (value) => value.split(/[\\/]/u).filter(Boolean);
    const norm = (value) => (separator === '\\' ? value.replace(/\//gu, '\\').toLowerCase().replace(/\\+$/u, '') : value.replace(/\/+$/u, '') || '/');
    return {
        async list(folder) {
            const key = norm(folder);
            const entries = new Map();
            for (const file of Object.keys(files)) {
                const canon = norm(file);
                const prefix = key === '/' ? '/' : `${key}${separator}`;
                if (!canon.startsWith(prefix)) {
                    continue;
                }
                const rest = split(file.slice(prefix.length));
                if (rest.length === 0) {
                    continue;
                }
                entries.set(rest[0], rest.length === 1 && files[file] !== 'dir' ? 'file' : 'directory');
            }
            if (entries.size === 0) {
                throw new Error(`ENOENT ${folder}`);
            }
            return [...entries].map(([name, kind]) => ({ name, kind }));
        },
        async size(file) {
            const match = Object.keys(files).find((candidate) => norm(candidate) === norm(file));
            if (match === undefined || files[match] === 'dir') {
                throw new Error('ENOENT');
            }
            return files[match];
        },
    };
}

test('the estimate is characters / 4 rounded up, never negative (#944)', () => {
    assert.equal(estimateTokens(0), 0);
    assert.equal(estimateTokens(-3), 0);
    assert.equal(estimateTokens(1), 1);
    assert.equal(estimateTokens(4000), 1000);
    assert.equal(estimateTokens(4001), 1001);
});

test('POSIX and Windows path helpers (#944)', () => {
    assert.equal(isWindowsPath('C:\\code\\app'), true);
    assert.equal(isWindowsPath('c:/code/app'), true);
    assert.equal(isWindowsPath('\\\\server\\share\\app'), true);
    assert.equal(isWindowsPath('/home/a/app'), false);
    assert.equal(joinPath('/home/a', '.claude/rules'), '/home/a/.claude/rules');
    assert.equal(joinPath('C:\\code', '.claude/rules'), 'C:\\code\\.claude\\rules');
    assert.equal(joinPath('/', 'CLAUDE.md'), '/CLAUDE.md');
    assert.equal(joinPath('C:\\', 'CLAUDE.md'), 'C:\\CLAUDE.md');
    assert.equal(parentFolder('/home/a/app'), '/home/a');
    assert.equal(parentFolder('/home'), '/');
    assert.equal(parentFolder('/'), null);
    assert.equal(parentFolder('C:\\code\\app\\'), 'C:\\code');
    assert.equal(parentFolder('C:\\code'), 'C:\\');
    assert.equal(parentFolder('C:\\'), null);
    assert.equal(parentFolder('\\\\server\\share\\app'), '\\\\server\\share');
    assert.equal(parentFolder('\\\\server\\share'), null);
    assert.equal(sameFolder('C:\\Code\\App', 'c:/code/app/'), true);
    assert.equal(sameFolder('/home/A', '/home/a'), false);
    assert.equal(relativeTo('C:\\Code', 'c:\\code\\apps\\CLAUDE.md'), 'apps/CLAUDE.md');
    assert.equal(relativeTo('/repo', '/repo/apps/CLAUDE.md'), 'apps/CLAUDE.md');
    assert.equal(relativeTo('/repo', '/repository/CLAUDE.md'), null);
    assert.deepEqual(foldersUpTo('/repo/apps/ide', '/repo'), ['/repo/apps/ide', '/repo/apps', '/repo']);
    assert.deepEqual(foldersUpTo('C:\\repo\\apps\\ide', 'c:\\REPO'), ['C:\\repo\\apps\\ide', 'C:\\repo\\apps', 'C:\\repo']);
    assert.deepEqual(foldersUpTo('/elsewhere', '/repo'), ['/elsewhere']);
    assert.deepEqual(foldersUpTo('/repo/a', null), ['/repo/a']);
});

test('POSIX: the folder\'s files, its rules folders, and CLAUDE.md / AGENTS.md on the way up to the repository root (#944)', async () => {
    const files = {
        '/home/me/.git/HEAD': 10, // above the repository: never read
        '/home/me/CLAUDE.md': 100,
        '/work/repo/.git/HEAD': 10,
        '/work/repo/CLAUDE.md': 4000,
        '/work/repo/AGENTS.md': 30000,
        '/work/repo/README.md': 9000,
        '/work/repo/apps/CLAUDE.md': 800,
        '/work/repo/apps/ide/CLAUDE.md': 1200,
        '/work/repo/apps/ide/GEMINI.md': 40,
        '/work/repo/apps/ide/claude.md.bak': 40,
        '/work/repo/apps/ide/.claude/CLAUDE.md': 400,
        '/work/repo/apps/ide/.claude/rules/style.md': 1000,
        '/work/repo/apps/ide/.claude/rules/nested/tests.md': 2000,
        '/work/repo/apps/ide/.claude/rules/notes.txt': 2000,
        '/work/repo/apps/ide/.cursor/rules/react.mdc': 600,
        '/work/repo/apps/ide/.cursor/rules/old.md': 60,
        '/work/repo/apps/ide/.cursor/rules/img.png': 60,
    };
    const report = await discoverInstructionFiles(fakeFs(files, '/'), '/work/repo/apps/ide/');
    assert.equal(report.repoRoot, '/work/repo');
    assert.equal(report.folder, '/work/repo/apps/ide');
    assert.deepEqual(report.files.map((file) => [file.display, file.scope, file.tokens, file.oversize]), [
        ['apps/ide/CLAUDE.md', 'folder', 300, false],
        ['apps/ide/.claude/CLAUDE.md', 'folder', 100, false],
        ['apps/ide/GEMINI.md', 'folder', 10, false],
        ['apps/ide/.claude/rules/nested/tests.md', 'folder', 500, false],
        ['apps/ide/.claude/rules/style.md', 'folder', 250, false],
        ['apps/ide/.cursor/rules/old.md', 'folder', 15, false],
        ['apps/ide/.cursor/rules/react.mdc', 'folder', 150, false],
        ['apps/CLAUDE.md', 'parent', 200, false],
        ['CLAUDE.md', 'parent', 1000, false],
        ['AGENTS.md', 'parent', 7500, true],
    ]);
    assert.equal(report.files[0].path, '/work/repo/apps/ide/CLAUDE.md');
    assert.equal(report.totalTokens, report.files.reduce((sum, file) => sum + file.tokens, 0));
    assert.equal(report.threshold, OVERSIZE_TOKENS);
    assert.equal(readersText(report.files.at(-1).readBy), 'Codex, Gemini CLI');
    assert.match(oversizeReason(5000), /Over 5,000 estimated tokens/);
});

test('Windows: drive letters, backslashes, a case-insensitive repository root and a custom threshold (#944)', async () => {
    const files = {
        'C:\\Work\\Repo\\.git': 'dir',
        'C:\\Work\\Repo\\.git\\HEAD': 10,
        'C:\\Work\\Repo\\AGENTS.md': 2400,
        'C:\\Work\\Repo\\pkg\\CLAUDE.local.md': 9000,
        'C:\\Work\\Repo\\pkg\\.cursor\\rules\\a.mdc': 10,
    };
    const report = await discoverInstructionFiles(fakeFs(files, '\\'), 'c:\\work\\repo\\pkg', { threshold: 2000 });
    assert.equal(report.repoRoot, 'c:\\work\\repo');
    assert.deepEqual(report.files.map((file) => [file.path, file.display, file.oversize]), [
        ['c:\\work\\repo\\pkg\\CLAUDE.local.md', 'pkg/CLAUDE.local.md', true],
        ['c:\\work\\repo\\pkg\\.cursor\\rules\\a.mdc', 'pkg/.cursor/rules/a.mdc', false],
        ['c:\\work\\repo\\AGENTS.md', 'AGENTS.md', false],
    ]);
    assert.equal(report.threshold, 2000);
});

test('outside a repository only the folder is read; a worktree\'s .git file marks the root (#944)', async () => {
    const outside = await discoverInstructionFiles(fakeFs({ '/a/CLAUDE.md': 8, '/a/b/AGENTS.md': 8 }, '/'), '/a/b');
    assert.equal(outside.repoRoot, null);
    assert.deepEqual(outside.files.map((file) => file.display), ['AGENTS.md']);
    const worktree = fakeFs({ '/wt/x/.git': 20, '/wt/x/CLAUDE.md': 8, '/wt/CLAUDE.md': 8 }, '/');
    assert.equal(await findRepoRoot(worktree, '/wt/x'), '/wt/x');
    const none = await discoverInstructionFiles(worktree, '/wt/x', { repoRoot: null });
    assert.deepEqual(none.files.map((file) => file.display), ['CLAUDE.md']);
});

test('the Node adapter reads a real folder (#944)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-instr-'));
    try {
        fs.mkdirSync(path.join(root, '.git'));
        fs.mkdirSync(path.join(root, 'sub', '.claude', 'rules'), { recursive: true });
        fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'x'.repeat(41));
        fs.writeFileSync(path.join(root, 'sub', '.claude', 'rules', 'r.md'), 'ñ'.repeat(8));
        const report = await readInstructionFiles(path.join(root, 'sub'));
        assert.equal(fs.realpathSync(report.repoRoot), fs.realpathSync(root));
        assert.deepEqual(report.files.map((file) => [file.display, file.chars, file.tokens]), [
            ['sub/.claude/rules/r.md', 8, 2],
            ['CLAUDE.md', 41, 11],
        ]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
