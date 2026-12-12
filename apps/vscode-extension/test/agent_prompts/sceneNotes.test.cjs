/**
 * #591 (D7): notes on scene nodes, the shared core (core/agent-prompts/sceneNotes.ts)
 * and the server's placement and markers (core/server/analysis/sceneNotes.ts).
 * The scene side is test/analysis/sceneNotesRuntime.test.cjs; the Code-XR IDE
 * tests its chips and the agent's prompt block on top of these.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const notes = require('../../out/core/agent-prompts/sceneNotes.js');
const { placeSceneNote, sceneNoteMarkersPayload } = require('../../out/core/server/analysis/sceneNotes.js');

test('a scene note is checked and cleaned: kind, path, capped metrics and text', () => {
    assert.equal(notes.toSceneNoteInput(null), null);
    assert.equal(notes.toSceneNoteInput({ kind: 'function', path: 'a.ts' }), null);
    assert.equal(notes.toSceneNoteInput({ kind: 'file', path: '' }), null);
    assert.equal(notes.toSceneNoteInput({ kind: 'file', path: 'a\0b' }), null);
    assert.equal(notes.toSceneNoteInput({ kind: 'file', path: 'a.ts', text: 42 }), null);
    const note = notes.toSceneNoteInput({
        kind: 'file', path: 'src/a.ts',
        metrics: ['totalLines (height):   500', 7, '', ...Array.from({ length: 12 }, (_, i) => `m${i}: ${i}`)],
        text: '  Split this file.\r\n\r\n\r\n\r\nIt does two things.  ',
    });
    assert.deepEqual(note.metrics.slice(0, 2), ['totalLines (height): 500', 'm0: 0']);
    assert.equal(note.metrics.length, notes.SCENE_NOTE_MAX_METRICS);
    assert.equal(note.text, 'Split this file.\n\nIt does two things.');
    assert.equal(notes.toSceneNoteInput({ kind: 'folder', path: 'src' }).text, '', 'a headset note has no text');
    assert.equal(notes.toSceneNoteInput({ kind: 'file', path: 'a.ts', text: 'x'.repeat(5000) }).text.length, notes.SCENE_NOTE_MAX_TEXT);
});

test('the prompt names each node, its metrics as the scene showed them, and the note', () => {
    assert.equal(notes.sceneNotesPrompt([]), '');
    const one = notes.sceneNotesPrompt([{ kind: 'file', path: 'src/a.ts', metrics: ['totalLines (height): 500'], text: 'Split this file.' }]);
    assert.equal(one, [
        'Note pinned on the Code-XR scene of this project (the node, its metrics as the scene shows them, and what the person wrote):',
        '',
        '1. File `src/a.ts`',
        '   Metrics: totalLines (height): 500',
        '   Note: Split this file.',
    ].join('\n'));
    const many = notes.sceneNotesPrompt([
        { kind: 'folder', path: 'src/util', metrics: ['files: 4'], text: 'Why so many helpers?\nMerge them?' },
        { kind: 'folder', path: '.', metrics: [], text: '' },
        { kind: 'file', path: 'we`ird.ts', metrics: [], text: 'x' },
    ]);
    assert.match(many, /^Notes pinned on the Code-XR scene of this project \(3;/);
    assert.match(many, /1\. Folder `src\/util`\n {3}Metrics: files: 4\n {3}Note: Why so many helpers\?\n {3}Merge them\?/);
    assert.match(many, /2\. Folder `\.` \(the project folder\)\n {3}Metrics: none shown\n {3}Note: \(no text; the person pointed at this node\)/);
    assert.match(many, /3\. File `` we`ird\.ts ``/);
    assert.equal(notes.sceneNoteLabel({ path: 'src/a.ts' }), 'Note: src/a.ts');
    assert.equal(notes.sceneNoteLabel({ path: '.' }), 'Note: (project folder)');
});

test('the collection keeps one note per node, caps the count, and reports every change', () => {
    const collection = new notes.SceneNoteCollection('t');
    let changes = 0;
    const off = collection.onDidChange(() => { changes++; });
    const first = collection.add({ kind: 'file', path: './src\\a.ts/', metrics: [], text: 'one' });
    assert.equal(first.path, 'src/a.ts');
    assert.equal(first.id, 't-1');
    collection.add({ kind: 'folder', path: 'src', metrics: [], text: '' });
    const again = collection.add({ kind: 'file', path: 'src/a.ts', metrics: [], text: 'two' });
    assert.deepEqual(collection.list().map((note) => note.text), ['', 'two'], 'a second note on a node replaces the first');
    assert.deepEqual(notes.sceneNoteMarkerPaths(collection.list()), ['src/a.ts'], 'folders get no marker');
    assert.equal(collection.remove(again.id), true);
    assert.equal(collection.remove('missing'), false);
    for (let index = 0; index < notes.SCENE_NOTE_MAX_NOTES + 3; index++) {
        collection.add({ kind: 'file', path: `f${index}.ts`, metrics: [], text: '' });
    }
    assert.equal(collection.size, notes.SCENE_NOTE_MAX_NOTES);
    assert.equal(collection.list()[0].path, 'f3.ts', 'the oldest gave way');
    const taken = collection.take();
    assert.equal(taken.length, notes.SCENE_NOTE_MAX_NOTES);
    assert.equal(collection.size, 0);
    const before = changes;
    collection.take();
    assert.equal(changes, before, 'taking nothing changes nothing');
    off();
    collection.add({ kind: 'file', path: 'x.ts', metrics: [], text: '' });
    assert.equal(changes, before);
});

test('the server places a note only inside the analysed folder and an open workspace folder', () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-notes-'));
    try {
        const analysed = path.join(workspace, 'app');
        fs.mkdirSync(path.join(analysed, 'src'), { recursive: true });
        fs.writeFileSync(path.join(analysed, 'src', 'a.ts'), 'export {};\n');
        fs.writeFileSync(path.join(workspace, 'outside.ts'), '');
        const real = fs.realpathSync(workspace);

        assert.deepEqual(placeSceneNote(analysed, [workspace], 'file', 'src/a.ts'), { absolutePath: path.join(analysed, 'src', 'a.ts'), workspacePath: 'app/src/a.ts' });
        assert.equal(placeSceneNote(analysed, [workspace], 'file', path.join(analysed, 'src', 'a.ts')).workspacePath, 'app/src/a.ts', 'absolute paths too');
        assert.equal(placeSceneNote(analysed, [workspace], 'folder', 'src').workspacePath, 'app/src');
        assert.equal(placeSceneNote(analysed, [analysed], 'folder', '.').workspacePath, '.', 'the analysed folder itself');
        assert.equal(placeSceneNote(analysed, [workspace], 'folder', 'src/a.ts'), null, 'the kind must match');
        assert.equal(placeSceneNote(analysed, [workspace], 'file', '../outside.ts'), null, 'outside the analysed folder');
        assert.equal(placeSceneNote(analysed, [workspace], 'file', 'src/missing.ts'), null);
        assert.equal(placeSceneNote(analysed, [path.join(real, 'other')], 'file', 'src/a.ts'), null, 'outside every workspace folder');

        assert.deepEqual(sceneNoteMarkersPayload(analysed, [path.join(analysed, 'src', 'a.ts'), path.join(workspace, 'outside.ts'), path.join(analysed, 'src', 'a.ts')]), { paths: ['src/a.ts'] });
    } finally {
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});
