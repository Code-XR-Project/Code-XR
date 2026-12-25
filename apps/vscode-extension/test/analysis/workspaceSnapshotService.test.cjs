'use strict';

/** The scan behind Project Structure and Files by Language: how large a project it takes, and what makes it run again. */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const FILE = 1;
const FOLDER = 2;
const ROOT = path.resolve('/work/project');

/** `folders`: relative folder -> its [name, type] entries. */
async function withSnapshot(folders, body) {
    const changed = {};
    const watcher = { dispose() {} };
    for (const kind of ['Create', 'Delete', 'Change']) {
        watcher[`onDid${kind}`] = (listener) => { changed[kind] = listener; return { dispose() {} }; };
    }
    let reads = 0;
    const fake = createFakeVscode({ overrides: { workspace: {
        onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
        createFileSystemWatcher: () => watcher,
        fs: { readDirectory: async (uri) => { reads += 1; return folders[path.relative(ROOT, uri.fsPath).split(path.sep).join('/')]; } },
    } } });
    fake.vscode.RelativePattern = class {};
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const file = (relative) => fake.vscode.Uri.file(path.join(ROOT, relative));
            fake.vscode.workspace.workspaceFolders = [{ name: 'project', uri: file('.') }];
            const { WorkspaceSnapshotService } = requireOut('features/analysis/workspace/workspaceSnapshotService.js');
            const service = WorkspaceSnapshotService.getInstance(context);
            let events = 0;
            service.onDidChangeSnapshot(() => { events += 1; });
            await service.getSnapshot();
            await body({
                service,
                /** The folders read and the tree refreshes that `change` causes. */
                async after(change) {
                    reads = 0;
                    events = 0;
                    change((kind, relative) => changed[kind](file(relative)));
                    await new Promise((resolve) => setTimeout(resolve, 400));
                    return { reads, events };
                },
            });
            service.dispose();
        });
    } finally {
        context.cleanup?.();
    }
}

test('a folder with 150,000 data files does not empty the tree', async () => {
    const data = Array.from({ length: 150_000 }, (_, index) => [`f${index}.dat`, FILE]);
    await withSnapshot({ '': [['data', FOLDER], ['main.py', FILE]], data }, async ({ service }) => {
        const snapshot = await service.getSnapshot();
        assert.equal(snapshot.totalFiles, 150_001);
        assert.deepEqual(snapshot.supportedFiles.Python.files, ['main.py']);
        assert.deepEqual(snapshot.rootItems.map(({ name }) => name), ['data', 'main.py']);
    });
});

test('the project is scanned again for new and deleted files, not for saves or for folders it leaves out', async () => {
    await withSnapshot({ '': [['src', FOLDER], ['main.py', FILE]], src: [['a.py', FILE]] }, async ({ after }) => {
        assert.deepEqual(await after((fire) => fire('Create', 'src/b.py')), { reads: 2, events: 1 });
        assert.deepEqual(await after((fire) => fire('Delete', 'src/b.py')), { reads: 2, events: 1 });
        // A save redraws the lists sorted by date, from the scan there is.
        assert.deepEqual(await after((fire) => { fire('Change', 'main.py'); fire('Change', 'src/a.py'); }), { reads: 0, events: 1 });
        assert.deepEqual(await after((fire) => {
            fire('Create', 'node_modules/x/index.js');
            fire('Change', '.git/index');
            fire('Delete', 'src/__pycache__/a.pyc');
        }), { reads: 0, events: 0 });
    });
});
