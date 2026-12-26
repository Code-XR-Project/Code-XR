const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { scanDirectoryScope } = require('../../out/core/analysis/watchers/directorySnapshot.js');

function createTempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('scanDirectoryScope respects deep mode and ignores excluded directories', async () => {
    const root = createTempDir('codexr-scan-');
    const nested = path.join(root, 'src');
    const ignored = path.join(root, '.git');

    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(ignored, { recursive: true });

    fs.writeFileSync(path.join(root, 'app.ts'), 'export const app = 1;');
    fs.writeFileSync(path.join(root, 'notes.txt'), 'ignore me');
    fs.writeFileSync(path.join(nested, 'util.ts'), 'export const util = 2;');
    fs.writeFileSync(path.join(ignored, 'config'), 'hidden');

    const shallow = await scanDirectoryScope(root, false);
    assert.deepEqual(shallow.watchedDirectories.sort(), [root].sort());
    assert.deepEqual(shallow.files.map((entry) => path.basename(entry.filePath)).sort(), ['app.ts']);

    const deep = await scanDirectoryScope(root, true);
    assert.ok(deep.watchedDirectories.includes(root));
    assert.ok(deep.watchedDirectories.includes(nested));
    assert.equal(deep.watchedDirectories.some((directory) => directory.includes('.git')), false);
    assert.deepEqual(deep.files.map((entry) => path.basename(entry.filePath)).sort(), ['app.ts', 'util.ts']);

    fs.rmSync(root, { recursive: true, force: true });
});

test('#1393 a scene exported into the project is not watched as part of it', async (t) => {
    const root = createTempDir('codexr-scan-');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const exported = path.join(root, 'demo');
    fs.mkdirSync(exported);
    fs.writeFileSync(path.join(root, 'app.ts'), 'export const app = 1;');
    fs.writeFileSync(path.join(exported, 'main.js'), 'let a;');
    fs.writeFileSync(path.join(exported, 'codexr-export-manifest.json'), '{}');
    const inside = await scanDirectoryScope(root, true);
    assert.deepEqual([inside.files.map((entry) => entry.filePath), inside.watchedDirectories], [[path.join(root, 'app.ts')], [root]]);
    assert.equal((await scanDirectoryScope(exported, true)).files.length, 1, 'opened on its own');
});
