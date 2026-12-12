// #591 (D7): notes on scene nodes in the IDE: the scene bridge message, the
// chip's attachment as the composer sends it, and the window's store (chips
// in the active chat, markers in the scene, released when sent or removed).
// The shared core (the note's checks, the prompt text, the collection), the
// server's placement and the scene runtime are tested in the extension
// (test/agent_prompts/sceneNotes.test.cjs, test/analysis/sceneNotesRuntime.test.cjs);
// the agent's block is in agentSessions.test.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CodeXRApi, SceneNoteEvent } from '../src/shared/api.ts';
import type { ChatAttachment } from '../src/shared/agents.ts';
import { toSceneBridgeMessage } from '../src/shared/sceneBridge.ts';
import { attachmentLabel, promptAttachmentsFor, type ComposerSnapshots } from '../src/renderer/agentFirst/chatModel.ts';
import { createSceneNotesStore } from '../src/renderer/sceneNotesStore.ts';
import { en } from '../src/shared/i18n/messages.en.ts';
import { es } from '../src/shared/i18n/messages.es.ts';

function fakeApi() {
    const markers: string[][] = [];
    let listener: ((event: SceneNoteEvent) => void) | null = null;
    const analysis = {
        onDidAddSceneNote: (next: (event: SceneNoteEvent) => void) => {
            listener = next;
            return () => { listener = null; };
        },
        setSceneNoteMarkers: (paths: readonly string[]) => {
            markers.push([...paths]);
            return Promise.resolve();
        },
    };
    return {
        api: { analysis } as unknown as Pick<CodeXRApi, 'analysis'>,
        markers,
        add: (event: SceneNoteEvent) => listener?.(event),
    };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the scene bridge carries a note as an object, checked again in the main process', () => {
    it('accepts an object note and nothing else', () => {
        assert.deepEqual(toSceneBridgeMessage({ type: 'scene-note', note: { kind: 'file', path: 'a.ts' } }), { type: 'scene-note', note: { kind: 'file', path: 'a.ts' } });
        assert.equal(toSceneBridgeMessage({ type: 'scene-note', note: 'a.ts' }), null);
        assert.equal(toSceneBridgeMessage({ type: 'scene-note', note: ['a.ts'] }), null);
        assert.equal(toSceneBridgeMessage({ type: 'scene-note' }), null);
    });
});

describe('a scene note chip in the composer', () => {
    const snapshots: ComposerSnapshots = { selection: () => null, activeFile: () => null, problems: () => '', terminal: () => '' };
    it('is sent as the note without its id, and labelled by its node', () => {
        const note = { id: 'scene-note-1', kind: 'file' as const, path: 'src/a.ts', metrics: ['totalLines (height): 500'], text: 'Split it' };
        const out = promptAttachmentsFor('look', [{ kind: 'scene-note', note }], snapshots, [], []);
        assert.deepEqual(out, [{ kind: 'scene-note', note: { kind: 'file', path: 'src/a.ts', metrics: ['totalLines (height): 500'], text: 'Split it' } }]);
        assert.equal(attachmentLabel(out[0]!), 'Note: src/a.ts');
    });
});

describe('the window\'s scene notes store', () => {
    it('puts each note in the active chat as a chip, marks its file, and unmarks it when the chip goes', async () => {
        const { api, markers, add } = fakeApi();
        const attached: ChatAttachment[] = [];
        const statuses: string[] = [];
        const store = createSceneNotesStore({ api, attach: (item) => { attached.push(item); return Promise.resolve(true); }, onStatus: (message) => statuses.push(message) });
        add({ kind: 'file', path: 'src/a.ts', metrics: [], text: 'Why so long?' });
        add({ kind: 'folder', path: 'src', metrics: ['files: 3'], text: '' });
        await flush();
        assert.deepEqual(attached.map((item) => (item.kind === 'scene-note' ? [item.note.kind, item.note.path, item.note.text] : null)), [['file', 'src/a.ts', 'Why so long?'], ['folder', 'src', '']]);
        assert.deepEqual(markers, [['src/a.ts']], 'only files are marked, once per change of the list');
        assert.equal(statuses.at(-1), en['chat.sceneNote.added'].replace('{path}', 'src'));
        assert.equal(store.pending().length, 2);

        store.sceneOpened();
        assert.deepEqual(markers.at(-1), ['src/a.ts'], 'a scene that opens gets the markers');

        const first = attached[0];
        assert.ok(first?.kind === 'scene-note');
        store.release([first.note.id]);
        assert.deepEqual(markers.at(-1), [], 'the chip went: so does its marker');
        assert.equal(store.pending().length, 1);
    });

    it('drops a note no chat could take, and says so', async () => {
        const { api, markers, add } = fakeApi();
        const statuses: string[] = [];
        const store = createSceneNotesStore({ api, attach: () => Promise.resolve(false), onStatus: (message) => statuses.push(message) });
        add({ kind: 'file', path: 'a.ts', metrics: [], text: '' });
        await flush();
        assert.equal(store.pending().length, 0);
        assert.deepEqual(markers.at(-1), []);
        assert.equal(statuses.at(-1), en['chat.sceneNote.noChat'].replace('{path}', 'a.ts'));
    });

    it('has every string in Spanish too', () => {
        for (const key of ['chat.sceneNote.noText', 'chat.sceneNote.added', 'chat.sceneNote.noChat', 'chat.sceneNote.projectFolder'] as const) {
            assert.ok(es[key] && es[key] !== en[key], key);
        }
    });
});
