import * as fs from 'fs';
import * as path from 'path';
import { getHost } from '../../host/hostRegistry';
import { getActiveServerRegistry } from '../registry/activeServerRegistry';
import { getLogger } from '../../../platform/logging/sink';
import { SceneNoteCollection, toSceneNoteInput, type SceneNote, type SceneNoteInput } from '../../agent-prompts/sceneNotes';
import { scenePathOf } from './sceneReveal';
import type { OpenInEditorSender } from './editorNavigation';

const logger = getLogger('SCENE_NOTES');

/**
 * #591 (D7): the server's side of scene notes, shared by every host.
 *
 * - A scene sends `scene-note` over the room (VS Code, and any scene opened
 *   outside the Code-XR IDE's own view, which uses its scene bridge instead).
 *   Only a peer on this machine may add one, never a guest through a tunnel
 *   or the LAN: a note becomes part of a prompt. The node must be inside both
 *   the analysed folder and an open workspace folder. The note waits in
 *   `pendingSceneNotes()` until the host sends or copies it.
 * - `showSceneNoteMarkers` tells the scenes which files carry a note not sent
 *   yet (`scene-note-markers`, paths relative to each scene's analysed folder),
 *   so the scene marks those buildings.
 */

function isInside(root: string, candidate: string): boolean {
    const relative = path.relative(path.resolve(root), path.resolve(candidate));
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function realOrResolved(folder: string): string {
    try {
        return fs.realpathSync(folder);
    } catch {
        return path.resolve(folder);
    }
}

/** The real path of `candidate` when it exists as a file (or a folder, for `folder`), else null. */
function existingOfKind(candidate: string, kind: SceneNoteInput['kind']): string | null {
    try {
        const real = fs.realpathSync(candidate);
        const stat = fs.statSync(real);
        return (kind === 'file' ? stat.isFile() : stat.isDirectory()) ? real : null;
    } catch {
        return null;
    }
}

/** Where a placed note's node is: its absolute path and its path relative to the workspace folder holding it. */
export interface SceneNotePlace {
    readonly absolutePath: string;
    /** Forward slashes; '.' for the workspace folder itself. */
    readonly workspacePath: string;
}

/**
 * The node a scene note names, or null. `requested` is relative to the
 * analysed folder or absolute (a scene may strip a Windows drive letter: such
 * a path is tried on the analysed folder's own drive). It must exist with the
 * note's kind, inside the analysed folder and an open workspace folder, also
 * after following links.
 */
export function placeSceneNote(analysisRoot: string, workspaceFolders: readonly string[], kind: SceneNoteInput['kind'], requested: string): SceneNotePlace | null {
    const posixAbsolute = requested.startsWith('/') || requested.startsWith('\\');
    const candidate = path.isAbsolute(requested) || posixAbsolute
        ? path.resolve(path.parse(path.resolve(analysisRoot)).root, requested.replace(/^[\\/]+/, ''))
        : path.resolve(analysisRoot, ...requested.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.'));
    if (!isInside(analysisRoot, candidate)) {
        return null;
    }
    const real = existingOfKind(candidate, kind);
    if (real === null || !isInside(realOrResolved(analysisRoot), real)) {
        return null;
    }
    const folder = workspaceFolders.find((root) => isInside(realOrResolved(root), real));
    if (!folder) {
        return null;
    }
    const relative = path.relative(realOrResolved(folder), real).split(path.sep).join('/');
    return { absolutePath: candidate, workspacePath: relative === '' ? '.' : relative };
}

/** The notes waiting in this process, with where each node is on disk (for the markers). */
export class PendingSceneNotes {
    readonly notes = new SceneNoteCollection();
    /**
     * Whether the scenes' markers follow these notes (VS Code). A host that
     * hands the notes on and marks them itself (the Code-XR IDE, per window)
     * turns it off, or this collection's empty list would wipe its markers.
     */
    markersFollowNotes = true;
    private readonly places = new Map<string, string>();

    constructor() {
        this.notes.onDidChange(() => {
            const ids = new Set(this.notes.list().map((note) => note.id));
            for (const id of [...this.places.keys()]) {
                if (!ids.has(id)) {
                    this.places.delete(id);
                }
            }
        });
    }

    add(input: SceneNoteInput, place: SceneNotePlace): SceneNote {
        const note = this.notes.add({ ...input, path: place.workspacePath });
        this.places.set(note.id, place.absolutePath);
        // The collection reported its change before the place was known: the markers follow now.
        if (this.markersFollowNotes) {
            showSceneNoteMarkers(this.markerFiles());
        }
        return note;
    }

    /**
     * Takes every note out with where its node is on disk: a host that keeps
     * the notes elsewhere (the Code-XR IDE's chat composers) collects them.
     */
    takeWithPlaces(): { note: SceneNote; absolutePath: string }[] {
        const placed = this.notes.list().map((note) => ({ note, absolutePath: this.places.get(note.id) ?? '' })).filter((entry) => entry.absolutePath !== '');
        this.notes.take();
        return placed;
    }

    /** Absolute paths of the files that carry a note. */
    markerFiles(): string[] {
        return [...new Set(this.notes.list().filter((note) => note.kind === 'file').map((note) => this.places.get(note.id)).filter((file): file is string => file !== undefined))];
    }
}

let pending: PendingSceneNotes | null = null;

/** The process's waiting notes (created on first use); its markers follow every change. */
export function pendingSceneNotes(): PendingSceneNotes {
    if (!pending) {
        const created = new PendingSceneNotes();
        created.notes.onDidChange(() => {
            if (created.markersFollowNotes) {
                showSceneNoteMarkers(created.markerFiles());
            }
        });
        pending = created;
    }
    return pending;
}

/**
 * Answers a `scene-note` room message: places the note and adds it to the
 * waiting notes, or replies `scene-note-refused`. Only a peer on this machine.
 */
export function handleSceneNoteMessage(sender: OpenInEditorSender, payload: unknown, analysisRoot: string | null): boolean {
    const input = toSceneNoteInput(payload);
    const place = sender.local && input && analysisRoot !== null ? placeSceneNote(analysisRoot, getHost().workspaceFolders(), input.kind, input.path) : null;
    if (!input || !place) {
        logger.warn(`scene-note refused (local: ${sender.local})`);
        sender.send({ type: 'scene-note-refused', payload: {} });
        return true;
    }
    pendingSceneNotes().add(input, place);
    sender.send({ type: 'scene-note-added', payload: { path: input.path } });
    return true;
}

/** The `scene-note-markers` payload for a scene whose analysed folder is `analysisRoot`: the files under it. */
export function sceneNoteMarkersPayload(analysisRoot: string, absolutePaths: readonly string[]): { paths: string[] } {
    const paths = absolutePaths.map((file) => scenePathOf(analysisRoot, file)).filter((file): file is string => file !== null);
    return { paths: [...new Set(paths)] };
}

/**
 * Tells the running scenes which files carry a note (absolute paths; an
 * empty list takes every marker away). Returns how many scenes were told.
 * The extension tells every scene; the IDE names its window's in `serverIds`.
 */
export function showSceneNoteMarkers(absolutePaths: readonly string[], serverIds?: readonly string[]): number {
    let told = 0;
    for (const server of getActiveServerRegistry().getServersByStatus('running')) {
        if ((!serverIds || serverIds.includes(server.id)) && server.serverInstance?.showSceneNoteMarkers?.(absolutePaths)) {
            told++;
        }
    }
    return told;
}

