import type { CodeXRApi, SceneNoteEvent } from '../shared/api.ts';
import type { ChatAttachment } from '../shared/agents.ts';
import { SceneNoteCollection, sceneNoteMarkerPaths } from '@codexr/core/agent-prompts/sceneNotes';
import { t } from '../shared/i18n/i18n.ts';

/**
 * #591 (D7): the window's side of notes on scene nodes. The main process
 * hands in each note the scene added (placed in the open folder); it becomes a
 * chip in the active chat's composer, and the window keeps it here, in the
 * shared core's collection, while it waits there. The scene marks the files of
 * the waiting notes: the marker list follows every change, and goes again
 * when a scene opens. A chip removed, or sent with its message, releases its note.
 */
export interface SceneNotesStore {
    /** The notes waiting in a composer. */
    pending(): readonly ChatAttachment[];
    /** Their chips left the composer (removed, or sent). */
    release(ids: readonly string[]): void;
    /** A scene opened: it gets the current markers. */
    sceneOpened(): void;
}

export interface SceneNotesDeps {
    readonly api: Pick<CodeXRApi, 'analysis'>;
    /** Puts the chip in the active chat's composer (a new chat's when none is open); false when no chat could take it. */
    attach(item: ChatAttachment): Promise<boolean>;
    onStatus(message: string): void;
}

export function createSceneNotesStore(deps: SceneNotesDeps): SceneNotesStore {
    const notes = new SceneNoteCollection('scene-note');
    let lastMarkers = '';
    const syncMarkers = (force = false): void => {
        const paths = sceneNoteMarkerPaths(notes.list());
        const key = paths.join('\n');
        if (!force && key === lastMarkers) {
            return;
        }
        lastMarkers = key;
        deps.api.analysis.setSceneNoteMarkers(paths).catch(() => undefined);
    };
    notes.onDidChange(() => syncMarkers());

    const added = (event: SceneNoteEvent): void => {
        const note = notes.add(event);
        const where = note.path === '.' ? t('chat.sceneNote.projectFolder') : note.path;
        deps.attach({ kind: 'scene-note', note }).then((attached) => {
            if (attached) {
                deps.onStatus(t('chat.sceneNote.added', { path: where }));
            } else {
                notes.remove(note.id);
                deps.onStatus(t('chat.sceneNote.noChat', { path: where }));
            }
        }, () => {
            notes.remove(note.id);
            deps.onStatus(t('chat.sceneNote.noChat', { path: where }));
        });
    };
    deps.api.analysis.onDidAddSceneNote(added);

    return {
        pending: () => notes.list().map((note): ChatAttachment => ({ kind: 'scene-note', note })),
        release(ids) {
            for (const id of ids) {
                notes.remove(id);
            }
        },
        sceneOpened: () => syncMarkers(true),
    };
}
