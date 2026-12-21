const test = require('node:test');
const assert = require('node:assert/strict');
const { reviewGuidelinesFor, reviewCandidateFolders, normalizeWorkspacePath, ancestorFolders } = require('../../out/core/agent-review/reviewGuidelines.js');

// #590 (D6): the nearest REVIEW.md per changed file, shared by the IDE's Changes review and this extension's command.
test('each changed file takes its nearest REVIEW.md, the root one covering the rest (#590)', () => {
    const result = reviewGuidelinesFor(
        ['src/api/routes.ts', 'src/api/v2/handlers.ts', 'src/ui/button.ts', 'README.md', 'src/api/db.ts'],
        ['REVIEW.md', 'src/api/REVIEW.md', 'docs/REVIEW.md'],
    );
    assert.deepEqual(result, [
        { path: 'src/api/REVIEW.md', folder: 'src/api', covers: ['src/api/routes.ts', 'src/api/v2/handlers.ts', 'src/api/db.ts'] },
        { path: 'REVIEW.md', folder: '', covers: ['src/ui/button.ts', 'README.md'] },
    ]);
});

test('nearest first, then by how many files it covers, then by path (#590)', () => {
    const result = reviewGuidelinesFor(['b/x.ts', 'a/x.ts', 'a/y.ts', 'c/d/e.ts'], ['a/REVIEW.md', 'b/REVIEW.md', 'c/d/REVIEW.md']);
    assert.deepEqual(result.map((guideline) => guideline.path), ['c/d/REVIEW.md', 'a/REVIEW.md', 'b/REVIEW.md']);
});

test('Windows separators, duplicates, the exact name and a folder test (#590)', () => {
    const result = reviewGuidelinesFor(['src\\a.ts', './src/a.ts', 'src/b.ts', '../outside.ts', ''], ['src\\REVIEW.md', 'review.md', 'src/sub/Review.md']);
    assert.deepEqual(result, [{ path: 'src/REVIEW.md', folder: 'src', covers: ['src/a.ts', 'src/b.ts'] }]);
    assert.deepEqual(reviewGuidelinesFor(['lib/x.ts'], ['review.md']), []);
    const probed = [];
    const viaTest = reviewGuidelinesFor(['lib/deep/x.ts'], (folder) => {
        probed.push(folder);
        return folder === '';
    });
    assert.deepEqual(viaTest.map((guideline) => guideline.path), ['REVIEW.md']);
    assert.deepEqual(probed, ['lib/deep', 'lib', '']);
    assert.deepEqual(reviewGuidelinesFor(['x.ts'], () => {
        throw new Error('boom');
    }), []);
    assert.deepEqual(reviewGuidelinesFor(null, null), []);
});

test('path helpers (#590)', () => {
    assert.equal(normalizeWorkspacePath('\\a\\.\\b//c'), 'a/b/c');
    assert.equal(normalizeWorkspacePath('a/../b'), null);
    assert.deepEqual(ancestorFolders('a/b/c.ts'), ['a/b', 'a', '']);
    assert.deepEqual(ancestorFolders('c.ts'), ['']);
    assert.deepEqual(reviewCandidateFolders(['a/b/c.ts', 'a/d.ts', 'z.ts']), ['a/b', 'a', '']);
});
