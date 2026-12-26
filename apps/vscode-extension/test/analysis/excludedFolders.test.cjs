/**
 * #1168: the folders the person leaves out of the analysis reach every place
 * that walks a project: the watcher, the Git history and the Python backend.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const out = (...parts) => require(path.join(__dirname, '..', '..', 'out', 'core', ...parts));
const folders = out('analysis', 'watchers', 'excludedFolders.js');
const { shouldIgnoreDirectoryName } = out('analysis', 'watchers', 'analysisFilePolicy.js');
const { shouldMaterializeDirectoryFile } = out('history', 'gitSnapshotPlan.js');
const { buildAnalyzerCacheKey } = out('history', 'gitAnalysisShared.js');

test.afterEach(() => folders.setExcludedFolders([]));

test('names, separated by commas or in a list; a path or a pattern is not a name', () => {
    assert.deepEqual(folders.parseExcludedFolders(' vendor, "docs/" , ./Legacy,VENDOR,, '), ['vendor', 'docs', 'Legacy']);
    assert.deepEqual(folders.parseExcludedFolders(''), []);
    assert.deepEqual(folders.parseExcludedFolders(undefined), []);
    for (const typed of ['src/vendor', 'a\\b', '*.min', '..']) {
        assert.equal(folders.parseExcludedFolders(typed), undefined, typed);
    }
});

test('the watcher and the Git history skip them at any depth, whatever the case, and the backend is told', () => {
    const key = () => buildAnalyzerCacheKey('v1', 'abc', { targetPath: '/p', targetType: 'directory', isDeep: true });
    const before = key();
    assert.equal(shouldMaterializeDirectoryFile('src/Vendor/a.ts'), true);
    folders.setExcludedFolders(['vendor', 'src/not-a-name', 'docs']);
    assert.equal(shouldIgnoreDirectoryName('Vendor'), true);
    assert.equal(shouldIgnoreDirectoryName('src'), false);
    assert.equal(shouldIgnoreDirectoryName('node_modules'), true, 'on top of the usual ones');
    assert.equal(shouldMaterializeDirectoryFile('src/Vendor/a.ts'), false);
    assert.equal(folders.excludedFoldersValue(), 'vendor,docs');
    assert.notEqual(key(), before, 'a commit measured with the other list is measured again');
});

test('the extension hands codeXR.analysis.excludedFolders to the core, at start and on each change', async () => {
    const fake = createFakeVscode({ config: { 'codeXR.analysis.excludedFolders': ['vendor'] } });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const { excludedFoldersValue } = requireOut('core/analysis/watchers/excludedFolders.js');
        const { registerExcludedFolders } = requireOut('features/analysis/services/excludedFoldersSync.js');
        registerExcludedFolders(fakeExtensionContext());
        assert.equal(excludedFoldersValue(), 'vendor');
        fake.setConfig('codeXR.analysis.excludedFolders', ['docs']);
        fake.fireConfigChange('codeXR.analysis.excludedFolders');
        assert.equal(excludedFoldersValue(), 'docs');
    });
});
